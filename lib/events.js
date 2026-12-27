/**
 * Plugin-record vocabulary for Forge mode.
 *
 * Every record lives under `plugin:dsh-forge-mode/…` and is written through
 * `appendPluginRecord`, which marks it `ignorable`. A reader that does not know
 * the type retains and skips it, so uninstalling the plugin never makes an old
 * Session unreadable. These builders are pure and shared by the Host and tests.
 */

import { array, bool, int, object, record, route, text } from './schema.js'
import { isEmptyLeftover, isResolvedLeftover } from './leftovers.js'
import { normalizePlanMemory } from './memory.js'
import { FAILURE_CODES, REASON_CODES } from './reasons.js'

export const NS = 'plugin:dsh-forge-mode/'

export const RECORD = Object.freeze({
  mode: `${NS}mode`,
  planProposed: `${NS}plan-proposed`,
  planConfirmed: `${NS}plan-confirmed`,
  planDecision: `${NS}plan-decision`,
  stageStarted: `${NS}stage-started`,
  stageQueued: `${NS}stage-queued`,
  stageSettled: `${NS}stage-settled`,
  stageAction: `${NS}stage-action`,
  summary: `${NS}summary`,
  summaryDecision: `${NS}summary-decision`,
  queuedRequest: `${NS}queued-request`,
  nudged: `${NS}nudged`,
  nudgeExhausted: `${NS}nudge-exhausted`,
  nudgeRound: `${NS}nudge-round`,
  stageModelCheck: `${NS}stage-model-check`,
  stageModelDecision: `${NS}stage-model-decision`,
  stageRetryScheduled: `${NS}stage-retry-scheduled`,
  artifacts: `${NS}artifacts`,
})

export const TERMINAL = Object.freeze(['completed', 'failed', 'skipped', 'interrupted'])
export const STAGE_STATUSES = Object.freeze(['pending', 'running', 'waiting_model', 'retry_wait', ...TERMINAL, 'blocked'])
export const CHECK_STATUSES = Object.freeze(['passed', 'failed', 'skipped'])
export const PLAN_DECISIONS = Object.freeze(['start', 'replan', 'cancel', 'off'])
export const SUMMARY_DECISIONS = Object.freeze(['accepted', 'retest', 'rework', 'fix'])

export const MAX_RETRY_HISTORY = 8
const AUTO_RETRY_REASONS = Object.freeze(['network', 'timeout'])
const RETRY_REASONS = Object.freeze({
  automatic: [...AUTO_RETRY_REASONS, 'legacy_automatic'],
  manual: ['user_requested', 'user_rework'],
})

/** Only allowlisted codes and attempt numbers survive into the retry trail. */
export function retryEntry(value) {
  const source = object(value)
  const fromAttempt = int(source.fromAttempt, 0)
  const toAttempt = int(source.toAttempt, 0)
  const reasons = source.trigger === 'automatic' ? RETRY_REASONS.automatic
    : source.trigger === 'manual' ? RETRY_REASONS.manual : []
  if (fromAttempt < 1 || toAttempt !== fromAttempt + 1 || !reasons.includes(source.reason)) return null
  return {
    fromAttempt,
    toAttempt,
    trigger: source.trigger,
    reason: source.reason,
    at: int(source.at, 0),
    ...(REASON_CODES.includes(source.reasonCode) ? { reasonCode: source.reasonCode } : {}),
    ...(FAILURE_CODES.includes(source.failureCode) ? { failureCode: source.failureCode } : {}),
  }
}

const MAX_DELIVERED = 16000
const MAX_DIAGNOSTIC = 1000
const MAX_CHECKS = 60
const MAX_DELIVERED_ITEMS = 50
const MAX_LEFTOVERS = 30
const MAX_EVIDENCE = 1000
const MAX_COMMENTARY = 8000
const MAX_FILES = 50
const MAX_CONTRACTS = 30

/** Clamp one line of text with an ellipsis. */
export function truncate(value, max) {
  const string = String(value ?? '').replace(/\r\n?/g, '\n').trim()
  return string.length <= max ? string : `${string.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

export function truncateList(values, max, maxItems = MAX_LEFTOVERS) {
  return array(values).slice(0, maxItems).map(value => truncate(value, max)).filter(value => value !== '')
}

/** JSON round-trip guard used before a record is appended. */
export function jsonSafe(value) {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return null
  }
}

function requireText(value, field) {
  const string = text(value).trim()
  if (string === '') throw new Error(`${field} is required`)
  return string
}

/** Normalize one proposed stage. */
export function stageSpec(value) {
  const source = object(value)
  const id = requireText(source.id, 'stage.id')
  const title = requireText(source.title, 'stage.title')
  const description = text(source.description).trim()
  const acceptance = array(source.acceptance).map(item => text(item).trim()).filter(Boolean)
  const dependencies = array(source.dependencies).map(item => text(item).trim()).filter(Boolean)
  const writeScope = text(source.writeScope).trim()
  const role = text(source.role).trim()
  const summary = text(source.summary).trim()
  return {
    id,
    title: truncate(title, 200),
    description: truncate(description, 4000),
    ...(summary === '' ? {} : { summary: truncate(summary, 40) }),
    acceptance: acceptance.slice(0, 30).map(item => truncate(item, 1000)),
    dependencies: [...new Set(dependencies)].slice(0, 32),
    ...(writeScope === '' ? {} : { writeScope: truncate(writeScope, 500) }),
    // Read-only stages never declare a scope and take no write lease.
    ...(source.readOnly === true && writeScope === '' ? { readOnly: true } : {}),
    ...(role === '' ? {} : { role: truncate(role, 50) }),
  }
}

/** Normalize one confirmed stage (full spec plus selection and route). */
export function confirmedStage(value) {
  const spec = stageSpec(value)
  const source = object(value)
  return {
    ...spec,
    selected: bool(source.selected, false),
    route: route(source.route),
    expectedRoute: route(source.expectedRoute ?? source.route),
  }
}

/** Normalize one stage check stored in a settled record. */
export function stageCheck(value) {
  const source = object(value)
  const status = CHECK_STATUSES.includes(source.status)
    ? source.status
    : bool(source.passed, false) ? 'passed' : 'failed'
  const index = int(source.index, 0)
  const evidence = truncate(source.evidence ?? '', MAX_EVIDENCE)
  return {
    ...(index >= 1 ? { index } : {}),
    text: truncate(source.text ?? source.check ?? '', 500),
    status,
    ...(evidence === '' ? {} : { evidence }),
  }
}

/**
 * Who decided one summary check: `stage` (the stage report), `lead` (a Lead
 * fill-in or downgrade, also every pre-index `model` item) or `host` (no
 * report covered the point).
 */
export const CHECK_SOURCES = Object.freeze(['stage', 'lead', 'host'])
export const SUMMARY_SOURCES = Object.freeze(['host', 'lead'])

/**
 * Why a completed stage needs the user's attention (P0-5), or null: it
 * returned no structured report, or reported at least one failed check.
 */
export function stageAttention(run) {
  if (run?.status !== 'completed') return null
  if (run.reportMissing === true) return 'no_report'
  return array(run.checks).some(check => check?.status === 'failed') ? 'failed_checks' : null
}

/** Normalize one summary check item. */
export function summaryCheck(value) {
  const source = object(value)
  const index = int(source.index, 0)
  const evidence = truncate(source.evidence ?? '', MAX_EVIDENCE)
  const reason = truncate(source.reason ?? '', 1000)
  return {
    stageId: text(source.stageId).trim(),
    ...(index >= 1 ? { index } : {}),
    text: truncate(source.text ?? '', 500),
    status: CHECK_STATUSES.includes(source.status) ? source.status : 'failed',
    source: CHECK_SOURCES.includes(source.source) ? source.source : 'lead',
    ...(evidence === '' ? {} : { evidence }),
    ...(reason === '' ? {} : { reason }),
  }
}

/** Delivery fallback states when a stage has no report text. */
export const DELIVERY_STATUSES = Object.freeze(['skipped', 'failed', 'interrupted', 'blocked', 'not_delivered', 'no_report'])

/** Normalize one delivered item. `status` explains a fallback summary. */
export function deliveredItem(value) {
  const source = object(value)
  const status = DELIVERY_STATUSES.includes(source.status) ? source.status : ''
  return {
    stageId: text(source.stageId).trim(),
    title: truncate(source.title ?? '', 200),
    summary: truncate(source.summary ?? '', MAX_DELIVERED),
    ...(status === '' ? {} : { status }),
  }
}

/** One user-facing leftover plus the structured reason it was generated from. */
function leftoverReason(value) {
  const source = object(value)
  const stageId = text(source.stageId).trim()
  return {
    code: text(source.code).trim() || 'lead',
    ...(stageId === '' ? {} : { stageId }),
    text: truncate(source.text ?? '', 500),
  }
}

/** Keep the visible items and their origins in sync, including older records. */
export function summaryLeftoversOf(value) {
  const source = object(value)
  const reasons = new Map()
  for (const item of array(source.leftoverReasons)) {
    const entry = leftoverReason(item)
    if (!isEmptyLeftover(entry.text) && !reasons.has(entry.text)) reasons.set(entry.text, entry)
  }
  const lines = new Set(array(source.leftovers).map(item => truncate(item, 500)).filter(item => !isEmptyLeftover(item)))
  // Earlier records capped the text list while retaining all reason entries.
  for (const line of reasons.keys()) lines.add(line)
  const legacyOverflow = array(source.leftoverReasons).length === 0 && array(source.leftovers).length === MAX_LEFTOVERS
    && lines.size === MAX_LEFTOVERS ? int(source.stats?.leftovers) - lines.size : 0
  const resolvedNotes = new Set(array(source.resolvedNotes).map(item => truncate(item, 500)).filter(Boolean))
  const remaining = []
  for (const line of lines) {
    const reason = reasons.get(line) ?? { code: source.source === 'host' ? 'host' : 'lead', text: line }
    if (isResolvedLeftover(line, reason.code)) resolvedNotes.add(line)
    else remaining.push(reason)
  }
  const leftoverReasons = remaining.slice(0, MAX_LEFTOVERS)
  const leftovers = leftoverReasons.map(item => item.text)
  const omitted = Math.min(Number.MAX_SAFE_INTEGER - leftovers.length,
    Math.max(remaining.length - leftovers.length, legacyOverflow, int(source.leftoversOmitted)))
  return { leftovers, leftoverReasons, ...(omitted === 0 ? {} : { leftoversOmitted: omitted }),
    ...(resolvedNotes.size === 0 ? {} : { resolvedNotes: [...resolvedNotes].slice(0, MAX_LEFTOVERS) }) }
}

/** Totals used by the Lead after the Host summary and after optional enrichment. */
export function summaryCounts(summary) {
  return {
    passed: summary.checks?.passed ?? 0,
    total: summary.checks?.total ?? 0,
    extraFailed: array(summary.extraChecks?.items).filter(item => item.status === 'failed').length,
    leftovers: summary.stats?.leftovers ?? (array(summary.leftovers).length + (summary.leftoversOmitted ?? 0)),
    delivered: summary.stats?.delivered ?? 0,
    completed: summary.stats?.completed ?? 0,
    totalStages: summary.stats?.totalStages ?? 0,
  }
}

/** Normalize one summary check bucket. */
function checksBucket(value) {
  const source = object(value)
  const items = array(source.items).map(summaryCheck)
  const passed = items.filter(item => item.status === 'passed').length
  return { passed, total: items.length, items }
}

export const modeSchema = record(value => ({ active: bool(object(value).active, false) }))

export const planProposedSchema = record(value => {
  const source = object(value)
  return {
    planId: requireText(source.planId, 'planId'),
    callId: text(source.callId).trim(),
    goal: truncate(source.goal ?? '', 2000),
    acceptance: array(source.acceptance).map(item => truncate(item, 1000)).filter(Boolean).slice(0, 30),
    stages: array(source.stages).map(stageSpec),
    // Localized auto-correction notes, surfaced to the user via the plan view.
    ...(array(source.warnings).length === 0 ? {} : { warnings: array(source.warnings).map(item => truncate(item, 1000)).filter(Boolean).slice(0, 30) }),
    ...(source.memory === undefined ? {} : { memory: normalizePlanMemory(source.memory) }),
    ...(text(source.template?.name).trim() === '' ? {} : { template: {
      name: truncate(source.template.name, 80), selected: array(source.template.selected).map(item => truncate(item, 32)).filter(Boolean).slice(0, 32),
    } }),
    proposedAt: int(source.proposedAt, 0),
  }
})

export const planConfirmedSchema = record(value => {
  const source = object(value)
  return {
    planId: requireText(source.planId, 'planId'),
    acceptance: array(source.acceptance).map(item => truncate(item, 1000)).filter(Boolean).slice(0, 30),
    stages: array(source.stages).map(confirmedStage),
    at: int(source.at, 0),
  }
})

export const planDecisionSchema = record(value => {
  const source = object(value)
  const kind = PLAN_DECISIONS.includes(source.kind) ? source.kind : 'cancel'
  const feedback = text(source.feedback).trim()
  return { planId: requireText(source.planId, 'planId'), kind, ...(feedback === '' ? {} : { feedback: truncate(feedback, 2000) }), at: int(source.at, 0) }
})

export const stageStartedSchema = record(value => {
  const source = object(value)
  const childSessionId = text(source.childSessionId).trim()
  return {
    planId: requireText(source.planId, 'planId'),
    stageId: requireText(source.stageId, 'stageId'),
    attempt: Math.max(1, int(source.attempt, 1)),
    route: route(source.route),
    expectedRoute: route(source.expectedRoute ?? source.route),
    actualRoute: route(source.actualRoute),
    autoRetries: Math.max(0, int(source.autoRetries, 0)),
    ...(childSessionId === '' ? {} : { childSessionId }),
    at: int(source.at, 0),
  }
})

export const stageSettledSchema = record(value => {
  const source = object(value)
  const status = TERMINAL.includes(source.status) ? source.status : 'failed'
  const stopReason = text(source.stopReason).trim()
  const diagnostic = text(source.diagnostic).trim()
  const childSessionId = text(source.childSessionId).trim()
  const files = truncateList(source.files, 500, MAX_FILES)
  const contracts = truncateList(source.contracts, 1000, MAX_CONTRACTS)
  const code = REASON_CODES.includes(source.reasonCode) ? source.reasonCode : ''
  return {
    planId: requireText(source.planId, 'planId'),
    stageId: requireText(source.stageId, 'stageId'),
    status,
    attempt: Math.max(0, int(source.attempt, 0)),
    route: route(source.route),
    expectedRoute: route(source.expectedRoute ?? source.route),
    actualRoute: route(source.actualRoute),
    autoRetries: Math.max(0, int(source.autoRetries, 0)),
    ...(childSessionId === '' ? {} : { childSessionId }),
    ...(stopReason === '' ? {} : { stopReason }),
    ...(code === '' ? {} : { reasonCode: code }),
    delivered: truncateList(source.delivered, MAX_DELIVERED, MAX_DELIVERED_ITEMS),
    checks: array(source.checks).slice(0, MAX_CHECKS).map(stageCheck),
    leftovers: truncateList(source.leftovers, 500),
    ...(files.length === 0 ? {} : { files }),
    ...(contracts.length === 0 ? {} : { contracts }),
    ...(source.reportMissing === true ? { reportMissing: true } : {}),
    ...(diagnostic === '' ? {} : { diagnostic: truncate(diagnostic, MAX_DIAGNOSTIC) }),
    at: int(source.at, 0),
  }
})

export const stageActionSchema = record(value => {
  const source = object(value)
  const feedback = text(source.feedback).trim()
  return {
    planId: requireText(source.planId, 'planId'),
    stageId: requireText(source.stageId, 'stageId'),
    action: requireText(source.action, 'action'),
    route: route(source.route),
    ...(feedback === '' ? {} : { feedback: truncate(feedback, 2000) }),
    at: int(source.at, 0),
  }
})

export const summarySchema = record(value => {
  const source = object(value)
  const leftovers = summaryLeftoversOf(source)
  return {
    planId: requireText(source.planId, 'planId'),
    callId: text(source.callId).trim(),
    delivered: array(source.delivered).map(deliveredItem).slice(0, MAX_DELIVERED_ITEMS),
    // `host`: written by the Host as soon as every stage settled; `lead`:
    // written or enriched through forge_report_summary (all older records).
    source: SUMMARY_SOURCES.includes(source.source) ? source.source : 'lead',
    checks: checksBucket(source.checks),
    extraChecks: checksBucket(source.extraChecks),
    commentary: truncate(source.commentary ?? '', MAX_COMMENTARY),
    ...leftovers,
    ...(source.stats === undefined ? {} : { stats: {
      delivered: Math.max(0, int(source.stats?.delivered, 0)),
      completed: Math.max(0, int(source.stats?.completed, 0)),
      totalStages: Math.max(0, int(source.stats?.totalStages, 0)),
      leftovers: leftovers.leftovers.length + (leftovers.leftoversOmitted ?? 0),
    } }),
    at: int(source.at, 0),
  }
})

export const summaryDecisionSchema = record(value => {
  const source = object(value)
  const decision = SUMMARY_DECISIONS.includes(source.decision) ? source.decision : 'rework'
  const note = text(source.note).trim()
  const feedback = text(source.feedback).trim()
  const extraChecks = truncateList(source.extraChecks, 1000, 20)
  const stageIds = [...new Set(array(source.stageIds).map(item => text(item).trim()).filter(Boolean))].slice(0, 32)
  return {
    planId: requireText(source.planId, 'planId'),
    decision,
    ...(note === '' ? {} : { note: truncate(note, 2000) }),
    ...(feedback === '' ? {} : { feedback: truncate(feedback, 2000) }),
    ...(extraChecks.length === 0 ? {} : { extraChecks }),
    ...(stageIds.length === 0 ? {} : { stageIds }),
    at: int(source.at, 0),
  }
})

/**
 * A request queued while a round is still running (UX-2.2). An empty message
 * is the durable clear marker written after the Host delivered it.
 */
export const queuedRequestSchema = record(value => {
  const source = object(value)
  return {
    planId: text(source.planId).trim(),
    message: truncate(source.message ?? '', MAX_DELIVERED),
    at: int(source.at, 0),
  }
})

export const nudgedSchema = record(value => {  const source = object(value)
  return {
    planId: requireText(source.planId, 'planId'),
    revision: Math.max(1, int(source.revision, 1)),
    round: Math.max(0, int(source.round, 0)),
    at: int(source.at, 0),
  }
})

export const nudgeRoundSchema = record(value => {
  const source = object(value)
  return {
    planId: requireText(source.planId, 'planId'),
    round: Math.max(0, int(source.round, 0)),
    at: int(source.at, 0),
  }
})

const stageWait = source => ({
  planId: requireText(source.planId, 'planId'),
  stageId: requireText(source.stageId, 'stageId'),
  attempt: Math.max(1, int(source.attempt, 1)),
  route: route(source.route ?? source.expectedRoute),
  expectedRoute: route(source.expectedRoute ?? source.route),
  actualRoute: route(source.actualRoute),
  autoRetries: Math.max(0, int(source.autoRetries, 0)),
  ...(text(source.childSessionId).trim() === '' ? {} : { childSessionId: text(source.childSessionId).trim() }),
  ...(REASON_CODES.includes(source.reasonCode) ? { reasonCode: source.reasonCode } : {}),
  diagnostic: truncate(source.diagnostic ?? '', MAX_DIAGNOSTIC),
  at: int(source.at, 0),
})

/**
 * Why a ready stage is not starting yet. `null` clears the reason.
 *   write_scope_conflict: another writer holds an overlapping lease (blockedBy);
 *   capacity: no subagent slot (recorded once per wait, polling backs off);
 *   route_unavailable: the model route check could not run and is retried.
 */
export const QUEUE_REASONS = Object.freeze(['write_scope_conflict', 'capacity', 'route_unavailable'])

export const stageQueuedSchema = record(value => {
  const source = object(value)
  const reason = QUEUE_REASONS.includes(source.reason) ? source.reason : null
  const diagnostic = truncate(source.diagnostic ?? '', MAX_DIAGNOSTIC)
  return {
    planId: requireText(source.planId, 'planId'),
    stageId: requireText(source.stageId, 'stageId'),
    reason,
    blockedBy: array(source.blockedBy).map(item => ({ planId: text(item?.planId), stageId: text(item?.stageId) })),
    ...(reason !== null && Number.isSafeInteger(source.queuedSince) ? { queuedSince: source.queuedSince } : {}),
    ...(reason !== null && diagnostic !== '' ? { diagnostic } : {}),
    at: int(source.at, 0),
  }
})

/** `check` tells a real model mismatch from a check that could not run. */
export const MODEL_CHECKS = Object.freeze(['mismatch', 'unavailable'])

export const stageModelCheckSchema = record(source => ({
  ...stageWait(source),
  check: MODEL_CHECKS.includes(source.check) ? source.check : 'mismatch',
}))
export const stageRetryScheduledSchema = record(source => ({
  ...stageWait(source),
  retryAt: int(source.retryAt, 0),
  ...(AUTO_RETRY_REASONS.includes(source.retryReason) ? { retryReason: source.retryReason } : {}),
}))
export const stageModelDecisionSchema = record(source => ({
  ...stageWait(source),
  action: requireText(source.action, 'action'),
}))
export const artifactsSchema = record(source => ({
  planId: requireText(source.planId, 'planId'),
  directory: text(source.directory),
  error: truncate(source.error ?? '', 2000),
  at: int(source.at, 0),
}))

/** Schema table used by the projection fold. */
export const RECORD_SCHEMAS = Object.freeze({
  mode: modeSchema,
  'plan-proposed': planProposedSchema,
  'plan-confirmed': planConfirmedSchema,
  'plan-decision': planDecisionSchema,
  'stage-started': stageStartedSchema,
  'stage-queued': stageQueuedSchema,
  'stage-settled': stageSettledSchema,
  'stage-action': stageActionSchema,
  summary: summarySchema,
  'summary-decision': summaryDecisionSchema,
  'queued-request': queuedRequestSchema,
  nudged: nudgedSchema,
  'nudge-exhausted': record(value => ({ ...nudgedSchema.parse(value), reason: truncate(value.reason, 1000) })),
  'nudge-round': nudgeRoundSchema,
  'stage-model-check': stageModelCheckSchema,
  'stage-model-decision': stageModelDecisionSchema,
  'stage-retry-scheduled': stageRetryScheduledSchema,
  artifacts: artifactsSchema,
})

/** Durable dedupe key of one all-settled notice (plan revision and execution round). */
export function nudgeKey(planId, revision, round) {
  return `${planId}:${Math.max(1, revision)}:${Math.max(0, round)}`
}

/** Return the record name after the plugin namespace, or undefined. */
export function recordName(type) {
  return typeof type === 'string' && type.startsWith(NS) ? type.slice(NS.length) : undefined
}

/** Build the record payload for a settled stage. */
export function stageSettledData(value) {
  return stageSettledSchema.parse({ ...value, at: value.at ?? Date.now() })
}

/** Build the record payload for a proposed plan. */
export function planProposedData(value) {
  return planProposedSchema.parse({ ...value, proposedAt: value.proposedAt ?? Date.now() })
}

/** Build the record payload for a confirmed plan. */
export function planConfirmedData(value) {
  return planConfirmedSchema.parse({ ...value, at: value.at ?? Date.now() })
}

/** Build the record payload for a summary. */
export function summaryData(value) {
  return summarySchema.parse({ ...value, at: value.at ?? Date.now() })
}

export { MAX_DELIVERED, MAX_DIAGNOSTIC, MAX_CHECKS }
