/**
 * `forge` Session projection: folds Forge plugin records (and nothing else)
 * into the state the Host scheduler and the Client cards read.
 *
 * Deliberately import-free: `pluginRecordOf` is reproduced here because the
 * module must be loadable by a plain `node --test` process. The implementation
 * mirrors `@deepseek-ai/dsh-session`'s exported helper: an ignorable event whose
 * type follows the `plugin:` grammar.
 */

import { array, bool, int, object, record, text } from './schema.js'
import { titleStageIds } from './leftovers.js'
import { normalizePlanMemory } from './memory.js'
import { stageRunsExclusive } from './plan.js'
import { allSelectedTerminal, statusOf } from './scheduler.js'
import { classifyFailure, reasonCodeOf } from './reasons.js'
import { MAX_RETRY_HISTORY, MODEL_CHECKS, NS, QUEUE_REASONS, RECORD_SCHEMAS, deliveredItem, nudgeKey, recordName, retryEntry, stageAttention, summaryLeftoversOf, truncate } from './events.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Archived cards kept in the Client wire view; older rounds are dropped. */
export const HISTORY_LIMIT = 20
/** Text caps for the compact archive view; the full entry is fetched on demand. */
const HISTORY_DIAGNOSTIC_MAX = 300
const HISTORY_DELIVERED_MAX = 500
const HISTORY_COMMENTARY_MAX = 1000
const HISTORY_LEFTOVER_MAX = 300

/** Model-facing tool names whose calls place a card at their turn's tail. */
export const FORGE_TOOL_NAMES = new Set(['forge_propose_stages', 'forge_report_summary'])

/** Same contract as `@deepseek-ai/dsh-session#pluginRecordOf`. */
export function pluginRecordOf(event) {
  if (event === null || typeof event !== 'object') return undefined
  if (event.ignorable !== true) return undefined
  if (typeof event.type !== 'string' || !event.type.startsWith('plugin:')) return undefined
  return { type: event.type, seq: event.seq, time: event.time, data: event.data }
}

/** Initial unit state. */
export function emptyState() {
  return {
    active: false,
    entered: false,
    plan: null,
    runs: {},
    summary: null,
    decided: null,
    failure: null,
    artifacts: null,
    history: [],
    // callId -> turn of the Forge tool calls, folded from `tool/call` (a known
    // Session event). Host-only: it lets the Client place the visible card at
    // the tail of the turn that proposed the plan.
    callTurns: {},
    // Durable "all-settled notice delivered" keys (`planId:revision:round`),
    // so a reload does not repeat the notice for the same round.
    nudged: {},
    // Highest executed round per plan; a user retry/skip starts the next one.
    nudgeRounds: {},
    nudgeFailure: null,
    // An undecided summary dropped by a new round, kept so its Lead
    // enrichment can still be carried into the round's new Host summary.
    priorSummary: null,
    // UX-2.2: a request queued while the round was still running. Delivered
    // once the round is decided; the Host writes an empty message to clear it.
    queuedRequest: null,
  }
}

const routeShape = value => {
  if (value === null || value === undefined) return null
  const source = object(value)
  const provider = text(source.provider)
  const model = text(source.model)
  if (provider === '' || model === '') return null
  const effort = text(source.reasoningEffort)
  return { provider, model, ...(effort === '' ? {} : { reasoningEffort: effort }) }
}

function retryFields(prior, next = null) {
  const history = array(prior?.retryHistory).slice(-MAX_RETRY_HISTORY).map(retryEntry).filter(Boolean)
  const entry = retryEntry(next)
  if (entry !== null) history.push(entry)
  return history.length === 0 ? {} : { retryHistory: history.slice(-MAX_RETRY_HISTORY) }
}

function manualRetryFields(prior, reason, at) {
  return retryFields(prior, {
    fromAttempt: prior.attempt, toAttempt: prior.attempt + 1, trigger: 'manual', reason, at,
    reasonCode: prior.reasonCode, failureCode: prior.failureCode,
  })
}

function normalizeRun(value, fallbackStageId = '') {
  const source = object(value)
  const status = text(source.status, 'pending')
  const startedAt = Number.isSafeInteger(source.startedAt) ? source.startedAt : undefined
  const at = Number.isSafeInteger(source.at) ? source.at : undefined
  // A terminal attempt ends when it settled (`at`). Earlier status records
  // (running, waiting_model, retry_wait) keep `at` as the last update time and
  // must not look like a finished duration — this also drops the previous
  // attempt's `endedAt` when the stage is queued for an automatic retry.
  const terminal = ['completed', 'failed', 'skipped', 'interrupted'].includes(status)
  const endedAt = terminal
    ? Number.isSafeInteger(source.endedAt) ? source.endedAt : at
    : undefined
  const durationMs = startedAt !== undefined && endedAt !== undefined && endedAt >= startedAt
    ? endedAt - startedAt
    : undefined
  const reasonCode = reasonCodeOf({ ...source, status })
  const failureCode = classifyFailure({ ...source, status })
  return {
    planId: text(source.planId),
    stageId: text(source.stageId, fallbackStageId),
    status,
    queueReason: QUEUE_REASONS.includes(source.queueReason) ? source.queueReason : null,
    blockedBy: array(source.blockedBy).map(item => ({ planId: text(item?.planId), stageId: text(item?.stageId) })),
    ...(QUEUE_REASONS.includes(source.queueReason) && Number.isSafeInteger(source.queuedSince) ? { queuedSince: source.queuedSince } : {}),
    ...(QUEUE_REASONS.includes(source.queueReason) && text(source.queueDiagnostic) !== '' ? { queueDiagnostic: text(source.queueDiagnostic) } : {}),
    ...(text(source.status) === 'waiting_model' && MODEL_CHECKS.includes(source.modelCheck) ? { modelCheck: source.modelCheck } : {}),
    attempt: int(source.attempt, 0),
    route: routeShape(source.route),
    expectedRoute: routeShape(source.expectedRoute ?? source.route),
    actualRoute: routeShape(source.actualRoute),
    autoRetries: Math.max(0, int(source.autoRetries, 0)),
    ...retryFields(source),
    ...(Number.isSafeInteger(source.retryAt) ? { retryAt: source.retryAt } : {}),
    ...(text(source.childSessionId) === '' ? {} : { childSessionId: text(source.childSessionId) }),
    ...(text(source.stopReason) === '' ? {} : { stopReason: text(source.stopReason) }),
    delivered: array(source.delivered).map(item => text(item)).filter(Boolean),
    checks: array(source.checks).map(check => {
      const item = object(check)
      return {
        ...(int(item.index, 0) >= 1 ? { index: int(item.index, 0) } : {}),
        text: text(item.text),
        status: text(item.status, 'failed'),
        ...(text(item.evidence) === '' ? {} : { evidence: text(item.evidence) }),
      }
    }),
    leftovers: array(source.leftovers).map(item => text(item)).filter(Boolean),
    ...(array(source.files).length === 0 ? {} : { files: array(source.files).map(item => text(item)).filter(Boolean) }),
    ...(array(source.contracts).length === 0 ? {} : { contracts: array(source.contracts).map(item => text(item)).filter(Boolean) }),
    ...(source.reportMissing === true ? { reportMissing: true } : {}),
    // P0-5: derived from status/checks/reportMissing; "continue" acknowledges it.
    attention: stageAttention({ ...source, status, checks: array(source.checks).map(check => ({ status: text(object(check).status, 'failed') })) }),
    attentionAcknowledged: source.attentionAcknowledged === true,
    // P0-5: the user's retry feedback, durable so a restart (or a
    // model-confirmation continuation) still injects it into the prompt.
    ...(text(source.retryFeedback) === '' ? {} : { retryFeedback: text(source.retryFeedback) }),
    ...(text(source.diagnostic) === '' ? {} : { diagnostic: text(source.diagnostic) }),
    ...(reasonCode === null ? {} : { reasonCode }),
    ...(failureCode === null ? {} : { failureCode }),
    ...(Number.isSafeInteger(source.at) ? { at: source.at } : {}),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(durationMs === undefined ? {} : { durationMs }),
  }
}

/** Optional stage fields kept through checkpoint restore (UX-3.4, P1-5). */
function stageExtras(item) {
  return {
    ...(text(item.summary) === '' ? {} : { summary: text(item.summary) }),
    ...(item.readOnly === true ? { readOnly: true } : {}),
  }
}

/**
 * View-only per-stage fields:
 *   exclusive      the stage takes the global write lease;
 *   effectiveStatus the Host-derived status (pending/running/…/blocked/
 *                  needs_attention), so the Client stops re-deriving it.
 */
function stagesView(stages, runs, confirmedLike) {
  return stages.map(stage => ({
    ...stage,
    exclusive: stageRunsExclusive(stage),
    ...(confirmedLike === null ? {} : { effectiveStatus: statusOf(confirmedLike, runs ?? {}, stage.id) }),
  }))
}

/** The stage list the Host derives statuses from (proposed stages count as selected). */
function statusStagesOf(plan) {
  if (plan?.confirmed) return plan.confirmed
  return { stages: (plan?.stages ?? []).map(stage => ({ ...stage, selected: stage.selected !== false })) }
}

/**
 * Plan-level timing: the first start and (once every selected stage settled)
 * the last end. While a plan is still running only `startedAt` is present; the
 * Client can show the live elapsed time from it.
 */
function planTiming(plan, runs) {
  const stages = plan?.confirmed
    ? (plan.confirmed.stages ?? []).filter(stage => stage.selected === true)
    : (plan?.stages ?? [])
  if (stages.length === 0) return {}
  const starts = []
  const ends = []
  let ended = true
  for (const stage of stages) {
    const run = runs?.[stage.id]
    if (Number.isSafeInteger(run?.startedAt)) starts.push(run.startedAt)
    if (Number.isSafeInteger(run?.endedAt)) ends.push(run.endedAt)
    else ended = false
  }
  if (starts.length === 0) return {}
  const startedAt = Math.min(...starts)
  if (!ended || ends.length === 0) return { startedAt }
  const endedAt = Math.max(...ends)
  return { startedAt, endedAt, ...(endedAt >= startedAt ? { elapsedMs: endedAt - startedAt } : {}) }
}

/**
 * Longest dependency chain by recorded stage duration. Durations are only
 * known for settled attempts; a running plan therefore shows the path known so
 * far (and no path at all before the first stage settles).
 */
function criticalPathOf(stages, runs) {
  const byId = new Map(stages.map(stage => [stage.id, stage]))
  const memo = new Map()
  const visit = (id, stack) => {
    if (memo.has(id)) return memo.get(id)
    if (stack.has(id)) return { durationMs: 0, stageIds: [] }
    stack.add(id)
    const stage = byId.get(id)
    let best = { durationMs: 0, stageIds: [] }
    for (const dep of stage?.dependencies ?? []) {
      if (!byId.has(dep)) continue
      const candidate = visit(dep, stack)
      if (candidate.durationMs > best.durationMs) best = candidate
    }
    stack.delete(id)
    const own = Number.isSafeInteger(runs?.[id]?.durationMs) ? runs[id].durationMs : 0
    const result = { durationMs: best.durationMs + own, stageIds: [...best.stageIds, id] }
    memo.set(id, result)
    return result
  }
  let best = { durationMs: 0, stageIds: [] }
  for (const stage of stages) {
    const candidate = visit(stage.id, new Set())
    if (candidate.durationMs > best.durationMs) best = candidate
  }
  return best
}

function planView(plan, runs = {}) {
  if (plan === null || plan === undefined) return plan
  const confirmedLike = statusStagesOf(plan)
  const allTerminal = plan.confirmed === null || plan.confirmed === undefined
    ? false
    : allSelectedTerminal(plan.confirmed, runs ?? {}, { gate: false })
  const timing = planTiming(plan, runs)
  const critical = plan.confirmed
    ? criticalPathOf((plan.confirmed.stages ?? []).filter(stage => stage.selected === true), runs ?? {})
    : null
  return {
    ...plan,
    stages: stagesView(plan.stages ?? [], runs, confirmedLike),
    confirmed: plan.confirmed === null || plan.confirmed === undefined
      ? plan.confirmed
      : { ...plan.confirmed, stages: stagesView(plan.confirmed.stages ?? [], runs, plan.confirmed) },
    allTerminal,
    ...timing,
    ...(critical === null || critical.stageIds.length === 0 ? {} : { criticalPath: critical }),
  }
}

/**
 * Run text is Host-owned (diagnostics, queue notes) or stage-reported
 * (leftovers): name stages by title in the view so the Client never shows an
 * internal id (UX-4.3). The stored state keeps the raw text.
 */
function runsView(runs, stages) {
  const view = {}
  for (const [stageId, run] of Object.entries(runs ?? {})) {
    view[stageId] = {
      ...run,
      ...(run.diagnostic === undefined ? {} : { diagnostic: titleStageIds(run.diagnostic, stages) }),
      ...(run.queueDiagnostic === undefined ? {} : { queueDiagnostic: titleStageIds(run.queueDiagnostic, stages) }),
      ...(Array.isArray(run.leftovers) ? { leftovers: run.leftovers.map(item => titleStageIds(item, stages)) } : {}),
    }
  }
  return view
}

function normalizeConfirmed(value) {
  if (value === null || value === undefined) return null
  const source = object(value)
  return {
    planId: text(source.planId),
    acceptance: array(source.acceptance).map(item => text(item)).filter(Boolean),
    stages: array(source.stages).map(stage => {
      const item = object(stage)
      return {
        id: text(item.id),
        title: text(item.title),
        description: text(item.description),
        acceptance: array(item.acceptance).map(entry => text(entry)).filter(Boolean),
        dependencies: array(item.dependencies).map(entry => text(entry)).filter(Boolean),
        ...stageExtras(item),
        ...(text(item.writeScope) === '' ? {} : { writeScope: text(item.writeScope) }),
        ...(text(item.role) === '' ? {} : { role: text(item.role) }),
        selected: bool(item.selected, false),
        route: routeShape(item.route),
        expectedRoute: routeShape(item.expectedRoute ?? item.route),
      }
    }),
    at: int(source.at, 0),
  }
}

function normalizePlan(value) {
  if (value === null || value === undefined) return null
  const source = object(value)
  return {
    planId: text(source.planId),
    callId: text(source.callId),
    goal: text(source.goal),
    acceptance: array(source.acceptance).map(item => text(item)).filter(Boolean),
    stages: array(source.stages).map(stage => {
      const item = object(stage)
      return {
        id: text(item.id),
        title: text(item.title),
        description: text(item.description),
        acceptance: array(item.acceptance).map(entry => text(entry)).filter(Boolean),
        dependencies: array(item.dependencies).map(entry => text(entry)).filter(Boolean),
        ...stageExtras(item),
        ...(text(item.writeScope) === '' ? {} : { writeScope: text(item.writeScope) }),
        ...(text(item.role) === '' ? {} : { role: text(item.role) }),
      }
    }),
    ...(source.memory === undefined ? {} : { memory: normalizePlanMemory(source.memory) }),
    ...(text(source.template?.name).trim() === '' ? {} : { template: {
      name: text(source.template.name), selected: array(source.template.selected).map(item => text(item)).filter(Boolean),
    } }),
    proposedAt: int(source.proposedAt, 0),
    ...(array(source.warnings).length === 0 ? {} : { warnings: array(source.warnings).map(item => text(item)).filter(Boolean) }),
    ...(int(source.turn, -1) < 0 ? {} : { turn: int(source.turn, -1) }),
    confirmed: normalizeConfirmed(source.confirmed),
    closed: bool(source.closed, false),
    revision: int(source.revision, 1),
    ...(bool(source.stopped, false) ? { stopped: true } : {}),
    lastDecision: isObject(source.lastDecision)
      ? {
          kind: text(source.lastDecision.kind),
          ...(text(source.lastDecision.feedback) === '' ? {} : { feedback: text(source.lastDecision.feedback) }),
          at: int(source.lastDecision.at, 0),
        }
      : null,
  }
}

function summaryChecksOf(value) {
  const checks = object(value)
  return {
    passed: int(checks.passed, 0),
    total: int(checks.total, 0),
    items: array(checks.items).map(item => {
      const entry = object(item)
      return {
        stageId: text(entry.stageId),
        ...(int(entry.index, 0) >= 1 ? { index: int(entry.index, 0) } : {}),
        text: text(entry.text),
        status: text(entry.status, 'failed'),
        source: text(entry.source, 'lead'),
        ...(text(entry.evidence) === '' ? {} : { evidence: text(entry.evidence) }),
        ...(text(entry.reason) === '' ? {} : { reason: text(entry.reason) }),
      }
    }),
  }
}

function normalizeSummary(value) {
  if (value === null || value === undefined) return null
  const source = object(value)
  const leftovers = summaryLeftoversOf(source)
  return {
    planId: text(source.planId),
    callId: text(source.callId),
    ...(int(source.turn, -1) < 0 ? {} : { turn: int(source.turn, -1) }),
    source: source.source === 'host' ? 'host' : 'lead',
    delivered: array(source.delivered).map(deliveredItem),
    checks: summaryChecksOf(source.checks),
    extraChecks: summaryChecksOf(source.extraChecks),
    commentary: text(source.commentary),
    ...leftovers,
    ...(isObject(source.stats) ? { stats: {
      delivered: int(source.stats.delivered, 0),
      completed: int(source.stats.completed, 0),
      totalStages: int(source.stats.totalStages, 0),
      leftovers: leftovers.leftovers.length + (leftovers.leftoversOmitted ?? 0),
    } } : {}),
    at: int(source.at, 0),
  }
}

function normalizeDecided(value) {
  if (value === null || value === undefined) return null
  const source = object(value)
  const stageIds = array(source.stageIds).map(item => text(item)).filter(Boolean)
  return {
    planId: text(source.planId),
    decision: text(source.decision),
    ...(text(source.note) === '' ? {} : { note: text(source.note) }),
    ...(text(source.feedback) === '' ? {} : { feedback: text(source.feedback) }),
    ...(stageIds.length === 0 ? {} : { stageIds }),
    at: int(source.at, 0),
  }
}

/** Shared card payload; archives deliberately exclude nested history. */
function normalizeSnapshot(value) {
  const source = object(value)
  const runs = {}
  for (const [stageId, run] of Object.entries(object(source.runs))) {
    runs[stageId] = normalizeRun(run, stageId)
  }
  return {
    plan: normalizePlan(source.plan),
    runs,
    summary: normalizeSummary(source.summary),
    decided: normalizeDecided(source.decided),
    failure: text(source.failure) === '' ? null : text(source.failure),
    artifacts: isObject(source.artifacts) ? { directory: text(source.artifacts.directory), error: text(source.artifacts.error) } : null,
  }
}

function normalizeState(value) {
  const source = object(value)
  const history = array(source.history).filter(isObject).map(item => ({
    kind: item.kind === 'summary' ? 'summary' : 'plan',
    ...normalizeSnapshot(item),
  })).filter(item => item.plan !== null)
  return {
    ...normalizeSnapshot(source),
    active: bool(source.active, false),
    entered: bool(source.entered, false),
    // Enforce the cap on checkpoint restore too: an older state may hold more.
    history: history.length > HISTORY_LIMIT ? history.slice(-HISTORY_LIMIT) : history,
    callTurns: callTurnsOf(source.callTurns),
    nudged: boolMapOf(source.nudged),
    nudgeRounds: intMapOf(source.nudgeRounds),
    priorSummary: normalizeSummary(source.priorSummary),
    nudgeFailure: isObject(source.nudgeFailure) ? { planId: text(source.nudgeFailure.planId), revision: int(source.nudgeFailure.revision, 1), round: int(source.nudgeFailure.round, 0), at: int(source.nudgeFailure.at, 0), reason: text(source.nudgeFailure.reason), key: text(source.nudgeFailure.key) } : null,
    queuedRequest: normalizeQueuedRequest(source.queuedRequest),
  }
}

/** A queued request; an empty message means there is none. */
function normalizeQueuedRequest(value) {
  if (!isObject(value)) return null
  const message = text(value.message).trim()
  if (message === '') return null
  return { planId: text(value.planId), message, at: int(value.at, 0) }
}

/** Non-empty string keys whose value is exactly `true`. */
function boolMapOf(value) {
  const map = {}
  for (const [key, flag] of Object.entries(object(value))) {
    if (key !== '' && flag === true) map[key] = true
  }
  return map
}

/** Non-empty string keys with a non-negative integer value. */
function intMapOf(value) {
  const map = {}
  for (const [key, number] of Object.entries(object(value))) {
    const parsed = int(number, -1)
    if (key !== '' && parsed >= 0) map[key] = parsed
  }
  return map
}

/** callId -> non-negative turn; anything else is dropped. */
function callTurnsOf(value) {
  const turns = {}
  for (const [callId, turn] of Object.entries(object(value))) {
    const id = text(callId)
    const number = int(turn, -1)
    if (id !== '' && number >= 0) turns[id] = number
  }
  return turns
}

/** View value of a plan/summary: plus the turn its originating call ran in. */
function withTurn(value, callTurns) {
  const turn = callTurns[value.callId]
  return turn === undefined ? value : { ...value, turn }
}

/**
 * Freeze cards before their source is replaced. Summary cards freeze at the
 * decision, before retesting changes the confirmed stages or stage results.
 * A final plan snapshot has a separate key and cannot overwrite that summary.
 */
function archive(state, kind) {
  if (state.plan === null || (kind === 'summary' && state.summary === null)) return state.history ?? []
  const history = state.history ?? []
  const callId = kind === 'summary' ? state.summary.callId : state.plan.callId
  const index = history.findIndex(item => item.kind === kind
    && (kind === 'summary' ? item.summary?.callId : item.plan?.callId) === callId)
  if (index >= 0) {
    // Retest confirms its extended plan before recording the decision. Preserve
    // the already frozen stage/run payload and attach only that later decision.
    if (kind !== 'summary' || history[index].decided !== null || state.decided === null) return history
    return history.map((item, position) => position === index ? { ...item, decided: state.decided } : item)
  }
  const next = [...history, {
    kind,
    plan: withTurn(state.plan, state.callTurns ?? {}),
    runs: state.runs,
    summary: state.summary === null ? null : withTurn(state.summary, state.callTurns ?? {}),
    decided: state.decided,
    failure: state.failure,
    artifacts: state.artifacts ?? null,
  }]
  // Only the most recent rounds stay in the wire snapshot. Full text of a kept
  // entry is available through `historyEntryOf` (RPC) on demand.
  return next.length > HISTORY_LIMIT ? next.slice(-HISTORY_LIMIT) : next
}

/** Stage list used to resolve titles in a snapshot. */
function stagesOf(plan) {
  return plan?.confirmed?.stages ?? plan?.stages ?? []
}

/**
 * Archived runs keep status/timing/counters but drop the long report text.
 * `view.history[i].compact === true` tells the Client to fetch the full entry
 * through `forgeMode/historyEntry` when the user opens its details.
 */
function compactRun(run) {
  const { delivered, leftovers, files, contracts, ...rest } = run
  return {
    ...rest,
    ...(run.diagnostic === undefined ? {} : { diagnostic: truncate(run.diagnostic, HISTORY_DIAGNOSTIC_MAX) }),
    ...(run.queueDiagnostic === undefined ? {} : { queueDiagnostic: truncate(run.queueDiagnostic, HISTORY_DIAGNOSTIC_MAX) }),
    deliveredCount: Array.isArray(delivered) ? delivered.length : 0,
    leftoversCount: Array.isArray(leftovers) ? leftovers.length : 0,
    ...(Array.isArray(files) && files.length > 0 ? { filesCount: files.length } : {}),
    ...(Array.isArray(contracts) && contracts.length > 0 ? { contractsCount: contracts.length } : {}),
  }
}

function compactSummary(summary) {
  if (summary === null || summary === undefined) return summary
  const commentary = truncate(summary.commentary ?? '', HISTORY_COMMENTARY_MAX)
  return {
    ...summary,
    delivered: (summary.delivered ?? []).map(item => {
      const body = truncate(item.summary ?? '', HISTORY_DELIVERED_MAX)
      return { ...item, summary: body, ...(body.length < (item.summary ?? '').length ? { truncated: true } : {}) }
    }),
    commentary,
    ...(commentary.length < (summary.commentary ?? '').length ? { commentaryTruncated: true } : {}),
    leftovers: (summary.leftovers ?? []).map(item => truncate(item, HISTORY_LEFTOVER_MAX)),
    leftoverReasons: (summary.leftoverReasons ?? []).map(item => ({ ...item, text: truncate(item.text, HISTORY_LEFTOVER_MAX) })),
    ...(summary.resolvedNotes === undefined ? {} : { resolvedNotes: summary.resolvedNotes.map(item => truncate(item, HISTORY_LEFTOVER_MAX)) }),
  }
}

function compactSnapshot(item) {
  const runs = {}
  for (const [stageId, run] of Object.entries(item.runs ?? {})) runs[stageId] = compactRun(run)
  return {
    ...item,
    runs,
    summary: compactSummary(item.summary),
    compact: true,
  }
}

/**
 * Client wire view. DSH sends this whole view with every session snapshot (it
 * does not diff it), so every field and every archived card here is paid for
 * on each update: history is capped and compacted, and the full text of one
 * archived card is fetched on demand through `historyEntryOf`.
 */
export function viewOf(state) {
  const callTurns = state.callTurns ?? {}
  const plan = state.plan === null ? null : planView(withTurn(state.plan, callTurns), state.runs)
  return {
    active: state.active,
    entered: state.entered,
    plan,
    runs: runsView(state.runs, stagesOf(state.plan)),
    // Convenience for the progress row: the same value as `plan.allTerminal`.
    allTerminal: plan?.allTerminal === true,
    summary: state.summary === null ? null : withTurn(state.summary, callTurns),
    decided: state.decided,
    failure: state.failure,
    artifacts: state.artifacts ?? null,
    history: (state.history ?? []).map(item => {
      const compact = compactSnapshot(item)
      return {
        ...compact,
        plan: planView(compact.plan, compact.runs),
        runs: runsView(compact.runs, stagesOf(compact.plan)),
      }
    }),
    nudgeFailure: state.nudgeFailure ?? null,
    queuedRequest: state.queuedRequest ?? null,
  }
}

/**
 * Full archived card for the on-demand RPC. `callId` selects the plan or
 * summary call; without it the newest card of `planId` is returned.
 */
export function historyEntryOf(state, planId, callId) {
  const entries = [...(state?.history ?? [])].reverse().filter(item => item.plan?.planId === planId)
  const match = callId === undefined || callId === '' ? entries[0]
    : entries.find(item => (item.kind === 'summary' ? item.summary?.callId : item.plan?.callId) === callId)
      ?? entries.find(item => item.plan?.callId === callId || item.summary?.callId === callId)
  if (match === undefined) return null
  return {
    kind: match.kind,
    plan: planView(match.plan, match.runs),
    runs: runsView(match.runs, stagesOf(match.plan)),
    summary: match.summary,
    decided: match.decided,
    failure: match.failure,
    artifacts: match.artifacts,
  }
}

export const forgeStateSchema = record(normalizeState)
export const forgeViewSchema = record(viewOf)

/** Projection definition registered under key `forge`. */
export const forgeProjectionDefinition = {
  key: 'forge',
  // 9: refold for recovered incident notes outside the leftover tally.
  stateVersion: 9,
  stateSchema: forgeStateSchema,
  init: () => emptyState(),
  apply: (state, event) => {
    if (event === null || typeof event !== 'object') return state
    // Known Session event, not a plugin record: remember which turn ran a
    // Forge tool call, so the plan/summary view can name its turn.
    if (event.type === 'tool/call' && typeof event.data?.callId === 'string'
      && typeof event.data?.turn === 'number' && FORGE_TOOL_NAMES.has(event.data.name)) {
      return { ...state, callTurns: { ...state.callTurns, [event.data.callId]: event.data.turn } }
    }
    const recordValue = pluginRecordOf(event)
    if (recordValue === undefined || !recordValue.type.startsWith(NS)) return state
    const name = recordName(recordValue.type)
    const schema = name === undefined ? undefined : RECORD_SCHEMAS[name]
    if (schema === undefined) return state
    const parsed = schema.safeParse(recordValue.data)
    if (parsed.success !== true) {
      return state.failure === null ? { ...state, failure: `无法解析 Forge 记录 ${recordValue.type}` } : state
    }
    const data = parsed.data
    switch (name) {
      case 'mode':
        return { ...state, active: data.active, entered: state.entered || data.active }
      case 'plan-proposed': {
        if (state.plan?.planId === data.planId) return state
        return {
          ...state,
          history: archive(state, 'plan'),
          plan: {
            planId: data.planId,
            callId: data.callId,
            goal: data.goal,
            acceptance: data.acceptance,
            stages: data.stages,
            ...(data.warnings === undefined ? {} : { warnings: data.warnings }),
            ...(data.memory === undefined ? {} : { memory: data.memory }),
            ...(data.template === undefined ? {} : { template: data.template }),
            proposedAt: data.proposedAt,
            confirmed: null,
            closed: false,
            revision: 1,
            lastDecision: null,
          },
          runs: {},
          summary: null,
          decided: null,
          failure: null,
          artifacts: null,
          nudged: {},
          nudgeRounds: {},
          nudgeFailure: null,
          priorSummary: null,
        }
      }
      case 'nudge-exhausted': {
        if (state.plan?.planId !== data.planId) return state
        return { ...state, nudgeFailure: { ...data, key: nudgeKey(data.planId, data.revision, data.round) } }
      }
      case 'nudged': {
        if (data.planId !== state.plan?.planId) return state
        const key = nudgeKey(data.planId, data.revision, data.round)
        return state.nudged[key] === true ? state : { ...state, nudgeFailure: null, nudged: { ...state.nudged, [key]: true } }
      }
      case 'nudge-round': {
        if (data.planId !== state.plan?.planId) return state
        const current = state.nudgeRounds[data.planId] ?? 0
        if (data.round <= current) return state
        // A user retry/skip starts a new execution round: an undecided summary
        // (Host-written or Lead-enriched) described the previous round and is
        // rebuilt when it ends. It is kept as priorSummary so the Lead's
        // enrichment still carries into the new Host summary.
        const staleSummary = state.summary !== null && state.decided === null
        return {
          ...state,
          ...(staleSummary ? { summary: null, priorSummary: state.summary } : {}),
          nudgeFailure: null,
          nudgeRounds: { ...state.nudgeRounds, [data.planId]: data.round },
        }
      }
      case 'plan-confirmed': {
        if (state.plan === null || state.plan.planId !== data.planId) return state
        // A (re)confirmed plan starts a new execution: a previous stop is over.
        const { stopped: _stopped, ...plan } = state.plan
        return {
          ...state,
          history: archive(state, 'summary'),
          plan: {
            ...plan,
            confirmed: {
              planId: data.planId,
              acceptance: data.acceptance,
              stages: data.stages,
              at: data.at,
            },
            closed: false,
            revision: state.plan.revision + 1,
          },
        }
      }
      case 'plan-decision': {
        if (state.plan === null || state.plan.planId !== data.planId) return state
        return {
          ...state,
          ...(data.kind === 'off' ? { queuedRequest: null } : {}),
          plan: {
            ...state.plan,
            lastDecision: {
              kind: data.kind,
              ...(data.feedback === undefined ? {} : { feedback: data.feedback }),
              at: data.at,
            },
            closed: data.kind === 'start' ? false : true,
          },
        }
      }
      case 'stage-queued': {
        if (state.plan?.planId !== data.planId) return state
        const prior = normalizeRun(state.runs[data.stageId], data.stageId)
        const { queuedSince: _since, queueDiagnostic: _diagnostic, ...rest } = prior
        // A changed blocker list keeps the original wait start.
        const queuedSince = data.reason === null ? undefined
          : prior.queueReason === data.reason && prior.queuedSince !== undefined ? prior.queuedSince : (data.queuedSince ?? data.at)
        return { ...state, runs: { ...state.runs, [data.stageId]: {
          ...rest, planId: data.planId, queueReason: data.reason, blockedBy: data.blockedBy,
          ...(queuedSince === undefined ? {} : { queuedSince }),
          ...(data.diagnostic === undefined ? {} : { queueDiagnostic: data.diagnostic }),
        } } }
      }
      case 'stage-action': {
        if (state.plan === null || state.plan.planId !== data.planId) return state
        if (data.action === 'stop') return { ...state, plan: { ...state.plan, stopped: true } }
        const { stopped: _stopped, ...plan } = state.plan
        if (data.action === 'skip') return { ...state, plan }
        if (data.action === 'continue') {
          // "continue" (P0-5) lets dependents use a needs_attention stage.
          const current = state.runs[data.stageId]
          if (current === undefined || stageAttention(current) === null) return state
          return { ...state, plan, runs: { ...state.runs, [data.stageId]: { ...current, attentionAcknowledged: true } } }
        }
        if (data.action !== 'retry') return state
        // A manual retry is in flight from the moment it is accepted: the
        // stage is pending (non-terminal) until its next attempt starts, so a
        // parallel stage settling meanwhile cannot look like "all settled".
        const prior = normalizeRun(state.runs[data.stageId], data.stageId)
        const route = data.route ?? prior.expectedRoute ?? prior.route
        // The next round will replace the open summary. Freeze it with its
        // original stage results before resetting this stage to pending.
        const history = state.summary !== null && state.decided === null ? archive(state, 'summary') : state.history
        return { ...state, plan, history, runs: { ...state.runs, [data.stageId]: {
          planId: data.planId,
          stageId: data.stageId,
          status: 'pending',
          queueReason: null, blockedBy: [],
          attempt: prior.attempt,
          route,
          expectedRoute: route,
          actualRoute: null,
          autoRetries: prior.autoRetries,
          ...manualRetryFields(prior, 'user_requested', data.at),
          ...(text(data.feedback) === '' ? {} : { retryFeedback: text(data.feedback) }),
          delivered: [],
          checks: [],
          leftovers: [],
          at: data.at,
        } } }
      }
      case 'stage-started': {
        if (state.plan === null || state.plan.planId !== data.planId) return state
        return {
          ...state,
          runs: {
            ...state.runs,
            [data.stageId]: {
              planId: data.planId,
              stageId: data.stageId,
              status: 'running',
              queueReason: null, blockedBy: [],
              attempt: data.attempt,
              route: data.route,
              expectedRoute: data.expectedRoute,
              actualRoute: data.actualRoute,
              autoRetries: data.autoRetries,
              ...retryFields(state.runs[data.stageId]),
              ...(data.childSessionId === undefined ? {} : { childSessionId: data.childSessionId }),
              // The user's retry feedback survives a restart and the retries
              // that follow it until the stage settles.
              ...(text(state.runs[data.stageId]?.retryFeedback) === '' ? {} : { retryFeedback: text(state.runs[data.stageId]?.retryFeedback) }),
              delivered: [],
              checks: [],
              leftovers: [],
              attention: null,
              attentionAcknowledged: false,
              at: data.at,
              startedAt: data.at,
            },
          },
        }
      }
      case 'stage-settled': {
        if (state.plan === null || state.plan.planId !== data.planId) return state
        const prior = state.runs[data.stageId]
        const startedHere = prior?.attempt === data.attempt && prior.status === 'running'
        return {
          ...state,
          runs: {
            ...state.runs,
            [data.stageId]: {
              ...normalizeRun({ ...prior, ...data, queueReason: null,
                childSessionId: data.childSessionId ?? (startedHere ? prior.childSessionId : undefined),
                actualRoute: data.actualRoute ?? (startedHere ? prior.actualRoute : null),
                startedAt: startedHere ? prior.startedAt : undefined, endedAt: undefined, retryAt: undefined,
                reasonCode: data.reasonCode, stopReason: data.stopReason, diagnostic: data.diagnostic,
                // Report fields belong to this settlement only.
                files: data.files, contracts: data.contracts,
                reportMissing: data.reportMissing === true, attentionAcknowledged: false,
              }, data.stageId),
              status: data.status,
              queueReason: null, blockedBy: [],
            },
          },
        }
      }
      case 'summary': {
        if (state.plan === null || state.plan.planId !== data.planId) return state
        // The Lead enriching an undecided Host summary replaces it in place:
        // one round keeps one summary card.
        const replaces = state.summary?.callId === data.callId
          || (state.summary?.source === 'host' && state.decided === null)
        const history = replaces ? state.history : archive(state, 'summary')
        return { ...state, history: history ?? [], summary: normalizeSummary(data), decided: null, nudgeFailure: null, priorSummary: null }
      }
      case 'stage-model-check':
      case 'stage-retry-scheduled': {
        if (state.plan === null || state.plan.planId !== data.planId) return state
        const status = name === 'stage-model-check' ? 'waiting_model' : 'retry_wait'
        const prior = state.runs[data.stageId]
        const retry = status === 'retry_wait' ? {
          fromAttempt: data.attempt - 1, toAttempt: data.attempt, trigger: 'automatic',
          reason: data.retryReason ?? 'legacy_automatic', at: data.at,
          reasonCode: data.reasonCode ?? prior?.reasonCode, failureCode: data.retryReason ?? prior?.failureCode,
        } : null
        return { ...state, runs: { ...state.runs, [data.stageId]: {
          ...normalizeRun({ ...prior, ...data, ...retryFields(prior, retry), status, queueReason: null, blockedBy: [],
            diagnostic: data.diagnostic || prior?.diagnostic, modelCheck: data.check }, data.stageId),
          status,
          ...(name === 'stage-retry-scheduled' ? { retryAt: data.retryAt } : {}),
        } } }
      }
      case 'artifacts': {
        if (state.plan?.planId !== data.planId) return state
        return { ...state, artifacts: { directory: data.directory, error: data.error } }
      }
      case 'summary-decision': {
        if (state.plan === null || state.plan.planId !== data.planId) return state
        const inPlan = (data.decision === 'rework' || data.decision === 'fix')
          && Array.isArray(data.stageIds) && data.stageIds.length > 0
        const decided = {
          planId: data.planId,
          decision: data.decision,
          ...(data.note === undefined ? {} : { note: data.note }),
          ...(data.feedback === undefined ? {} : { feedback: data.feedback }),
          ...(data.stageIds === undefined ? {} : { stageIds: data.stageIds }),
          at: data.at,
        }
        const next = {
          ...state,
          decided,
          plan: inPlan || data.decision === 'retest'
            ? { ...state.plan, closed: false }
            : data.decision === 'rework' || data.decision === 'accepted' || data.decision === 'fix'
              ? { ...state.plan, closed: true }
              : state.plan,
        }
        const archived = { ...next, history: archive(next, 'summary') }
        if (!inPlan) return archived
        // In-plan rework (P1-7 batch 2): only the chosen stages and their
        // dependents start over; the rest keep their results. Attempts keep
        // counting, and the same planId stays confirmed.
        const confirmed = state.plan.confirmed
        const runs = { ...state.runs }
        for (const stageId of data.stageIds) {
          const prior = normalizeRun(runs[stageId], stageId)
          const stage = confirmed?.stages.find(item => item.id === stageId)
          const route = prior.expectedRoute ?? prior.route ?? stage?.expectedRoute ?? stage?.route ?? null
          runs[stageId] = {
            planId: data.planId,
            stageId,
            status: 'pending',
            queueReason: null,
            blockedBy: [],
            attempt: prior.attempt,
            route,
            expectedRoute: route,
            actualRoute: null,
            autoRetries: prior.autoRetries,
            ...manualRetryFields(prior, 'user_rework', data.at),
            ...(text(data.feedback) === '' ? {} : { retryFeedback: text(data.feedback) }),
            delivered: [],
            checks: [],
            leftovers: [],
            at: data.at,
          }
        }
        const { stopped: _stopped, ...planBase } = state.plan
        return {
          ...archived,
          plan: { ...planBase, closed: false },
          runs,
          summary: null,
          decided: null,
          nudgeFailure: null,
        }
      }
      case 'queued-request': {
        const message = data.message.trim()
        return { ...state, queuedRequest: message === '' ? null : { planId: data.planId, message, at: data.at } }
      }
      default:
        return state
    }
  },
  wire: {
    summary: false,
    viewSchema: forgeViewSchema,
    view: viewOf,
  },
}
