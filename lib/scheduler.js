/**
 * Forge stage scheduler.
 *
 * Dependency/readiness derivation is pure and unit-tested. The class is wired
 * with injected callbacks so tests can replace `startActivation`, the
 * projection reader, and the record writer.
 */

import { realpathSync } from 'node:fs'
import path from 'node:path'

/**
 * Declared scopes are scheduling hints, never filesystem permissions. Only
 * simple relative paths or a literal directory followed by /** are proved
 * disjoint. Everything ambiguous takes a globally exclusive lease.
 */
export function normalizedWriteScope(value) {
  if (typeof value !== 'string' || value.trim() === '') return null
  const text = value.trim().replace(/\\/g, '/')
  if (/[\s,;!{}\[\]?\0]/.test(text) || path.posix.isAbsolute(text) || /^[a-z]:/i.test(text)) return null
  const directory = text.endsWith('/**') || text.endsWith('/')
  const literal = text.endsWith('/**') ? text.slice(0, -3) : text.replace(/\/$/, '')
  if (literal.includes('*') || literal.split('/').some(part => part === '..' || part === '')) return null
  const normalized = path.posix.normalize(literal)
  if (normalized === '.' || normalized === '') return null
  return { path: normalized, directory }
}

/** Resolve existing ancestors too: new files under a linked directory alias. */
function canonicalPath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return null
  let current = path.resolve(value)
  const tail = []
  for (;;) {
    try {
      return path.join(realpathSync.native(current), ...tail).replace(/\\/g, '/').toLowerCase().replace(/\/$/, '')
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error?.code)) return null
      const parent = path.dirname(current)
      if (parent === current) return null
      tail.unshift(path.basename(current))
      current = parent
    }
  }
}

export function workspaceWriteRegion(cwd, scope) {
  const workspace = canonicalPath(cwd)
  if (workspace === null) return null // unknown workspace conflicts globally
  const normalized = normalizedWriteScope(scope)
  if (normalized === null) return null // unknown scope conflicts globally, not just within cwd
  const resolved = canonicalPath(path.resolve(cwd, normalized.path))
  if (resolved === null || (resolved !== workspace && !resolved.startsWith(`${workspace}/`))) return null
  return { path: resolved, directory: normalized.directory }
}

export function writeRegionsConflict(a, b) {
  if (a === null || b === null) return true
  // A plain path may name a directory. Treat it as a subtree as well; falsely
  // serializing two stages is safer than assuming an unverified path is a file.
  return a.path === b.path || a.path.startsWith(`${b.path}/`) || b.path.startsWith(`${a.path}/`)
}

/**
 * Write leases held by in-flight writers and the runs waiting for one. The
 * registry belongs to one scheduler (one service instance) and spans all of
 * its sessions; tests may share one registry between schedulers.
 */
export function createWriteLeaseRegistry() {
  return { leases: new Set(), waiters: new Set() }
}

import { childPrompt, reportFollowUpPrompt, STAGE_REPORT_SCHEMA } from './prompt.js'
import { CHECK_STATUSES, RECORD, stageAttention, stageSettledData, truncate } from './events.js'
import { checkIndex } from './checks.js'
import { isRetestStage } from './plan.js'

const TERMINAL = new Set(['completed', 'failed', 'skipped', 'interrupted'])
const TERMINAL_OR_BLOCKED = new Set([...TERMINAL, 'blocked', 'needs_attention'])
const OK_OR_SKIPPED = new Set(['completed', 'skipped'])

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const list = value => (Array.isArray(value) ? value : [])

/** A completed stage with failed checks or no report that the user has not continued past. */
export const needsAttention = run => stageAttention(run) !== null && run.attentionAcknowledged !== true

/** Selected stages of a confirmed plan. */
export function selectedStages(confirmed) {
  return (confirmed?.stages ?? []).filter(stage => stage.selected === true)
}

/** Derive one stage's effective status, including blocked and needs_attention. */
export function statusOf(confirmed, runs, stageId, memo = new Map()) {
  if (memo.has(stageId)) return memo.get(stageId)
  const stage = (confirmed?.stages ?? []).find(candidate => candidate.id === stageId)
  if (stage === undefined) return 'unselected'
  if (stage.selected !== true) return 'unselected'
  const runStatus = runs?.[stageId]?.status
  if (['running', 'waiting_model', 'retry_wait'].includes(runStatus)) return runStatus
  if (TERMINAL.has(runStatus)) return runStatus === 'completed' && needsAttention(runs[stageId]) ? 'needs_attention' : runStatus
  memo.set(stageId, 'pending')
  for (const dep of stage.dependencies ?? []) {
    const depStage = (confirmed?.stages ?? []).find(candidate => candidate.id === dep)
    if (depStage === undefined || depStage.selected !== true) continue
    const depStatus = statusOf(confirmed, runs, dep, memo)
    if (depStatus === 'failed' || depStatus === 'interrupted' || depStatus === 'blocked') {
      memo.set(stageId, 'blocked')
      return 'blocked'
    }
  }
  memo.set(stageId, 'pending')
  return 'pending'
}

/**
 * Whether a selected stage can start now. With `gate` (gateOnFailedChecks)
 * a needs_attention dependency pauses its dependents until the user acts.
 */
export function isReady(confirmed, runs, stageId, { gate = false } = {}) {
  const stage = (confirmed?.stages ?? []).find(candidate => candidate.id === stageId)
  if (stage === undefined || stage.selected !== true) return false
  if (statusOf(confirmed, runs, stageId) !== 'pending') return false
  for (const dep of stage.dependencies ?? []) {
    const depStage = (confirmed?.stages ?? []).find(candidate => candidate.id === dep)
    if (depStage === undefined || depStage.selected !== true) continue
    const depStatus = statusOf(confirmed, runs, dep)
    if (!OK_OR_SKIPPED.has(depStatus) && (gate || depStatus !== 'needs_attention')) return false
  }
  return true
}

/** The dependency that blocks a stage, or undefined. */
export function blockedBy(confirmed, runs, stageId, seen = new Set()) {
  const stage = (confirmed?.stages ?? []).find(candidate => candidate.id === stageId)
  if (stage === undefined || seen.has(stageId)) return undefined
  seen.add(stageId)
  for (const dep of stage.dependencies ?? []) {
    const depStage = (confirmed?.stages ?? []).find(candidate => candidate.id === dep)
    if (depStage === undefined || depStage.selected !== true) continue
    const depStatus = statusOf(confirmed, runs, dep)
    if (depStatus === 'failed' || depStatus === 'interrupted' || depStatus === 'blocked') return dep
    const nested = blockedBy(confirmed, runs, dep, seen)
    if (nested !== undefined) return nested
  }
  return undefined
}

/**
 * Whether every selected stage is terminal (blocked counts as terminal).
 * With `gate`, an unresolved needs_attention stage keeps the round open.
 */
export function allSelectedTerminal(confirmed, runs, { gate = false } = {}) {
  const stages = selectedStages(confirmed)
  if (stages.length === 0) return false
  return stages.every(stage => {
    const status = statusOf(confirmed, runs, stage.id)
    return TERMINAL_OR_BLOCKED.has(status) && !(gate && status === 'needs_attention')
  })
}

/** Effective parallelism for this run. */
export function parallelism(config) {
  const value = Number.isSafeInteger(config?.maxParallel) ? config.maxParallel : 4
  return Math.min(8, Math.max(1, value))
}

/** Convert a stored route to subagent `agentOptions`. */
export function routeToAgentOptions(route) {
  if (route === null || route === undefined) return undefined
  if (typeof route.provider !== 'string' || route.provider === '') return undefined
  if (typeof route.model !== 'string' || route.model === '') return undefined
  return {
    provider: route.provider,
    model: route.model,
    ...(typeof route.reasoningEffort === 'string' && route.reasoningEffort !== ''
      ? { reasoningEffort: route.reasoningEffort }
      : {}),
  }
}

function waitForAbort(signal) {
  if (signal.aborted) return { aborted: Promise.resolve(), cleanup: () => undefined }
  let listener
  const aborted = new Promise(resolve => {
    listener = () => resolve()
    signal.addEventListener('abort', listener, { once: true })
  })
  return { aborted, cleanup: () => signal.removeEventListener('abort', listener) }
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error ?? 'unknown error')
}

const MISSING_REPORT = '阶段未返回结构化报告'
const CAPACITY_ERROR = 'ACTIVATION_LIMIT_REACHED'
// Capacity polling backs off exponentially from 2 s to 30 s per stage.
const CAPACITY_RETRY_MS = 2000
const CAPACITY_MAX_MS = 30_000
// A route check that could not run (llm offline, timeout) is retried with
// these delays before the stage waits for the user; no stage attempt is spent.
export const ROUTE_CHECK_RETRY_DELAYS = Object.freeze([1000, 4000, 10_000])
// Only these explicit start error codes mean "fork is not available here".
const FORK_FALLBACK_CODES = new Set(['UNSUPPORTED_CAPABILITY', 'UNSUPPORTED_PROVIDER', 'PROVIDER_UNAVAILABLE', 'PROVIDER_NOT_FOUND'])
const UNREACHABLE_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])

function childTransientFailure(result) {
  if (result.stopReason !== 'error') return null
  const diagnostic = String(result.diagnostic ?? '')
  if (/\b(?:ETIMEDOUT|TimeoutError|timed out|timeout|deadline exceeded)\b/i.test(diagnostic)) return 'timeout'
  if (/\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|fetch failed|socket hang up|connection (?:refused|reset|closed)|network (?:error|failure|lost))\b/i.test(diagnostic)) return 'network'
  return null
}

function startRetryReason(error, stage) {
  const code = error?.code ?? error?.cause?.code
  // Connection establishment failures are pre-dispatch. A timeout or reset
  // can happen after dispatch, so it can only be retried for read-only work.
  if (UNREACHABLE_CODES.has(code)) return 'network'
  if (stage.readOnly !== true) return null
  return childTransientFailure({ stopReason: 'error', diagnostic: [code, error?.name, errorText(error)].join(' ') })
}

/**
 * Whether a start failure means "no subagent capacity right now" rather than
 * a problem with the stage itself (`ActivationPool.reserve` throws
 * `ACTIVATION_LIMIT_REACHED` once `maxActiveSubagents` children are live).
 */
export function isCapacityError(error) {
  if (error === null || typeof error !== 'object') return false
  if (error.code === CAPACITY_ERROR) return true
  if (/subagent limit reached/i.test(String(error.message ?? ''))) return true
  const cause = error.cause
  return cause !== undefined && cause !== error && isCapacityError(cause)
}

/** Whether a fork start failure may fall back to spawn (explicit codes only). */
export function isForkFallbackError(error) {
  if (error === null || typeof error !== 'object') return false
  if (FORK_FALLBACK_CODES.has(error.code)) return true
  const cause = error.cause
  return cause !== undefined && cause !== error && isForkFallbackError(cause)
}

/** Capacity polling delay after the n-th consecutive rejection (0-based). */
export function capacityDelay(base, tries) {
  return Math.min(CAPACITY_MAX_MS, Math.max(0, base) * 2 ** Math.min(tries, 10))
}

/** Extract plain text from a subagent output content array. */
export function outputText(output) {
  if (!Array.isArray(output)) return ''
  return output
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text')
    .map(block => String(block.text ?? ''))
    .join('\n')
    .trim()
}

/** Normalize the structured stage report returned by the child. */
export function normalizeReport(structured) {
  if (!isObject(structured)) return null
  const delivered = Array.isArray(structured.delivered)
    ? structured.delivered.map(item => truncate(item, 16000)).filter(Boolean)
    : []
  const checks = Array.isArray(structured.checks)
    ? structured.checks.map(item => {
        // `index` names the acceptance point (A1 = 1); `passed` is the
        // pre-index report shape. Entries are never dropped for an empty text
        // when they carry an index, so later points keep their position.
        const entry = isObject(item) ? item : {}
        const index = checkIndex(entry.index, entry.text)
        const evidence = truncate(entry.evidence ?? '', 1000)
        return {
          ...(index === null ? {} : { index }),
          text: truncate(entry.text ?? '', 500),
          status: CHECK_STATUSES.includes(entry.status) ? entry.status : entry.passed === true ? 'passed' : 'failed',
          ...(evidence === '' ? {} : { evidence }),
        }
      }).filter(item => item.text !== '' || item.index !== undefined)
    : []
  const leftovers = Array.isArray(structured.leftovers)
    ? structured.leftovers.map(item => truncate(item, 500)).filter(Boolean)
    : []
  const files = list(structured.files).slice(0, 50).map(item => truncate(item, 500)).filter(Boolean)
  const contracts = list(structured.contracts).slice(0, 30).map(item => truncate(item, 1000)).filter(Boolean)
  return {
    delivered, checks, leftovers,
    ...(files.length === 0 ? {} : { files }),
    ...(contracts.length === 0 ? {} : { contracts }),
  }
}

/** Delivered text injected per stage; listed files/contracts leave less room for prose. */
export const UPSTREAM_DELIVERED_MAX = 3000
const UPSTREAM_ABRIDGED_MAX = 1500

function stageResult(stage, run, delivered, { compact = false } = {}) {
  const files = list(run?.files)
  const contracts = list(run?.contracts)
  const childSessionId = typeof run?.childSessionId === 'string' && run.childSessionId !== '' ? run.childSessionId : undefined
  return {
    title: stage.title,
    status: run === undefined ? 'pending' : needsAttention(run) ? 'needs_attention' : String(run.status ?? 'pending'),
    ...(childSessionId === undefined ? {} : { childSessionId }),
    files,
    contracts,
    delivered: truncate(delivered, files.length || contracts.length ? UPSTREAM_ABRIDGED_MAX : UPSTREAM_DELIVERED_MAX),
    failedChecks: compact ? [] : list(run?.checks).filter(check => check?.status === 'failed').map(check => String(check.text ?? '')).filter(Boolean),
    leftovers: compact ? [] : list(run?.leftovers).slice(0, 10).map(String),
  }
}

/** "Upstream results" of a stage's selected dependencies (P0-1). */
export function upstreamResults(confirmed, runs, dependencies) {
  const stages = confirmed?.stages ?? []
  return list(dependencies)
    .map(id => stages.find(candidate => candidate.id === id))
    .filter(stage => stage !== undefined && stage.selected === true)
    .map(stage => stageResult(stage, runs?.[stage.id], list(runs?.[stage.id]?.delivered).join('\n\n')))
}

/**
 * Context of a retest stage (P1-7): what every other selected stage
 * delivered (the summary's text first) and the failed checks of the summary.
 */
export function retestResults(confirmed, runs, summary, selfId) {
  const titles = new Map((confirmed?.stages ?? []).map(stage => [stage.id, stage.title]))
  const summarized = new Map(list(summary?.delivered).map(item => [item?.stageId, String(item?.summary ?? '')]))
  return {
    stages: selectedStages(confirmed).filter(stage => stage.id !== selfId).map(stage => stageResult(stage, runs?.[stage.id],
      summarized.get(stage.id) || list(runs?.[stage.id]?.delivered).join('\n\n'), { compact: true })),
    failedChecks: list(summary?.checks?.items)
      .filter(item => item?.status === 'failed' && String(item.text ?? '') !== '')
      .map(item => (titles.has(item.stageId) ? `${titles.get(item.stageId)}: ${item.text}` : String(item.text))),
  }
}

/** Retry context (P0-5): the user's feedback plus the previous attempt, or null. */
export function retryContext(previous, feedback = '') {
  const note = truncate(feedback ?? '', 2000)
  const delivered = truncate(list(previous?.delivered).join('\n\n'), UPSTREAM_DELIVERED_MAX)
  const failedChecks = list(previous?.checks).filter(check => check?.status === 'failed').map(check => String(check.text ?? '')).filter(Boolean)
  const leftovers = list(previous?.leftovers).slice(0, 10).map(String)
  if (note === '' && delivered === '' && failedChecks.length === 0 && leftovers.length === 0) return null
  return { ...(note === '' ? {} : { feedback: note }), delivered, failedChecks, leftovers }
}

/** Subagent label with the attempt number, within the 64-character limit (UX-2.6). */
export function stageLabel(stageId, attempt, suffix = '') {
  const tail = `#${Math.max(1, attempt)}${suffix}`
  return `${`forge:${stageId}`.slice(0, 64 - tail.length)}${tail}`
}

export class ForgeScheduler {
  /**
   * @param {object} deps
   * @param {() => object} deps.config current settings
   * @param {(session: object) => object} deps.state projection state reader
   * @param {(session: object, type: string, data: object) => unknown} deps.append record writer
   * @param {(spec: object) => Promise<object>} deps.startActivation subagent starter
   * @param {(agent: object, planId: string) => void} deps.nudge all-settled notifier
   * @param {(agent: object) => boolean} [deps.isLive]
   * @param {{warn: Function, error: Function}} deps.logger
   * @param {() => number} [deps.now]
   */
  constructor(deps) {
    this.deps = deps
    this.runs = new Map()
    this.disposals = new WeakMap()
    this.now = deps.now ?? (() => Date.now())
    this.writeLeases = deps.writeLeases ?? createWriteLeaseRegistry()
  }

  config() {
    return this.deps.config()
  }

  state(session) {
    return this.deps.state(session)
  }

  confirmedOf(session) {
    return this.state(session).plan?.confirmed ?? null
  }

  runsOf(session) {
    return this.state(session).runs ?? {}
  }

  hasRun(session) {
    const run = this.runs.get(session)
    return run !== undefined && !run.controller.signal.aborted
  }

  /** Whether a stage is already being started or has a queued retry. */
  isBusy(session, stageId) {
    const run = this.runs.get(session)
    return run !== undefined && (run.pending.has(stageId) || run.forcedRoutes.has(stageId))
  }

  /** Whether any of these stages is being started or has a queued retry. */
  anyBusy(session, stageIds) {
    return stageIds.some(stageId => this.isBusy(session, stageId))
  }

  /** Create a run without draining. */
  ensureRun(agent, planId) {
    const session = agent.session
    const existing = this.runs.get(session)
    if (existing !== undefined && existing.done !== true && !existing.controller.signal.aborted) {
      if (existing.planId !== planId) {
        existing.controller.abort()
        this.runs.delete(session)
      } else {
        return existing
      }
    }
    const controller = new AbortController()
    const run = {
      planId,
      agent,
      controller,
      signal: controller.signal,
      activations: new Set(),
      starting: 0,
      pending: new Set(),
      wake: null,
      forcedRoutes: new Map(),
      // Stages waiting for subagent capacity; each has a retry timer.
      requeued: new Set(),
      capacityTimers: new Set(),
      // stageId -> { since, tries } while the stage waits for capacity.
      capacityWaits: new Map(),
      // stageId -> unavailable route checks in a row / its retry timer.
      routeChecks: new Map(),
      routeWaits: new Map(),
      retryTimers: new Map(),
      timers: new Set(),
      stopped: false,
      writeWaits: new Map(),
      leases: new Set(),
      // stageId -> retryContext() of a user retry, kept until the stage settles.
      retryContext: new Map(),
      nudged: false,
    }
    this.runs.set(session, run)
    return run
  }

  /** Ensure a run exists and start draining it. */
  launch(agent, planId) {
    const run = this.ensureRun(agent, planId)
    if (run.started === true) return run
    run.started = true
    void this.drain(agent, run)
      .catch(error => this.deps.logger.warn('forge-mode: scheduler failed %o', error))
      .finally(() => {
        this.writeLeases.waiters.delete(run)
        for (const stageId of [...run.writeWaits.keys()]) this.queueWrite(run, { id: stageId }, [])
        this.clearQueueNotices(run)
        run.done = true
        if (this.runs.get(agent.session) === run) this.runs.delete(agent.session)
        this.finish(agent, planId, run)
      })
    return run
  }

  queueWrite(run, stage, blockers) {
    const reason = blockers.length ? 'write_scope_conflict' : null
    const blockedBy = blockers.map(item => ({ planId: item.run.planId, stageId: item.stageId }))
    const key = JSON.stringify({ reason, blockedBy })
    if (run.writeWaits.get(stage.id) === key || (reason === null && !run.writeWaits.has(stage.id))) return
    if (reason === null) run.writeWaits.delete(stage.id)
    else run.writeWaits.set(stage.id, key)
    this.notifyQueue(run, { planId: run.planId, stageId: stage.id, reason, blockedBy })
  }

  notifyQueue(run, notice) {
    try { this.deps.onQueue?.(run.agent, notice) }
    catch (error) { this.deps.logger.warn('forge-mode: queue notice failed %o', error) }
  }

  /** Clear the capacity / route-check queue reason of stages that left the queue unstarted. */
  clearQueueNotices(run) {
    const stageIds = new Set([...run.capacityWaits.keys(), ...run.routeChecks.keys()])
    run.capacityWaits.clear()
    run.routeChecks.clear()
    for (const stageId of stageIds) this.notifyQueue(run, { planId: run.planId, stageId, reason: null, blockedBy: [] })
  }

  reserveWrite(run, stage) {
    // A read-only stage writes nothing: it neither waits for nor registers a
    // write lease. The returned handle is not in the registry, so releasing it
    // is a no-op.
    if (stage.readOnly === true) {
      this.queueWrite(run, stage, [])
      return { run, stageId: stage.id, region: null, activation: null, readOnly: true }
    }
    const region = workspaceWriteRegion(run.agent.session.header?.cwd, stage.writeScope)
    const blockers = [...this.writeLeases.leases].filter(lease => writeRegionsConflict(region, lease.region))
    this.queueWrite(run, stage, blockers)
    if (blockers.length) return null
    const lease = { run, stageId: stage.id, region, writeScope: stage.writeScope ?? null, heldSince: this.now(), activation: null }
    this.writeLeases.leases.add(lease)
    run.leases.add(lease)
    return lease
  }

  releaseWrite(lease) {
    if (lease === null || !this.writeLeases.leases.delete(lease)) return
    lease.run.leases.delete(lease)
    for (const waiter of this.writeLeases.waiters) waiter.wake?.resolve()
  }

  /** Write leases still held, oldest first (for the card and /forge doctor). */
  heldLeases() {
    const now = this.now()
    return [...this.writeLeases.leases].map(lease => ({
      sessionId: String(lease.run.agent?.session?.id ?? ''),
      planId: lease.run.planId,
      stageId: lease.stageId,
      writeScope: lease.writeScope,
      heldSince: lease.heldSince,
      heldMs: Math.max(0, now - lease.heldSince),
      running: lease.activation !== null,
      stopped: lease.run.signal.aborted,
      ...(lease.activation?.childId === undefined ? {} : { childSessionId: String(lease.activation.childId) }),
    })).sort((a, b) => a.heldSince - b.heldSince)
  }

  /**
   * Release one held lease after the user confirmed it, so queued writers can
   * proceed. Never called automatically. A live holder child is asked to stop
   * (dispose); its attempt then settles as interrupted (`stopReason:
   * 'aborted'`, `diagnostic`) and is never auto-retried, so it does not take
   * the lease again. A child that ignores the disposal may keep writing.
   * Returns the released lease (plus its holder agent) or null.
   */
  forceReleaseLease(planId, stageId, { diagnostic } = {}) {
    const lease = [...this.writeLeases.leases].find(item => item.run.planId === planId && item.stageId === stageId)
    if (lease === undefined) return null
    const summary = this.heldLeases().find(item => item.planId === planId && item.stageId === stageId)
    this.deps.logger.warn('forge-mode: write lease of %s/%s force-released by the user', planId, stageId)
    if (lease.activation !== null) {
      lease.run.forceReleased ??= new Map()
      lease.run.forceReleased.set(stageId, {
        diagnostic: diagnostic ?? 'write lease force-released by the user',
        reasonCode: 'lease_released',
      })
      void this.disposeActivation(lease.run, lease.activation)
    }
    this.releaseWrite(lease)
    return { ...summary, agent: lease.run.agent }
  }

  async disposeActivation(run, activation) {
    if (this.disposals.has(activation)) return this.disposals.get(activation)
    const disposal = Promise.resolve().then(() => activation.dispose?.()).then(() => {
      for (const lease of run.leases) if (lease.activation === activation) this.releaseWrite(lease)
    }).catch(error => {
      // A rejected disposal does not prove that the writer stopped. The result
      // handler still releases its lease once the actual activation finishes.
      this.deps.logger.warn('forge-mode: activation disposal failed; write lease retained %o', error)
    })
    this.disposals.set(activation, disposal)
    return disposal
  }

  async drain(agent, run) {
    const session = agent.session
    for (;;) {
      if (run.signal.aborted) return
      if (this.deps.isLive !== undefined && !this.deps.isLive(agent)) return
      const confirmed = this.confirmedOf(session)
      if (confirmed === null || confirmed.planId !== run.planId) return
      const stages = selectedStages(confirmed)
      if (stages.length === 0) return
      const runs = this.runsOf(session)
      const limit = parallelism(this.config())
      const gate = this.config().gateOnFailedChecks === true
      const ready = stages.filter(stage => {
        if (run.pending.has(stage.id) || run.requeued.has(stage.id) || run.retryTimers.has(stage.id) || run.routeWaits.has(stage.id)) return false
        if (run.forcedRoutes.has(stage.id)) return true
        return isReady(confirmed, runs, stage.id, { gate })
      })
      for (const stageId of [...run.writeWaits.keys()]) {
        if (!ready.some(stage => stage.id === stageId)) this.queueWrite(run, { id: stageId }, [])
      }
      // Install the wake before starting anything: a start that fails
      // synchronously must be able to wake this loop.
      run.wake = Promise.withResolvers()
      let started = false
      this.writeLeases.waiters.add(run)
      for (const stage of ready) {
        if (run.activations.size + run.starting >= limit) break
        // `isReady` already requires every selected direct dependency to be
        // completed or skipped, so a ready stage is never blocked. Do not
        // re-check `blockedBy` here: it walks through completed/skipped
        // stages towards a failed ancestor, which would park `c` forever in
        // a -> b -> c after the user retried or skipped `b`.
        const lease = this.reserveWrite(run, stage)
        if (lease === null) continue
        const forced = run.forcedRoutes.get(stage.id)
        run.forcedRoutes.delete(stage.id)
        started = true
        run.starting += 1
        run.pending.add(stage.id)
        // A pending stage that already has an attempt is a user retry whose
        // start was cut short (restart): start it as the next attempt on the
        // retried route.
        const prior = runs[stage.id]
        const resumed = forced === undefined && prior?.status === 'pending' && prior.attempt > 0
        const attempt = forced?.attempt ?? (resumed ? prior.attempt + 1 : 1)
        const route = forced === undefined
          ? ((resumed ? prior.expectedRoute : null) ?? stage.expectedRoute ?? stage.route ?? null)
          : forced.route
        const autoRetries = forced?.autoRetries ?? runs[stage.id]?.autoRetries ?? 0
        void this.startStage(agent, run, stage, attempt, route, autoRetries, lease)
          .catch(error => {
            this.deps.logger.warn('forge-mode: stage start failed %o', error)
            this.finishAttempt(agent, run, stage, {
              attempt,
              route,
              expectedRoute: route,
              actualRoute: null,
              autoRetries,
              status: 'failed',
              stopReason: run.signal.aborted ? 'aborted' : 'error',
              reasonCode: run.signal.aborted ? 'user_stopped' : 'error',
              diagnostic: errorText(error),
            })
          })
          .finally(() => {
            if (lease.activation === null) this.releaseWrite(lease)
            run.starting -= 1
            run.pending.delete(stage.id)
            run.wake?.resolve()
          })
      }
      if (run.activations.size === 0 && run.starting === 0 && !started && run.requeued.size === 0 && run.retryTimers.size === 0 && run.writeWaits.size === 0 && run.routeWaits.size === 0) {
        this.writeLeases.waiters.delete(run)
        run.wake = null
        return
      }
      const wait = waitForAbort(run.signal)
      try {
        await Promise.race([run.wake.promise, wait.aborted])
      } finally {
        wait.cleanup()
      }
      run.wake = null
    }
  }

  async startStage(agent, run, stage, attempt, route, autoRetries = 0, lease = null) {
    const session = agent.session
    const state = this.state(session)
    const plan = state.plan
    const confirmed = plan?.confirmed
    if (confirmed === null || confirmed === undefined || plan.planId !== run.planId) return
    const spec = confirmed.stages.find(candidate => candidate.id === stage.id) ?? stage
    // A force release only applies to the attempt that held the lease.
    run.forceReleased?.delete(stage.id)
    const checked = this.deps.checkRoute === undefined
      ? { ok: true, expectedRoute: route, actualRoute: null }
      : await this.deps.checkRoute(agent, spec, route)
    if (run.signal.aborted) return
    const expectedRoute = checked.expectedRoute ?? route ?? spec.expectedRoute ?? null
    const actualRoute = checked.actualRoute ?? null
    const details = { attempt, route: expectedRoute, expectedRoute, actualRoute, autoRetries }
    if (checked.ok !== true) {
      // The check itself could not run: retry it a few times before asking
      // the user. This spends neither an attempt nor the auto-retry budget.
      if (checked.kind === 'unavailable' && this.retryRouteCheck(run, stage, { attempt, route, autoRetries }, checked.reason)) return
      run.routeChecks.delete(stage.id)
      this.modelMismatch(agent.session, run, stage, { ...details, check: checked.kind === 'unavailable' ? 'unavailable' : 'mismatch', diagnostic: checked.reason })
      return
    }
    run.routeChecks.delete(stage.id)
    // Read the runs after the async route check: an upstream result is final.
    const runs = this.runsOf(session)
    // A user retry's context lives in memory for the process, and the same
    // feedback is durable on the run (`retryFeedback`) so a restart or a
    // model-confirmation continuation still injects it (P0-5).
    const durableFeedback = typeof runs[stage.id]?.retryFeedback === 'string' && runs[stage.id].retryFeedback !== ''
      ? { feedback: runs[stage.id].retryFeedback }
      : null
    const prompt = [{
      type: 'text',
      text: childPrompt({
        goal: plan.goal,
        acceptance: confirmed.acceptance ?? [],
        stage: spec,
        upstream: upstreamResults(confirmed, runs, spec.dependencies),
        planResults: isRetestStage(spec) ? retestResults(confirmed, runs, this.state(session).summary, spec.id) : null,
        retry: run.retryContext.get(stage.id) ?? durableFeedback,
      }),
    }]
    const agentOptions = routeToAgentOptions(expectedRoute)
    const config = this.config()
    const request = {
      provider: config.provider === 'fork' ? 'fork' : 'spawn',
      label: stageLabel(stage.id, attempt),
      parent: agent,
      prompt,
      outputSchema: STAGE_REPORT_SCHEMA,
      maxDepth: 1,
      signal: run.signal,
      delivery: 'caller',
      ...(agentOptions === undefined ? {} : { agentOptions }),
    }
    let activation
    const meta = { planId: run.planId, stageId: stage.id, attempt, expectedRoute, autoRetries }
    try {
      activation = await this.deps.startActivation(request, meta)
    } catch (error) {
      // No subagent capacity right now: the stage is not at fault. Put it
      // back in the ready queue and try again after a short delay instead of
      // recording a failure (P1-3).
      if (isCapacityError(error)) {
        this.requeue(agent, run, stage, attempt, expectedRoute, autoRetries)
        return
      }
      run.capacityWaits.delete(stage.id)
      if (error?.code === 'MODEL_MISMATCH') {
        this.modelMismatch(session, run, stage, { ...details, expectedRoute: error.expectedRoute ?? expectedRoute, actualRoute: error.actualRoute ?? null, diagnostic: errorText(error) })
        return
      }
      if (request.provider === 'fork' && isForkFallbackError(error)) {
        try {
          activation = await this.deps.startActivation({ ...request, provider: 'spawn' }, meta)
        } catch (fallbackError) {
          if (isCapacityError(fallbackError)) this.requeue(agent, run, stage, attempt, expectedRoute, autoRetries)
          else if (fallbackError?.code === 'MODEL_MISMATCH') this.modelMismatch(session, run, stage, { ...details, actualRoute: fallbackError.actualRoute ?? null, diagnostic: errorText(fallbackError) })
          else this.finishStartFailure(agent, run, stage, spec, details, fallbackError)
          return
        }
      } else {
        this.finishStartFailure(agent, run, stage, spec, details, error)
        return
      }
    }
    run.capacityWaits.delete(stage.id)
    if (lease !== null) lease.activation = activation
    run.activations.add(activation)
    if (run.signal.aborted) {
      await this.disposeActivation(run, activation)
    }
    try {
      this.deps.append(session, RECORD.stageStarted, {
        planId: run.planId,
        stageId: stage.id,
        ...details,
        ...(activation.childId === undefined ? {} : { childSessionId: String(activation.childId) }),
        at: this.now(),
      })
    } catch (error) {
      this.deps.logger.warn('forge-mode: failed to append stage-started %o', error)
    }
    run.wake?.resolve()
    void this.awaitStage(agent, run, stage, attempt, expectedRoute, activation, details, request)
      .catch(error => {
        // A throw while handling the result (e.g. a failed append) must not
        // leave the stage running forever or the drain loop asleep.
        this.deps.logger.warn('forge-mode: stage result handling failed %o', error)
        for (const held of run.leases) if (held.activation === activation) this.releaseWrite(held)
        run.activations.delete(activation)
        this.settle(session, run, stage, { ...details, status: 'failed', stopReason: 'error', reasonCode: 'error', diagnostic: errorText(error) })
        this.releaseRequeued(run)
      })
      .finally(() => run.wake?.resolve())
  }

  finishStartFailure(agent, run, stage, spec, details, error) {
    const observedChild = error?.code === 'FORGE_START_OUTCOME_UNKNOWN'
    const diagnostic = errorText(error)
    const retryReason = observedChild ? null : startRetryReason(error, spec)
    const unknown = observedChild || (retryReason === null
      && childTransientFailure({ stopReason: 'error', diagnostic: [error?.code, error?.name, diagnostic].join(' ') }) !== null)
    this.finishAttempt(agent, run, stage, {
      ...details,
      status: unknown ? 'interrupted' : 'failed',
      stopReason: unknown ? 'interrupted' : 'error',
      ...(unknown ? { reasonCode: 'result_unknown' } : {}),
      ...(observedChild ? { childSessionId: error.childSessionId } : {}),
      diagnostic,
    }, { retryReason })
  }

  async awaitStage(agent, run, stage, attempt, route, activation, details = { attempt, route }, request = undefined) {
    const session = agent.session
    let result
    let resultUnknown = false
    try {
      result = await activation.result
      if (!isObject(result) || typeof result.stopReason !== 'string' || result.stopReason === '') {
        resultUnknown = true
        result = { ...result, stopReason: 'interrupted' }
      }
    } catch (error) {
      resultUnknown = error?.code !== 'MODEL_MISMATCH'
      result = { stopReason: 'interrupted', diagnostic: errorText(error), ...(resultUnknown ? {} : { forgeModelMismatch: { expectedRoute: error.expectedRoute ?? route, actualRoute: error.actualRoute ?? null, reason: errorText(error) } }) }
    }
    await this.disposeActivation(run, activation)
    // Disposal was attempted and the activation's result promise settled.
    // The reason below still tells the user when the stage outcome is unknown.
    for (const lease of run.leases) if (lease.activation === activation) this.releaseWrite(lease)
    run.activations.delete(activation)
    const childSessionId = activation.childId === undefined ? {} : { childSessionId: String(activation.childId) }
    details = { ...details, actualRoute: result.actualRoute ?? details.actualRoute ?? null }
    if (run.signal.aborted) {
      this.settle(session, run, stage, {
        ...details,
        status: 'interrupted',
        stopReason: 'aborted',
        reasonCode: 'user_stopped',
        diagnostic: '用户停止或会话已关闭',
        ...(activation.childId === undefined ? {} : { childSessionId: String(activation.childId) }),
      })
      run.wake?.resolve()
      return
    }
    if (result.forgeModelMismatch !== undefined) {
      const mismatch = result.forgeModelMismatch
      this.modelMismatch(session, run, stage, { ...details, ...childSessionId, expectedRoute: mismatch.expectedRoute ?? route, actualRoute: mismatch.actualRoute ?? null, diagnostic: mismatch.reason })
      this.releaseRequeued(run)
      run.wake?.resolve()
      return
    }
    const report = normalizeReport(result.structured)
    const status = result.stopReason === 'completed'
      ? 'completed'
      : ['aborted', 'interrupted'].includes(result.stopReason) ? 'interrupted' : 'failed'
    const text = outputText(result.output)
    // DSH can return "error" both for an execution failure and for a
    // missing structured capture. Assistant text never certifies the result.
    const unverifiedOutput = result.stopReason === 'error' && report === null && text !== ''
      && (typeof result.diagnostic !== 'string' || result.diagnostic.trim() === '')
    const transient = childTransientFailure(result)
    const retryReason = stage.readOnly === true && result.forgeWorkStarted === false && Array.isArray(result.output) && result.output.length === 0 && report === null
      ? transient : null
    const reasonCode = status === 'completed' ? undefined : report !== null ? 'report_received_after_error'
      : unverifiedOutput ? 'child_error_without_report'
        : resultUnknown || status === 'interrupted' || (transient !== null && retryReason === null) ? 'result_unknown' : undefined
    if (status === 'completed' && report === null && request !== undefined && !run.stopped) {
      // Synchronous with the activation removal above: the drain loop keeps
      // waiting because followUpReport counts itself as starting work. Its
      // promise is returned so a throw while settling reaches the caller's
      // catch (the stage settles failed) instead of becoming unhandled.
      return this.followUpReport(agent, run, stage, { ...details, ...childSessionId }, request, text)
    }
    this.finishAttempt(agent, run, stage, {
      ...details,
      ...childSessionId,
      status,
      stopReason: result.stopReason,
      reasonCode,
      delivered: report?.delivered ?? [],
      checks: report?.checks ?? [],
      leftovers: [
        ...(report?.leftovers ?? []),
        ...(status === 'completed' && report === null ? [MISSING_REPORT] : []),
      ],
      ...(report?.files === undefined ? {} : { files: report.files }),
      ...(report?.contracts === undefined ? {} : { contracts: report.contracts }),
      ...(status === 'completed' && report === null ? { reportMissing: true } : {}),
      ...(result.diagnostic === undefined ? {} : { diagnostic: result.diagnostic }),
    }, { retryReason })
    // A finished child freed a slot: requeued stages may start right away.
    this.releaseRequeued(run)
    run.wake?.resolve()
  }

  /**
   * The child completed without a structured report: ask a fresh subagent,
   * once, for the report only (P0-5). It runs without a write lease because
   * it is told not to modify files. Without a report the attempt settles as
   * completed with `reportMissing`, which derives needs_attention.
   */
  async followUpReport(agent, run, stage, details, request, text) {
    run.starting += 1
    let counted = true
    let record = { ...details, status: 'completed', stopReason: 'completed', reasonCode: 'report_missing', delivered: [], checks: [], leftovers: [MISSING_REPORT], reportMissing: true }
    try {
      if (run.signal.aborted) return
      const spec = this.confirmedOf(agent.session)?.stages.find(candidate => candidate.id === stage.id) ?? stage
      const followUp = {
        ...request,
        label: stageLabel(stage.id, details.attempt, '-report'),
        prompt: [{ type: 'text', text: reportFollowUpPrompt({ stage: spec, output: truncate(text, UPSTREAM_DELIVERED_MAX), childSessionId: details.childSessionId }) }],
      }
      let activation
      try {
        activation = await this.deps.startActivation(followUp, {
          planId: run.planId, stageId: stage.id, attempt: details.attempt, expectedRoute: details.expectedRoute, autoRetries: details.autoRetries ?? 0, reportFollowUp: true,
        })
      } catch (error) {
        this.deps.logger.warn('forge-mode: report follow-up did not start %o', error)
        return
      }
      // The user may stop while the follow-up activation is still starting:
      // its result would otherwise run to completion after the stop. Dispose
      // it here; the finally block settles the attempt as interrupted.
      if (run.signal.aborted || run.stopped) {
        await this.disposeActivation(run, activation)
        return
      }
      run.activations.add(activation)
      run.starting -= 1
      counted = false
      let result
      try {
        result = await activation.result
      } catch (error) {
        result = { stopReason: 'error', diagnostic: errorText(error) }
      }
      await this.disposeActivation(run, activation)
      run.activations.delete(activation)
      const report = result?.stopReason === 'completed' && result.forgeModelMismatch === undefined ? normalizeReport(result.structured) : null
      if (report !== null) {
        record = {
          ...details, status: 'completed', stopReason: 'completed',
          delivered: report.delivered,
          checks: report.checks,
          leftovers: report.leftovers,
          ...(report.files === undefined ? {} : { files: report.files }),
          ...(report.contracts === undefined ? {} : { contracts: report.contracts }),
        }
      }
    } finally {
      if (counted) run.starting -= 1
      try {
        this.finishAttempt(agent, run, stage, record)
      } catch (error) {
        this.deps.logger.warn('forge-mode: failed to settle report follow-up %o', error)
        this.settle(agent.session, run, stage, { ...record, diagnostic: errorText(error) })
      }
      this.releaseRequeued(run)
      run.wake?.resolve()
    }
  }

  modelMismatch(session, run, stage, details) {
    this.deps.append(session, RECORD.stageModelCheck, {
      planId: run.planId, stageId: stage.id, ...details,
      reasonCode: details.check === 'unavailable' ? 'route_unavailable' : 'model_mismatch',
      at: this.now(),
    })
  }

  /**
   * Only the caller knows whether a transient failure happened on a path
   * where starting the whole stage again is safe.
   */
  finishAttempt(agent, run, stage, details, { retryReason = null } = {}) {
    if (run.signal.aborted || run.stopped) details = { ...details, status: 'interrupted', stopReason: 'aborted', reasonCode: 'user_stopped' }
    if (details.reasonCode === undefined) {
      if (details.status === 'interrupted') details = { ...details, reasonCode: details.stopReason === 'aborted' ? 'user_stopped' : 'interrupted' }
      else if (details.status === 'failed') details = { ...details, reasonCode: 'error' }
      else if (details.status === 'completed' && details.reportMissing === true) details = { ...details, reasonCode: 'report_missing' }
    }
    // The user force-released this attempt's write lease: settle it, never
    // auto-retry it (the retry would take the lease again).
    const released = run.forceReleased?.get(stage.id)
    if (released !== undefined) {
      run.forceReleased.delete(stage.id)
      if (details.status !== 'completed') details = { ...details, status: 'interrupted', stopReason: 'aborted', diagnostic: released.diagnostic, reasonCode: released.reasonCode }
      this.settle(agent.session, run, stage, details)
      return false
    }
    const config = this.config()
    const used = details.autoRetries ?? 0
    const totalRetryLimit = Math.max(0, config.maxRetries ?? 2)
    const max = Math.min(2, totalRetryLimit)
    if (!run.signal.aborted && !run.stopped && config.autoRetry !== false && retryReason !== null && details.status === 'failed' && used < max && details.attempt <= totalRetryLimit) {
      // Archive the real attempt before recording a future retry. Do not use
      // settle(): a transient failed projection must not wake the lead while
      // this same synchronous operation is about to schedule more work.
      this.deps.append(agent.session, RECORD.stageSettled, stageSettledData({
        planId: run.planId, stageId: stage.id, ...details, at: this.now(),
      }))
      const delays = this.deps.autoRetryDelays ?? [2000, 10000]
      const delay = Math.max(0, delays[used] ?? [2000, 10000][used])
      const at = this.now()
      const { route, expectedRoute, actualRoute, reasonCode } = details
      const next = { route, expectedRoute, actualRoute, reasonCode, attempt: details.attempt + 1, autoRetries: used + 1, retryAt: at + delay, retryReason }
      try {
        this.deps.append(agent.session, RECORD.stageRetryScheduled, { planId: run.planId, stageId: stage.id, ...next, at })
      } catch (error) {
        this.deps.logger.warn('forge-mode: failed to schedule retry %o', error)
        this.settle(agent.session, run, stage, details, { append: false })
        return false
      }
      this.armRetry(run, stage.id, next)
      return true
    }
    this.settle(agent.session, run, stage, details)
    return false
  }

  armRetry(run, stageId, record) {
    if (run.signal.aborted) return false
    if (run.retryTimers.has(stageId)) return true
    const saved = record.retryHistory?.at(-1)
    const savedReason = saved?.trigger === 'automatic' && saved.toAttempt === record.attempt ? saved.reason : undefined
    if (record.retryReason === undefined && savedReason !== 'network' && savedReason !== 'timeout') {
      // Old records do not say if the original child could have made changes.
      this.settle(run.agent.session, run, { id: stageId }, {
        ...record, attempt: Math.max(1, record.attempt - 1), autoRetries: Math.max(0, record.autoRetries - 1),
        status: 'interrupted', stopReason: 'interrupted', reasonCode: 'result_unknown', at: this.now(),
      })
      return false
    }
    const timer = setTimeout(() => {
      run.timers.delete(timer)
      run.retryTimers.delete(stageId)
      if (run.signal.aborted || run.stopped) return
      const current = this.runsOf(run.agent.session)[stageId]
      if (current?.status !== 'retry_wait' || current.attempt !== record.attempt) return
      run.forcedRoutes.set(stageId, {
        route: record.expectedRoute ?? record.route ?? null,
        attempt: record.attempt,
        autoRetries: record.autoRetries,
      })
      run.wake?.resolve()
    }, Math.max(0, record.retryAt - this.now()))
    timer.unref?.()
    run.retryTimers.set(stageId, timer)
    run.timers.add(timer)
    return true
  }

  /** Restore a durable retry wait and complete reconciliation of an orphan. */
  scheduleRecovery(agent, planId, stageId) {
    const state = this.state(agent.session)
    if (state.plan?.planId !== planId || state.active !== true || state.plan.closed === true || state.plan.stopped === true) return false
    const record = state.runs?.[stageId]
    const stage = state.plan.confirmed?.stages.find(item => item.id === stageId && item.selected)
    if (stage === undefined || (record?.status !== 'retry_wait' && !(record?.status === 'interrupted' && record.stopReason === 'interrupted'))) return false
    const existing = this.runs.get(agent.session)
    const run = this.ensureRun(agent, planId)
    if (record.status === 'retry_wait' && this.armRetry(run, stageId, record)) {
      this.launch(agent, planId)
      return true
    }
    // A restart does not reveal how far an already-started child got. The
    // interrupted record remains available for the user's explicit retry.
    if (record.status === 'interrupted') this.settle(agent.session, run, stage, record, { append: false })
    if (run !== existing && run.started !== true && this.runs.get(agent.session) === run) {
      // Nothing was armed: an unstarted run would make the session look busy
      // (`hasRun`) and keep the restart fallback from resuming ready stages.
      this.runs.delete(agent.session)
    }
    return false
  }

  /**
   * Retry a route check that could not run, with backoff. Returns false once
   * the retries are used up, so the caller pauses the stage for the user.
   */
  retryRouteCheck(run, stage, { attempt, route, autoRetries }, reason) {
    if (run.signal.aborted) return true
    const delays = this.deps.routeCheckRetryDelays ?? ROUTE_CHECK_RETRY_DELAYS
    const tries = run.routeChecks.get(stage.id) ?? 0
    if (tries >= delays.length) return false
    run.routeChecks.set(stage.id, tries + 1)
    run.forcedRoutes.set(stage.id, { route, attempt, autoRetries })
    if (tries === 0) {
      this.notifyQueue(run, { planId: run.planId, stageId: stage.id, reason: 'route_unavailable', blockedBy: [], queuedSince: this.now(), ...(reason ? { diagnostic: String(reason) } : {}) })
    }
    const timer = setTimeout(() => {
      run.timers.delete(timer)
      run.routeWaits.delete(stage.id)
      run.wake?.resolve()
    }, Math.max(0, delays[tries]))
    timer.unref?.()
    run.timers.add(timer)
    run.routeWaits.set(stage.id, timer)
    return true
  }

  /** Put a stage back into the ready queue after a capacity rejection. */
  requeue(agent, run, stage, attempt, route, autoRetries = 0) {
    if (run.signal.aborted) return
    run.requeued.add(stage.id)
    run.forcedRoutes.set(stage.id, { route, attempt, autoRetries })
    // Record the wait once per stage; later rejections only back off.
    const wait = run.capacityWaits.get(stage.id) ?? { since: this.now(), tries: 0 }
    if (wait.tries === 0) {
      this.notifyQueue(run, { planId: run.planId, stageId: stage.id, reason: 'capacity', blockedBy: [], queuedSince: wait.since })
    }
    const base = Number.isFinite(this.deps.retryDelayMs) ? this.deps.retryDelayMs : CAPACITY_RETRY_MS
    const delay = capacityDelay(base, wait.tries)
    run.capacityWaits.set(stage.id, { since: wait.since, tries: wait.tries + 1 })
    const timer = setTimeout(() => {
      run.timers.delete(timer)
      run.capacityTimers.delete(timer)
      run.requeued.delete(stage.id)
      run.wake?.resolve()
    }, delay)
    timer.unref?.()
    run.timers.add(timer)
    run.capacityTimers.add(timer)
  }

  /**
   * Capacity was just released (a stage settled): retry every requeued stage
   * immediately instead of waiting for their timers.
   */
  releaseRequeued(run) {
    if (run.requeued.size === 0) return
    for (const timer of run.capacityTimers) {
      clearTimeout(timer)
      run.timers.delete(timer)
    }
    run.capacityTimers.clear()
    run.requeued.clear()
    run.wake?.resolve()
  }

  /** Drop every pending timer of one run (capacity retries, stop grace). */
  clearTimers(run, disposed = false) {
    for (const timer of run.timers) clearTimeout(timer)
    run.timers.clear()
    run.requeued.clear()
    run.capacityTimers.clear()
    run.retryTimers.clear()
    run.routeWaits.clear()
    this.writeLeases.waiters.delete(run)
    for (const stageId of [...run.writeWaits.keys()]) this.queueWrite(run, { id: stageId }, [])
    this.clearQueueNotices(run)
    if (disposed) run.disposed = true
  }

  /**
   * @param {{append?: boolean}} [options] append: false only re-runs the
   * all-settled check for a record that is already durable.
   */
  settle(session, run, stage, record, { append = true } = {}) {
    // This start is over: the stage no longer counts as busy for the
    // all-settled checks below (the drain's finally drops it again).
    run?.pending?.delete(stage.id)
    if (append) {
      try {
        const data = stageSettledData({
          planId: run.planId,
          stageId: stage.id,
          at: this.now(),
          ...record,
        })
        this.deps.append(session, RECORD.stageSettled, data)
      } catch (error) {
        this.deps.logger.warn('forge-mode: failed to append stage-settled %o', error)
      }
    }
    run?.retryContext?.delete(stage.id)
    const gate = this.config().gateOnFailedChecks === true
    // Belt and braces: try the all-settled notice right after every settle.
    // The notifier itself checks "all selected terminal", so a settle that
    // leaves work running is a no-op; this covers the drain/finish window
    // where the last settle may land after finish already decided to stop.
    if (run?.agent !== undefined && run.nudged !== true) {
      try {
        const state = this.state(session)
        const confirmed = state.plan?.confirmed
        if (confirmed !== null && confirmed !== undefined && state.plan?.planId === run.planId
          && allSelectedTerminal(confirmed, state.runs ?? {}, { gate })
          && !this.anyBusy(session, selectedStages(confirmed).map(item => item.id))) {
          run.nudged = true
          this.deps.nudge?.(run.agent, run.planId)
        }
      } catch (error) {
        this.deps.logger.warn('forge-mode: all-settled nudge failed %o', error)
      }
    }
  }

  /** Allow the next execution round of a plan to announce its own end. */
  resetRound(session, planId) {
    const run = this.runs.get(session)
    if (run !== undefined && run.planId === planId) run.nudged = false
  }

  finish(agent, planId, run) {
    if (run?.nudged === true) return
    const session = agent.session
    const state = this.state(session)
    if (state.plan?.planId !== planId) return
    if (state.plan.confirmed === null || state.plan.confirmed === undefined) return
    // A Host-written summary only waits for optional Lead enrichment, so it
    // does not end the round's notice.
    if (state.summary !== null && state.summary.source !== 'host' && state.decided?.decision !== 'retest') return
    if (!allSelectedTerminal(state.plan.confirmed, state.runs ?? {}, { gate: this.config().gateOnFailedChecks === true })) return
    // A retry queued on a newer run is still starting: not all settled.
    if (this.anyBusy(session, selectedStages(state.plan.confirmed).map(item => item.id))) return
    if (run !== undefined) run.nudged = true
    this.deps.nudge(agent, planId)
  }

  /**
   * Retry one stage (optionally with a different route). A user retry passes
   * `{previous, feedback}`; the next attempt's prompt then carries them.
   */
  retry(agent, planId, stageId, route, attempt, context = undefined) {
    let run = this.ensureRun(agent, planId)
    // A drain with nothing in flight may already be returning; start a fresh
    // run so the retry cannot be lost in that window.
    if (run.started === true && run.activations.size === 0 && run.starting === 0 && run.retryTimers.size === 0 && run.requeued.size === 0 && run.routeWaits.size === 0) {
      run.done = true
      run.controller.abort()
      run = this.ensureRun(agent, planId)
    }
    if (run.pending.has(stageId) || run.forcedRoutes.has(stageId)) return run
    const prior = this.runsOf(agent.session)[stageId]
    const stage = this.confirmedOf(agent.session)?.stages.find(item => item.id === stageId)
    run.forcedRoutes.set(stageId, { route: route ?? stage?.expectedRoute ?? null, attempt: Math.max(1, attempt), autoRetries: prior?.autoRetries ?? 0 })
    // `context === undefined` is a model-confirmation continuation of the same
    // attempt (accept-model / retry-model): keep the user's feedback instead of
    // clearing it. An explicit context replaces or clears the entry.
    if (context !== undefined) {
      const retry = retryContext(context.previous ?? prior, context.feedback)
      if (retry === null) run.retryContext.delete(stageId)
      else run.retryContext.set(stageId, retry)
    }
    if (run.started !== true) this.launch(agent, planId)
    else run.wake?.resolve()
    return run
  }

  /**
   * Start an in-plan rework of several stages at once (P1-7 batch 2). The
   * projection has already reset the runs to pending; this queues the next
   * attempt of each stage with the user's feedback as its retry context, so
   * one drain starts them together without a new planId.
   * @param {{stageId: string, route?: object|null, attempt?: number, previous?: object, feedback?: string}[]} entries
   */
  rework(agent, planId, entries) {
    let run = this.ensureRun(agent, planId)
    // A drain with nothing in flight may already be returning; start a fresh
    // run so the rework cannot be lost in that window.
    if (run.started === true && run.activations.size === 0 && run.starting === 0 && run.retryTimers.size === 0 && run.requeued.size === 0 && run.routeWaits.size === 0) {
      run.done = true
      run.controller.abort()
      run = this.ensureRun(agent, planId)
    }
    const resetIds = new Set(list(entries).map(item => item.stageId))
    for (const entry of list(entries)) {
      if (run.pending.has(entry.stageId) || run.forcedRoutes.has(entry.stageId)) continue
      const prior = entry.previous ?? this.runsOf(agent.session)[entry.stageId]
      const stage = this.confirmedOf(agent.session)?.stages.find(item => item.id === entry.stageId)
      const route = entry.route ?? prior?.expectedRoute ?? prior?.route ?? stage?.expectedRoute ?? stage?.route ?? null
      const retry = retryContext(prior, entry.feedback ?? '')
      if (retry === null) run.retryContext.delete(entry.stageId)
      else run.retryContext.set(entry.stageId, retry)
      // A stage whose dependency is also being reworked must wait for it:
      // force-starting it would bypass `isReady`. The projection already made
      // it pending with the next attempt, so the normal drain starts it.
      const waitingForReset = (stage?.dependencies ?? []).some(dependency => resetIds.has(dependency))
      if (waitingForReset) continue
      run.forcedRoutes.set(entry.stageId, {
        route,
        attempt: Math.max(1, entry.attempt ?? ((prior?.attempt ?? 0) + 1)),
        autoRetries: prior?.autoRetries ?? 0,
      })
    }
    if (run.started !== true) this.launch(agent, planId)
    else run.wake?.resolve()
    return run
  }

  /** Continue draining after a stage was skipped. */
  resume(agent, planId) {
    const run = this.ensureRun(agent, planId)
    for (const [stageId, record] of Object.entries(this.runsOf(agent.session))) {
      if (record.status === 'retry_wait') this.armRetry(run, stageId, record)
    }
    if (run.started !== true) this.launch(agent, planId)
    else run.wake?.resolve()
    return run
  }

  cancelWaits(session, planId, run) {
    const state = this.state(session)
    if (state.plan?.planId !== planId) return false
    let cancelled = false
    for (const stage of selectedStages(state.plan.confirmed)) {
      const prior = state.runs?.[stage.id]
      if (!['retry_wait', 'waiting_model'].includes(prior?.status)) continue
      this.settle(session, run, stage, { ...prior, status: 'interrupted', stopReason: 'aborted', reasonCode: 'user_stopped', diagnostic: '用户停止' })
      cancelled = true
    }
    return cancelled
  }

  /** Abort every activation and durably cancel waiting work in the plan. */
  stop(agent, planId) {
    const session = agent.session
    let run = this.runs.get(session)
    if (run === undefined || run.planId !== planId) {
      const state = this.state(session)
      if (state.plan?.planId !== planId) return false
      run = { planId, agent, nudged: false }
      return this.cancelWaits(session, planId, run)
    }
    run.stopped = true
    run.controller.abort()
    this.clearTimers(run)
    for (const activation of run.activations) {
      void this.disposeActivation(run, activation)
    }
    this.cancelWaits(session, planId, run)
    // Settle anything still marked running after a short grace period, in case
    // an activation result never resolves after cancellation. The timer is
    // owned by the run (`run.timers`) so unload/abort clears it, and the
    // callback never reads a released projection without a guard.
    const timer = setTimeout(() => {
      run.timers.delete(timer)
      if (run.disposed === true) return
      try {
        const state = this.state(session)
        const confirmed = state.plan?.confirmed
        if (confirmed === null || confirmed === undefined) return
        if (state.plan?.planId !== planId) return
        for (const stage of selectedStages(confirmed)) {
          if (state.runs?.[stage.id]?.status !== 'running') continue
          this.settle(session, run, stage, {
            ...state.runs[stage.id],
            status: 'interrupted',
            stopReason: 'aborted',
            reasonCode: 'user_stopped',
            diagnostic: '用户停止',
          })
        }
        if (run.agent !== undefined && !run.nudged) {
          run.nudged = true
          this.deps.nudge(run.agent, planId)
        }
      } catch (error) {
        this.deps.logger.warn('forge-mode: stop grace period failed %o', error)
      }
    }, 2000)
    timer.unref?.()
    run.timers.add(timer)
    return true
  }

  /** User closure cancels waits durably; host shutdown may preserve them. */
  abortSession(session, { preserveWaits = false } = {}) {
    const run = this.runs.get(session)
    if (!preserveWaits) {
      const planId = this.state(session).plan?.planId
      if (planId !== undefined) this.cancelWaits(session, planId, run ?? { planId })
    }
    if (run === undefined) return
    run.controller.abort()
    this.clearTimers(run, true)
    for (const activation of run.activations) void this.disposeActivation(run, activation)
    this.runs.delete(session)
  }

  /** Abort every run on plugin unload. */
  abortAll() {
    for (const run of this.runs.values()) {
      run.controller.abort()
      this.clearTimers(run, true)
      for (const activation of run.activations) void this.disposeActivation(run, activation)
    }
    this.runs.clear()
  }
}
