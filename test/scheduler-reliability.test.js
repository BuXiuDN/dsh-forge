import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ForgeScheduler,
  capacityDelay,
  createWriteLeaseRegistry,
  isForkFallbackError,
} from '../lib/scheduler.js'
import { forgeProjectionDefinition, emptyState } from '../lib/projection.js'
import { RECORD } from '../lib/events.js'

// W3-A scheduler reliability: busy-aware all-settled checks, the awaitStage
// fallback, capacity and route-check queueing, explicit fork fallback codes,
// per-scheduler write leases and restart recovery without duplicate records.

const schedulers = new Set()
test.afterEach(async () => {
  for (const scheduler of schedulers) scheduler.abortAll()
  schedulers.clear()
  await new Promise(resolve => setImmediate(resolve))
})

const microtasks = async () => {
  for (let index = 0; index < 12; index += 1) await new Promise(resolve => setImmediate(resolve))
}

// Zero-delay timers need real timer turns, not only immediates.
const timerTurns = async (turns = 6) => {
  for (let index = 0; index < turns; index += 1) {
    await microtasks()
    await new Promise(resolve => setTimeout(resolve, 1))
  }
}

// Stage labels carry the attempt (forge:a#2); tests address stages by base label.
const baseLabel = label => label.replace(/#\d+$/, '')

const stage = (id, dependencies = []) => ({
  id, title: id, description: `do ${id}`, acceptance: [`${id} ok`], dependencies, selected: true, route: null, writeScope: `stage-${id}/**`,
})

function makeHarness(stages, config = {}, deps = {}) {
  let state = emptyState()
  let seq = 0
  const log = []
  const apply = (type, data) => {
    const event = { type, data, seq: ++seq, time: seq, ignorable: true }
    log.push(event)
    state = forgeProjectionDefinition.apply(state, event)
  }
  const session = { id: deps.sessionId ?? 's1', header: { cwd: process.cwd() } }
  const agent = { id: session.id, session }
  apply(RECORD.mode, { active: true })
  apply(RECORD.planProposed, { planId: 'plan-1', callId: 'call-1', goal: 'g', acceptance: ['a'], stages, proposedAt: 1 })
  apply(RECORD.planConfirmed, { planId: 'plan-1', acceptance: ['a'], stages, at: 2 })
  const started = []
  const pending = []
  let child = 0
  const startActivation = async spec => {
    const activation = {
      childId: `child-${++child}`,
      result: new Promise(resolve => pending.push({ spec, resolve })),
      dispose: async () => undefined,
    }
    started.push({ label: baseLabel(spec.label), rawLabel: spec.label, provider: spec.provider, options: spec.agentOptions, activation })
    return activation
  }
  let nudges = 0
  const warnings = []
  const { sessionId: _sessionId, ...rest } = deps
  const scheduler = new ForgeScheduler({
    config: () => ({ provider: 'spawn', maxParallel: 2, maxRetries: 2, autoRetry: false, ...config }),
    state: () => state,
    append: (_target, type, data) => apply(type, data),
    startActivation,
    nudge: () => { nudges += 1 },
    onQueue: (_agent, notice) => apply(RECORD.stageQueued, { ...notice, at: Date.now() }),
    isLive: () => true,
    logger: { warn: (...args) => warnings.push(args), error() {} },
    ...rest,
  })
  schedulers.add(scheduler)
  const resolve = (label, result) => {
    const entry = pending.find(candidate => candidate.spec.label === label || baseLabel(candidate.spec.label) === label)
    assert.ok(entry, `no pending activation ${label}`)
    pending.splice(pending.indexOf(entry), 1)
    entry.resolve(result)
  }
  const completed = label => resolve(label, { stopReason: 'completed', output: [], structured: { delivered: ['x'], checks: [], leftovers: [] } })
  return {
    agent, session, scheduler, started, pending, resolve, completed, apply, log, warnings,
    state: () => state,
    nudges: () => nudges,
    records: type => log.filter(event => event.type === type),
  }
}

/* ------------------------------------------------------------ P0-3 busy */

test('a retry still starting keeps the plan unsettled when a parallel stage finishes', async () => {
  const h = makeHarness([stage('a'), stage('b')])
  let allowCheck
  h.scheduler.deps.checkRoute = async (_agent, item) => item.id === 'a' && h.started.length > 0
    ? new Promise(resolve => { allowCheck = resolve })
    : { ok: true }
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  h.resolve('forge:a', { stopReason: 'error', output: [], diagnostic: 'boom' })
  await microtasks()
  assert.equal(h.state().runs.a.status, 'failed')
  // No stage-action record: only the scheduler knows that a is restarting.
  h.scheduler.retry(h.agent, 'plan-1', 'a', null, 2)
  await microtasks()
  assert.equal(h.scheduler.isBusy(h.session, 'a'), true)
  h.completed('forge:b')
  await microtasks()
  assert.equal(h.nudges(), 0, 'b settling while a restarts must not wake the Lead')
  allowCheck({ ok: true })
  await microtasks()
  h.completed('forge:a')
  await microtasks()
  assert.equal(h.state().runs.a.status, 'completed')
  assert.equal(h.nudges(), 1)
})

test('a start failure settles the last stage and still wakes the Lead once', async () => {
  const h = makeHarness([stage('a')], { autoRetry: true })
  h.scheduler.deps.startActivation = async () => { throw new Error('spawn exploded') }
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  assert.equal(h.state().runs.a.status, 'failed')
  assert.equal(h.records(RECORD.stageRetryScheduled).length, 0)
  assert.equal(h.nudges(), 1)
  assert.equal(h.scheduler.hasRun(h.session), false)
})

/* ------------------------------------------------- awaitStage fallback */

test('a rejected activation result is uncertain and releases the existing lease after disposal', async () => {
  const h = makeHarness([stage('a')], { autoRetry: true })
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  let disposed = 0
  h.started[0].activation.dispose = async () => { disposed += 1 }
  h.resolve('forge:a', Promise.reject(new Error('ECONNRESET')))
  await microtasks()
  assert.equal(disposed, 1)
  assert.equal(h.scheduler.heldLeases().length, 0)
  assert.equal(h.state().runs.a.status, 'interrupted')
  assert.equal(h.state().runs.a.reasonCode, 'result_unknown')
  assert.equal(h.state().runs.a.childSessionId, 'child-1')
  assert.equal(h.records(RECORD.stageRetryScheduled).length, 0)
  assert.equal(h.nudges(), 1)
})

test('a throw while recording a stage result settles it failed and lets the run finish (fault injection)', async () => {
  const h = makeHarness([stage('a'), stage('b')])
  const append = h.scheduler.deps.append
  h.scheduler.deps.append = (target, type, data) => {
    if (type === RECORD.stageModelCheck) throw new Error('disk full')
    return append(target, type, data)
  }
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  h.resolve('forge:a', { stopReason: 'refusal', output: [], forgeModelMismatch: { expectedRoute: null, actualRoute: null, reason: 'wrong model' } })
  await microtasks()
  assert.equal(h.state().runs.a.status, 'failed')
  assert.match(h.state().runs.a.diagnostic, /disk full/)
  assert.ok(h.warnings.some(args => /stage result handling failed/.test(args[0])))
  const run = h.scheduler.runs.get(h.session)
  assert.equal(run.activations.size, 1, 'only b is still active')
  assert.equal(h.scheduler.heldLeases().some(lease => lease.stageId === 'a'), false, 'a released its write lease')
  h.completed('forge:b')
  await microtasks()
  assert.equal(h.scheduler.hasRun(h.session), false, 'the drain loop woke up and finished')
  assert.equal(h.nudges(), 1)
})

/* ------------------------------------------------------- P1-4 capacity */

test('capacity polling backs off from 2 s to 30 s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(tries => capacityDelay(2000, tries)), [2000, 4000, 8000, 16000, 30000, 30000, 30000])
  assert.equal(capacityDelay(0, 3), 0)
})

test('a capacity wait is recorded once with queuedSince and backs off until a slot frees', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const h = makeHarness([stage('a')], {}, { retryDelayMs: 2000 })
  let rejections = 0
  const base = h.scheduler.deps.startActivation
  h.scheduler.deps.startActivation = async spec => {
    if (rejections < 3) {
      rejections += 1
      throw Object.assign(new Error('subagent limit reached'), { code: 'ACTIVATION_LIMIT_REACHED' })
    }
    return base(spec)
  }
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  assert.equal(rejections, 1)
  assert.equal(h.state().runs.a.status, 'pending')
  assert.equal(h.state().runs.a.queueReason, 'capacity')
  assert.equal(h.state().runs.a.queuedSince, 1_000_000)
  t.mock.timers.tick(1999)
  await microtasks()
  assert.equal(rejections, 1, 'the first poll waits 2 s')
  t.mock.timers.tick(1)
  await microtasks()
  assert.equal(rejections, 2)
  t.mock.timers.tick(3999)
  await microtasks()
  assert.equal(rejections, 2, 'the second poll waits 4 s')
  t.mock.timers.tick(1)
  await microtasks()
  assert.equal(rejections, 3)
  const queued = h.records(RECORD.stageQueued)
  assert.equal(queued.length, 1, 'later rejections do not write more records')
  assert.equal(queued[0].data.reason, 'capacity')
  t.mock.timers.tick(8000)
  await microtasks()
  assert.equal(h.started.length, 1)
  assert.equal(h.state().runs.a.status, 'running')
  assert.equal(h.state().runs.a.queueReason, null)
  assert.equal(h.state().runs.a.queuedSince, undefined)
  h.completed('forge:a')
  await microtasks()
  assert.equal(h.state().runs.a.status, 'completed')
})

test('stopping a capacity wait clears its queue reason', async () => {
  const h = makeHarness([stage('a')], {}, { retryDelayMs: 60_000 })
  h.scheduler.deps.startActivation = async () => { throw Object.assign(new Error('limit'), { code: 'ACTIVATION_LIMIT_REACHED' }) }
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  assert.equal(h.state().runs.a.queueReason, 'capacity')
  h.scheduler.stop(h.agent, 'plan-1')
  await microtasks()
  assert.equal(h.state().runs.a.queueReason, null)
  assert.deepEqual(h.records(RECORD.stageQueued).map(event => event.data.reason), ['capacity', null])
})

/* -------------------------------------------------- P1-3 route checks */

test('an unavailable route check retries without spending an attempt, then starts', async () => {
  const h = makeHarness([stage('a')], { autoRetry: true }, { routeCheckRetryDelays: [0, 0, 0] })
  const route = { provider: 'p', model: 'm' }
  let checks = 0
  h.scheduler.deps.checkRoute = async () => {
    checks += 1
    return checks <= 2
      ? { ok: false, kind: 'unavailable', expectedRoute: route, actualRoute: null, reason: 'llm timeout' }
      : { ok: true, expectedRoute: route, actualRoute: route }
  }
  h.scheduler.launch(h.agent, 'plan-1')
  await timerTurns()
  assert.equal(checks, 3)
  assert.equal(h.started.length, 1)
  assert.equal(h.state().runs.a.status, 'running')
  assert.equal(h.state().runs.a.attempt, 1)
  assert.equal(h.state().runs.a.autoRetries, 0)
  const queued = h.records(RECORD.stageQueued)
  assert.equal(queued.length, 1)
  assert.equal(queued[0].data.reason, 'route_unavailable')
  assert.equal(queued[0].data.diagnostic, 'llm timeout')
  assert.equal(h.records(RECORD.stageModelCheck).length, 0)
  h.completed('forge:a')
  await microtasks()
})

test('a route check that stays unavailable pauses the stage as unavailable, not as a mismatch', async () => {
  const h = makeHarness([stage('a')], {}, { routeCheckRetryDelays: [0, 0] })
  let checks = 0
  h.scheduler.deps.checkRoute = async () => {
    checks += 1
    return { ok: false, kind: 'unavailable', expectedRoute: { provider: 'p', model: 'm' }, actualRoute: null, reason: 'offline' }
  }
  h.scheduler.launch(h.agent, 'plan-1')
  await timerTurns()
  assert.equal(checks, 3, 'one check plus two retries')
  const run = h.state().runs.a
  assert.equal(run.status, 'waiting_model')
  assert.equal(run.modelCheck, 'unavailable')
  assert.equal(run.queueReason, null)
  assert.equal(run.attempt, 1)
  assert.equal(h.started.length, 0)
  assert.equal(h.scheduler.hasRun(h.session), false)
})

test('a real mismatch pauses at once and is marked as a mismatch', async () => {
  const h = makeHarness([stage('a')], {}, { routeCheckRetryDelays: [0, 0] })
  let checks = 0
  h.scheduler.deps.checkRoute = async () => {
    checks += 1
    return { ok: false, kind: 'mismatch', expectedRoute: { provider: 'p', model: 'm' }, actualRoute: { provider: 'p', model: 'x' }, reason: 'differs' }
  }
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  assert.equal(checks, 1)
  assert.equal(h.state().runs.a.modelCheck, 'mismatch')
})

test('fork falls back to spawn only on explicit unsupported error codes', async () => {
  assert.equal(isForkFallbackError(Object.assign(new Error('x'), { code: 'UNSUPPORTED_CAPABILITY' })), true)
  assert.equal(isForkFallbackError(new Error('wrap', { cause: Object.assign(new Error('x'), { code: 'PROVIDER_NOT_FOUND' }) })), true)
  assert.equal(isForkFallbackError(new Error('provider fork exploded: UNSUPPORTED thing')), false)
  assert.equal(isForkFallbackError(null), false)

  const coded = makeHarness([stage('a')], { provider: 'fork' })
  const base = coded.scheduler.deps.startActivation
  coded.scheduler.deps.startActivation = async spec => {
    if (spec.provider === 'fork') throw Object.assign(new Error('no fork here'), { code: 'UNSUPPORTED_CAPABILITY' })
    return base(spec)
  }
  coded.scheduler.launch(coded.agent, 'plan-1')
  await microtasks()
  assert.deepEqual(coded.started.map(item => item.provider), ['spawn'])
  coded.completed('forge:a')
  await microtasks()

  const plain = makeHarness([stage('a')], { provider: 'fork' })
  const providers = []
  plain.scheduler.deps.startActivation = async spec => {
    providers.push(spec.provider)
    throw new Error('provider fork exploded')
  }
  plain.scheduler.launch(plain.agent, 'plan-1')
  await microtasks()
  assert.deepEqual(providers, ['fork'], 'a message that merely mentions fork/provider does not fall back')
  assert.equal(plain.state().runs.a.status, 'failed')
})

/* ------------------------------------------------------ P1-11 leases */

test('write leases belong to one scheduler; separate schedulers do not block each other', async () => {
  const a = makeHarness([{ ...stage('a'), writeScope: 'shared/**' }])
  const b = makeHarness([{ ...stage('b'), writeScope: 'shared/**' }])
  a.scheduler.launch(a.agent, 'plan-1')
  b.scheduler.launch(b.agent, 'plan-1')
  await microtasks()
  assert.equal(a.started.length, 1)
  assert.equal(b.started.length, 1)
  assert.deepEqual(a.scheduler.heldLeases().map(lease => lease.stageId), ['a'])
  assert.deepEqual(b.scheduler.heldLeases().map(lease => lease.stageId), ['b'])
  a.completed('forge:a')
  b.completed('forge:b')
  await microtasks()
  assert.deepEqual(a.scheduler.heldLeases(), [])
})

test('held leases are listed with their holder and age and can be force-released on request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5_000 })
  const writeLeases = createWriteLeaseRegistry()
  const a = makeHarness([{ ...stage('a'), writeScope: 'shared/**' }], {}, { writeLeases })
  const b = makeHarness([{ ...stage('b'), writeScope: 'shared/**' }], {}, { writeLeases, sessionId: 's2' })
  a.scheduler.launch(a.agent, 'plan-1')
  await microtasks()
  // The holder's child hangs and cannot be disposed: its lease is retained.
  a.started[0].activation.dispose = async () => { throw new Error('dispose failed') }
  a.scheduler.stop(a.agent, 'plan-1')
  b.scheduler.launch(b.agent, 'plan-1')
  await microtasks()
  assert.equal(b.started.length, 0)
  assert.equal(b.state().runs.b.queueReason, 'write_scope_conflict')
  assert.deepEqual(b.state().runs.b.blockedBy, [{ planId: 'plan-1', stageId: 'a' }])
  t.mock.timers.tick(1500)
  const [held] = b.scheduler.heldLeases()
  assert.deepEqual(held, {
    sessionId: 's1', planId: 'plan-1', stageId: 'a', writeScope: 'shared/**', heldSince: 5_000, heldMs: 1500,
    running: true, stopped: true, childSessionId: 'child-1',
  })
  assert.equal(b.scheduler.forceReleaseLease('plan-1', 'missing'), null)
  const released = b.scheduler.forceReleaseLease('plan-1', 'a')
  assert.equal(released.stageId, 'a')
  assert.equal(released.agent, a.agent)
  assert.ok(b.warnings.some(args => /force-released/.test(args[0])))
  await microtasks()
  assert.deepEqual(b.scheduler.heldLeases().map(lease => lease.stageId), ['b'])
  assert.equal(b.started.length, 1, 'the queued writer starts once the user released the lease')
  b.completed('forge:b')
  a.resolve('forge:a', { stopReason: 'aborted', output: [] })
  await microtasks()
  assert.deepEqual(b.scheduler.heldLeases(), [])
})

/* -------------------------------------------------- restart recovery */

test('reconciling an interrupted attempt keeps its original record and wakes the Lead', () => {
  const h = makeHarness([stage('a')], { autoRetry: true })
  h.apply(RECORD.stageSettled, { planId: 'plan-1', stageId: 'a', status: 'interrupted', stopReason: 'interrupted', attempt: 1, autoRetries: 0, delivered: [], checks: [], leftovers: [], at: 1 })
  assert.equal(h.scheduler.scheduleRecovery(h.agent, 'plan-1', 'a'), false)
  assert.equal(h.records(RECORD.stageSettled).length, 1)
  assert.equal(h.records(RECORD.stageRetryScheduled).length, 0)
  assert.equal(h.nudges(), 1)
})

test('a pending stage left by an interrupted manual retry starts as the next attempt on its retried route', async () => {
  const h = makeHarness([stage('a')])
  const route = { provider: 'p', model: 'retry-model' }
  h.apply(RECORD.stageSettled, { planId: 'plan-1', stageId: 'a', status: 'failed', stopReason: 'error', attempt: 1, delivered: [], checks: [], leftovers: [], at: 3 })
  h.apply(RECORD.stageAction, { planId: 'plan-1', stageId: 'a', action: 'retry', route, at: 4 })
  assert.equal(h.state().runs.a.status, 'pending')
  h.scheduler.resume(h.agent, 'plan-1')
  await microtasks()
  assert.deepEqual(h.started[0].options, route)
  assert.equal(h.state().runs.a.attempt, 2)
  h.completed('forge:a')
  await microtasks()
})

/* ------------------------------------------------- W3-A review fixes */

test('a recovery that schedules no retry leaves no unstarted run behind', () => {
  const h = makeHarness([stage('a')], { autoRetry: true })
  h.apply(RECORD.stageSettled, { planId: 'plan-1', stageId: 'a', status: 'interrupted', stopReason: 'interrupted', attempt: 3, autoRetries: 2, delivered: [], checks: [], leftovers: [], at: 1 })
  assert.equal(h.scheduler.scheduleRecovery(h.agent, 'plan-1', 'a'), false)
  assert.equal(h.scheduler.hasRun(h.session), false, 'the restart fallback must still see an idle session')
  // A run that already existed is left alone.
  const run = h.scheduler.ensureRun(h.agent, 'plan-1')
  assert.equal(h.scheduler.scheduleRecovery(h.agent, 'plan-1', 'a'), false)
  assert.equal(h.scheduler.runs.get(h.session), run)
})

test('force-releasing a live holder stops its attempt without an automatic retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 })
  const h = makeHarness([stage('a')], { autoRetry: true, maxRetries: 2 })
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  let disposed = 0
  h.started[0].activation.dispose = async () => { disposed += 1 }
  const released = h.scheduler.forceReleaseLease('plan-1', 'a', { diagnostic: 'released by the user' })
  assert.equal(released.running, true)
  assert.equal(released.stopped, false)
  await microtasks()
  assert.equal(disposed, 1, 'the live holder is asked to stop')
  assert.deepEqual(h.scheduler.heldLeases(), [])
  h.resolve('forge:a', { stopReason: 'aborted', output: [] })
  await microtasks()
  t.mock.timers.tick(10_000)
  await microtasks()
  const run = h.state().runs.a
  assert.deepEqual([run.status, run.stopReason, run.diagnostic, run.attempt], ['interrupted', 'aborted', 'released by the user', 1])
  assert.equal(run.reasonCode, 'lease_released')
  assert.equal(h.records(RECORD.stageSettled).at(-1).data.reasonCode, 'lease_released')
  assert.equal(h.records(RECORD.stageRetryScheduled).length, 0)
  assert.equal(h.started.length, 1, 'the released stage does not take the lease again')
  assert.equal(h.nudges(), 1)
})

test('the force-release mark only applies to the attempt that held the lease', async () => {
  const h = makeHarness([stage('a')], { autoRetry: true })
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  h.scheduler.forceReleaseLease('plan-1', 'a')
  // The child completes anyway: a completed result is kept as it is.
  h.completed('forge:a')
  await microtasks()
  assert.equal(h.state().runs.a.status, 'completed')
  assert.equal(h.scheduler.runs.get(h.session)?.forceReleased?.has('a') ?? false, false)
})

test('a failed attempt records the structured error reason code', async () => {
  const h = makeHarness([stage('a')])
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  h.resolve('forge:a', { stopReason: 'error', output: [], diagnostic: 'boom' })
  await microtasks()
  assert.equal(h.state().runs.a.status, 'failed')
  assert.equal(h.state().runs.a.reasonCode, 'error')
  assert.equal(h.state().runs.a.failureCode, 'unknown')
  assert.equal(h.records(RECORD.stageSettled).at(-1).data.reasonCode, 'error')
})

test('a user stop records the structured user_stopped reason', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 })
  const h = makeHarness([stage('a')])
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  h.scheduler.stop(h.agent, 'plan-1')
  await microtasks()
  t.mock.timers.tick(2_000)
  await microtasks()
  const run = h.state().runs.a
  assert.equal(run.status, 'interrupted')
  assert.equal(run.reasonCode, 'user_stopped')
  assert.equal(h.records(RECORD.stageSettled).at(-1).data.reasonCode, 'user_stopped')
})

test('a throw while settling the report follow-up preserves the completed work (fault injection)', async () => {
  const h = makeHarness([stage('a'), stage('b')])
  const finishAttempt = h.scheduler.finishAttempt.bind(h.scheduler)
  h.scheduler.finishAttempt = (agent, run, item, details, options) => {
    if (item.id === 'a') throw new Error('disk full')
    return finishAttempt(agent, run, item, details, options)
  }
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  // Completed without a structured report: a report-only follow-up starts.
  h.resolve('forge:a', { stopReason: 'completed', output: [{ type: 'text', text: 'done' }] })
  await microtasks()
  assert.ok(h.started.some(item => item.rawLabel.endsWith('-report')))
  h.resolve(h.started.find(item => item.rawLabel.endsWith('-report')).rawLabel, { stopReason: 'completed', output: [], structured: { delivered: ['x'], checks: [], leftovers: [] } })
  await microtasks()
  assert.equal(h.state().runs.a.status, 'completed')
  assert.deepEqual(h.state().runs.a.delivered, ['x'])
  assert.match(h.state().runs.a.diagnostic, /disk full/)
  assert.ok(h.warnings.some(args => /failed to settle report follow-up/.test(args[0])))
  h.completed('forge:b')
  await microtasks()
  assert.equal(h.scheduler.hasRun(h.session), false, 'the drain loop woke up and finished')
  assert.equal(h.nudges(), 1)
})
