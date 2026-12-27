import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ForgeScheduler,
  createWriteLeaseRegistry,
  allSelectedTerminal,
  blockedBy,
  isReady,
  normalizeReport,
  parallelism,
  routeToAgentOptions,
  statusOf,
  normalizedWriteScope,
  workspaceWriteRegion,
  writeRegionsConflict,
} from '../lib/scheduler.js'
import { forgeProjectionDefinition, emptyState } from '../lib/projection.js'
import { RECORD } from '../lib/events.js'
import { buildSummary } from '../lib/summary.js'

const harnessSchedulers = new Set()
test.afterEach(async () => {
  for (const scheduler of harnessSchedulers) scheduler.abortAll()
  harnessSchedulers.clear()
  await new Promise(resolve => setImmediate(resolve))
})

const flush = async (times = 6) => {
  for (let index = 0; index < times; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

const baseLabel = label => label.replace(/#\d+$/, '')

const stage = (id, dependencies = []) => ({
  id, title: id, description: `do ${id}`, acceptance: [`${id} ok`], dependencies, selected: true, route: null, writeScope: `stage-${id}/**`,
})

// Write leases live on one scheduler (one service). Cases that model several
// sessions of the same service pass one shared registry to every harness.
function makeHarness(stages, config = {}, { writeLeases } = {}) {
  let state = emptyState()
  let seq = 0
  const log = []
  const apply = (type, data) => {
    const event = { type, data, seq: ++seq, time: seq, ignorable: true }
    log.push(event)
    state = forgeProjectionDefinition.apply(state, event)
  }
  const session = { id: 's1', header: { cwd: process.cwd() } }
  const agent = { id: 's1', session }
  apply(RECORD.mode, { active: true })
  apply(RECORD.planProposed, {
    planId: 'plan-1', callId: 'call-1', goal: 'g', acceptance: ['a'], stages, proposedAt: 1,
  })
  apply(RECORD.planConfirmed, {
    planId: 'plan-1', acceptance: ['a'], stages, at: 2,
  })
  const started = []
  const pending = []
  let child = 0
  const startActivation = async spec => {
    const activation = {
      childId: `child-${++child}`,
      result: new Promise(resolve => pending.push({ spec, resolve })),
      dispose: async () => undefined,
    }
    // `label` drops the attempt suffix (forge:a#2 -> forge:a); `rawLabel` keeps it.
    started.push({ label: baseLabel(spec.label), rawLabel: spec.label, options: spec.agentOptions, prompt: spec.prompt[0].text, activation })
    return activation
  }
  let nudges = 0
  const scheduler = new ForgeScheduler({
    config: () => ({ provider: 'spawn', maxParallel: 2, maxRetries: 2, autoRetry: false, ...config }),
    state: () => state,
    append: (target, type, data) => apply(type, data),
    startActivation,
    nudge: () => { nudges += 1 },
    isLive: () => true,
    logger: { warn() {}, error() {} },
    ...(writeLeases === undefined ? {} : { writeLeases }),
  })
  harnessSchedulers.add(scheduler)
  const resolve = (label, result) => {
    const entry = pending.find(candidate => candidate.spec.label === label || baseLabel(candidate.spec.label) === label)
    assert.ok(entry, `no pending activation ${label}`)
    pending.splice(pending.indexOf(entry), 1)
    entry.resolve(result)
  }
  const completed = label => resolve(label, {
    stopReason: 'completed',
    output: [],
    structured: { delivered: [`${label} delivered`], checks: [{ text: 'ok', passed: true }], leftovers: [] },
  })
  return {
    agent, session, scheduler, started, pending, resolve, completed, apply, log,
    state: () => state,
    nudges: () => nudges,
    confirm: (nextStages) => apply(RECORD.planConfirmed, { planId: 'plan-1', acceptance: ['a'], stages: nextStages, at: 3 }),
    settle: (stageId, status) => apply(RECORD.stageSettled, {
      planId: 'plan-1', stageId, status, attempt: 1, route: null, delivered: [], checks: [], leftovers: [], at: 4,
    }),
  }
}

test('readiness, blocked derivation and terminal detection', () => {
  const stages = [stage('a'), stage('b', ['a']), stage('c')]
  const confirmed = { stages }
  const runs = {}
  assert.equal(statusOf(confirmed, runs, 'a'), 'pending')
  assert.equal(isReady(confirmed, runs, 'a'), true)
  assert.equal(isReady(confirmed, runs, 'b'), false)
  runs.a = { status: 'completed' }
  assert.equal(isReady(confirmed, runs, 'b'), true)
  runs.a = { status: 'failed' }
  assert.equal(statusOf(confirmed, runs, 'b'), 'blocked')
  assert.equal(blockedBy(confirmed, runs, 'b'), 'a')
  assert.equal(allSelectedTerminal(confirmed, { a: { status: 'failed' }, c: { status: 'completed' } }), true)
  assert.equal(allSelectedTerminal(confirmed, { a: { status: 'failed' } }), false)
  assert.equal(parallelism({ maxParallel: 99 }), 8)
  assert.equal(parallelism({ maxParallel: 0 }), 1)
})

test('route conversion and report normalization', () => {
  assert.equal(routeToAgentOptions(null), undefined)
  assert.equal(routeToAgentOptions({ provider: 'p' }), undefined)
  assert.deepEqual(routeToAgentOptions({ provider: 'p', model: 'm', reasoningEffort: 'high' }), {
    provider: 'p', model: 'm', reasoningEffort: 'high',
  })
  assert.deepEqual(normalizeReport({
    delivered: ['x'], checks: [{ text: 'ok', passed: true }, { text: 'no', passed: false }], leftovers: ['gap'],
  }), {
    delivered: ['x'],
    checks: [{ text: 'ok', status: 'passed' }, { text: 'no', status: 'failed' }],
    leftovers: ['gap'],
  })
  // Indexed reports keep index, status enum and evidence; an indexed entry
  // with an empty text is kept so later points do not shift.
  assert.deepEqual(normalizeReport({
    delivered: [], leftovers: [], checks: [
      { index: 1, text: '', status: 'skipped' },
      { index: 2, text: 'tests', status: 'passed', evidence: 'npm test: 12 passed' },
      { text: 'A3: docs', status: 'bogus' },
      { text: '', status: 'passed' },
    ],
  }).checks, [
    { index: 1, text: '', status: 'skipped' },
    { index: 2, text: 'tests', status: 'passed', evidence: 'npm test: 12 passed' },
    { index: 3, text: 'A3: docs', status: 'failed' },
  ])
})

test('scheduler starts independent stages in parallel and unblocks dependents', async () => {
  const harness = makeHarness([stage('a'), stage('b', ['a']), stage('c')])
  harness.scheduler.launch(harness.agent, 'plan-1')
  await flush()
  assert.deepEqual(harness.started.map(entry => entry.label).sort(), ['forge:a', 'forge:c'])
  assert.equal(harness.pending.length, 2)

  harness.completed('forge:a')
  await flush()
  assert.ok(harness.started.some(entry => entry.label === 'forge:b'))

  harness.completed('forge:c')
  harness.completed('forge:b')
  await flush(10)
  const runs = harness.state().runs
  assert.equal(runs.a.status, 'completed')
  assert.equal(runs.b.status, 'completed')
  assert.equal(runs.c.status, 'completed')
  assert.equal(harness.nudges(), 1)
})

test('a failed stage blocks downstream while independent branches finish', async () => {
  const harness = makeHarness([stage('a'), stage('b', ['a']), stage('c')])
  harness.scheduler.launch(harness.agent, 'plan-1')
  await flush()
  harness.resolve('forge:a', { stopReason: 'error', output: [], diagnostic: 'boom' })
  await flush()
  harness.completed('forge:c')
  await flush(10)
  assert.equal(harness.state().runs.a.status, 'failed')
  assert.equal(statusOf(harness.state().plan.confirmed, harness.state().runs, 'b'), 'blocked')
  assert.equal(harness.nudges(), 1)
})

test('with maxParallel=1, a failed stage frees the slot for an independent stage', async () => {
  const harness = makeHarness([stage('a'), stage('b', ['a']), stage('c')], { maxParallel: 1, maxRetries: 0 })
  harness.scheduler.launch(harness.agent, 'plan-1')
  await flush()
  assert.deepEqual(harness.started.map(entry => entry.label), ['forge:a'])

  harness.resolve('forge:a', { stopReason: 'error', output: [], diagnostic: 'boom' })
  await flush()
  const { plan, runs } = harness.state()
  assert.equal(runs.a.status, 'failed')
  assert.equal(runs.a.stopReason, 'error')
  assert.equal(statusOf(plan.confirmed, runs, 'b'), 'blocked')
  assert.equal(harness.nudges(), 0)

  harness.completed('forge:c')
  await flush(10)
  assert.equal(harness.state().runs.c.status, 'completed')
  assert.deepEqual(harness.started.map(entry => entry.label), ['forge:a', 'forge:c'])
  const events = harness.log.filter(event => [RECORD.stageStarted, RECORD.stageSettled].includes(event.type))
  assert.deepEqual(events.map(event => [event.type, event.data.stageId]), [
    [RECORD.stageStarted, 'a'],
    [RECORD.stageSettled, 'a'],
    [RECORD.stageStarted, 'c'],
    [RECORD.stageSettled, 'c'],
  ])
  assert.equal(harness.nudges(), 1)
})

test('retry starts a blocked stage with the requested route', async () => {
  const harness = makeHarness([stage('a'), stage('b', ['a'])])
  harness.scheduler.launch(harness.agent, 'plan-1')
  await flush()
  harness.resolve('forge:a', { stopReason: 'error', output: [], diagnostic: 'boom' })
  await flush()
  harness.scheduler.retry(harness.agent, 'plan-1', 'b', { provider: 'p', model: 'm' }, 2)
  await flush()
  const retry = harness.started.find(entry => entry.label === 'forge:b')
  assert.deepEqual(retry.options, { provider: 'p', model: 'm' })
})

test('skip settles a stage and lets the scheduler continue', async () => {
  const harness = makeHarness([stage('a'), stage('b', ['a']), stage('c')])
  harness.scheduler.launch(harness.agent, 'plan-1')
  await flush()
  harness.resolve('forge:a', { stopReason: 'error', output: [], diagnostic: 'boom' })
  await flush()
  harness.settle('b', 'skipped')
  harness.scheduler.resume(harness.agent, 'plan-1')
  harness.completed('forge:c')
  await flush(10)
  assert.equal(harness.state().runs.b.status, 'skipped')
  assert.equal(harness.nudges(), 1)
})

// ---------------------------------------------------------------------------
// P1-2 regression: a -> b -> c. `a` fails, so `b` is blocked. Once the user
// retries or skips `b`, `c` must start (it only depends on `b`).

async function chainHarness() {
  const harness = makeHarness([stage('a'), stage('b', ['a']), stage('c', ['b'])])
  harness.scheduler.launch(harness.agent, 'plan-1')
  await flush()
  harness.resolve('forge:a', { stopReason: 'error', output: [], diagnostic: 'boom' })
  await flush()
  assert.equal(statusOf(harness.state().plan.confirmed, harness.state().runs, 'b'), 'blocked')
  return harness
}

test('a->b->c: retrying the blocked stage lets the downstream stage start', async () => {
  const harness = await chainHarness()
  harness.scheduler.retry(harness.agent, 'plan-1', 'b', null, 2)
  await flush()
  harness.completed('forge:b')
  await flush()
  assert.ok(harness.started.some(entry => entry.label === 'forge:c'), 'c must start after b completes')
  harness.completed('forge:c')
  await flush(10)
  assert.equal(harness.state().runs.c.status, 'completed')
})

test('a->b->c: skipping the blocked stage lets the downstream stage start', async () => {
  const harness = await chainHarness()
  harness.settle('b', 'skipped')
  harness.scheduler.resume(harness.agent, 'plan-1')
  await flush()
  assert.ok(harness.started.some(entry => entry.label === 'forge:c'), 'c must start after b is skipped')
  harness.completed('forge:c')
  await flush(10)
  assert.equal(harness.state().runs.c.status, 'completed')
})

// ---------------------------------------------------------------------------
// P1-3 regression: a capacity rejection (ACTIVATION_LIMIT_REACHED) is not a
// stage failure. The stage waits and is started again once capacity frees up.

test('ACTIVATION_LIMIT_REACHED requeues the stage instead of failing it', async () => {
  const harness = makeHarness([stage('a'), stage('c')])
  let limited = 0
  const baseStart = harness.scheduler.deps.startActivation
  harness.scheduler.deps.startActivation = async spec => {
    if (baseLabel(spec.label) === 'forge:c' && limited === 0) {
      limited += 1
      throw Object.assign(new Error('subagent limit reached (active child limit: 1); wait for an existing child to finish'), { name: 'SubagentError', code: 'ACTIVATION_LIMIT_REACHED' })
    }
    return baseStart(spec)
  }
  harness.scheduler.deps.retryDelayMs = 500
  harness.scheduler.launch(harness.agent, 'plan-1')
  await flush()
  assert.notEqual(harness.state().runs.c?.status, 'failed', 'capacity rejection must not settle the stage')
  assert.equal(harness.started.length, 1, 'only a starts while c waits for capacity')
  harness.completed('forge:a')
  await flush(20)
  assert.ok(harness.started.some(entry => entry.label === 'forge:c'), 'c must be retried after the capacity error')
  harness.completed('forge:c')
  await flush(10)
  assert.equal(harness.state().runs.c.status, 'completed')
  assert.equal(harness.state().runs.a.status, 'completed')
  assert.equal(harness.nudges(), 1)
})

test('stopping a run clears pending capacity-retry timers', async () => {
  const harness = makeHarness([stage('a'), stage('c')])
  const baseStart = harness.scheduler.deps.startActivation
  harness.scheduler.deps.startActivation = async spec => {
    if (baseLabel(spec.label) === 'forge:c') {
      throw Object.assign(new Error('subagent limit reached (active child limit: 1)'), { code: 'ACTIVATION_LIMIT_REACHED' })
    }
    return baseStart(spec)
  }
  harness.scheduler.deps.retryDelayMs = 60_000
  harness.scheduler.launch(harness.agent, 'plan-1')
  await flush()
  const run = harness.scheduler.runs.get(harness.session)
  assert.equal(run.requeued.size, 1)
  assert.equal(run.timers.size, 1)
  assert.equal(harness.scheduler.stop(harness.agent, 'plan-1'), true)
  assert.equal(run.requeued.size, 0, 'capacity-retry queue is dropped on stop')
  assert.ok(run.timers.size <= 1, 'only the 2s stop grace timer may remain')
  const grace = [...run.timers][0]
  assert.ok(grace !== undefined, 'the stop grace timer is tracked by the run')
  harness.scheduler.abortAll()
  assert.equal(run.timers.size, 0, 'unload clears the stop grace timer too')
  assert.equal(run.disposed, true)
})

const microtasks = async () => {
  for (let index = 0; index < 12; index += 1) await new Promise(resolve => setImmediate(resolve))
}

test('model preflight pauses only the affected branch before activation', async t => {
  const harness = makeHarness([stage('a'), stage('b', ['a']), stage('c')], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  const expectedRoute = { provider: 'p', model: 'wanted' }
  const actualRoute = { provider: 'p', model: 'other' }
  harness.scheduler.deps.checkRoute = async (_agent, item) => ({ ok: item.id !== 'a', expectedRoute, actualRoute })
  harness.scheduler.launch(harness.agent, 'plan-1')
  await microtasks()
  assert.deepEqual(harness.started.map(item => item.label), ['forge:c'])
  assert.equal(harness.state().runs.a.status, 'waiting_model')
  assert.deepEqual(harness.state().runs.a.expectedRoute, expectedRoute)
  assert.deepEqual(harness.state().runs.a.actualRoute, actualRoute)
  harness.completed('forge:c')
  await microtasks()
  assert.equal(harness.nudges(), 0)
  assert.equal(allSelectedTerminal(harness.state().plan.confirmed, harness.state().runs), false)
})

test('a first-step guard mismatch retains the child and does not auto retry', async t => {
  const harness = makeHarness([stage('a')], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  const expectedRoute = { provider: 'p', model: 'wanted', reasoningEffort: 'high' }
  const actualRoute = { provider: 'p', model: 'other' }
  let metadata
  const originalStart = harness.scheduler.deps.startActivation
  harness.scheduler.deps.checkRoute = async () => ({ ok: true, expectedRoute, actualRoute: expectedRoute })
  harness.scheduler.deps.startActivation = async (request, meta) => {
    metadata = meta
    return originalStart(request)
  }
  harness.scheduler.launch(harness.agent, 'plan-1')
  await microtasks()
  assert.deepEqual(harness.started[0].options, expectedRoute)
  assert.deepEqual(metadata.expectedRoute, expectedRoute)
  harness.resolve('forge:a', { stopReason: 'refusal', forgeModelMismatch: { expectedRoute, actualRoute, reason: 'different model' } })
  await microtasks()
  assert.equal(harness.state().runs.a.status, 'waiting_model')
  assert.equal(harness.state().runs.a.childSessionId, 'child-1')
  assert.equal(harness.state().runs.a.autoRetries, 0)
  assert.equal(harness.nudges(), 0)
  harness.scheduler.deps.checkRoute = async () => ({ ok: true, expectedRoute: actualRoute, actualRoute })
  harness.scheduler.retry(harness.agent, 'plan-1', 'a', actualRoute, 1)
  await microtasks()
  assert.equal(harness.state().runs.a.attempt, 1)
  assert.deepEqual(harness.started[1].options, actualRoute)
  harness.completed('forge:a')
  await microtasks()
  assert.equal(harness.state().runs.a.status, 'completed')
})

test('automatic retries wait 2s and 10s, preserve routes and stop after two failures', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const route = { provider: 'p', model: 'm' }
  const harness = makeHarness([{ ...stage('a'), expectedRoute: route, writeScope: undefined, readOnly: true }, stage('c')], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  harness.scheduler.launch(harness.agent, 'plan-1')
  await microtasks()
  harness.resolve('forge:a', { stopReason: 'error', diagnostic: 'ECONNRESET synthetic diagnostic', output: [], forgeWorkStarted: false })
  await microtasks()
  assert.equal(harness.state().runs.a.status, 'retry_wait')
  assert.equal(harness.state().runs.a.autoRetries, 1)
  assert.equal(harness.state().runs.a.attempt, 2)
  assert.equal(harness.state().runs.a.childSessionId, 'child-1')
  const events = harness.log.filter(event => [RECORD.stageSettled, RECORD.stageRetryScheduled].includes(event.type))
  assert.deepEqual(events.map(event => event.type), [RECORD.stageSettled, RECORD.stageRetryScheduled])
  assert.equal(events[0].data.attempt, 1)
  assert.equal(events[1].data.retryReason, 'network')
  assert.equal(events[1].data.diagnostic, undefined)
  harness.completed('forge:c')
  await microtasks()
  assert.equal(harness.started.filter(item => item.label === 'forge:a').length, 1, 'free capacity must not advance the backoff')
  assert.equal(harness.nudges(), 0)
  t.mock.timers.tick(1999)
  await microtasks()
  assert.equal(harness.started.length, 2)
  t.mock.timers.tick(1)
  await microtasks()
  assert.equal(harness.started.length, 3)
  assert.deepEqual(harness.started[2].options, route)
  harness.resolve('forge:a', { stopReason: 'error', diagnostic: 'ETIMEDOUT', output: [], forgeWorkStarted: false })
  await microtasks()
  assert.equal(harness.state().runs.a.autoRetries, 2)
  t.mock.timers.tick(9999)
  await microtasks()
  assert.equal(harness.started.length, 3)
  t.mock.timers.tick(1)
  await microtasks()
  assert.equal(harness.started.length, 4)
  harness.resolve('forge:a', { stopReason: 'error', output: [] })
  await microtasks()
  assert.equal(harness.state().runs.a.status, 'failed')
  assert.equal(harness.state().runs.a.attempt, 3)
  assert.deepEqual(harness.state().runs.a.retryHistory.map(({ fromAttempt, toAttempt, trigger, reason }) => ({ fromAttempt, toAttempt, trigger, reason })), [
    { fromAttempt: 1, toAttempt: 2, trigger: 'automatic', reason: 'network' },
    { fromAttempt: 2, toAttempt: 3, trigger: 'automatic', reason: 'timeout' },
  ])
  assert.equal(harness.nudges(), 1)
})

test('completed work with failed checks does not auto rerun', async t => {
  const harness = makeHarness([stage('a')], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  harness.scheduler.launch(harness.agent, 'plan-1')
  await microtasks()
  harness.resolve('forge:a', { stopReason: 'completed', output: [], structured: { delivered: [], checks: [{ text: 'bad', passed: false }], leftovers: [] } })
  await microtasks()
  assert.equal(harness.state().runs.a.status, 'completed')
  assert.equal(harness.state().runs.a.checks[0].status, 'failed')
  assert.equal(harness.started.length, 1)
  assert.equal(harness.nudges(), 1)
})

test('stop cancels automatic retry waits and never starts another activation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const harness = makeHarness([{ ...stage('a'), writeScope: undefined, readOnly: true }], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  harness.scheduler.launch(harness.agent, 'plan-1')
  await microtasks()
  harness.resolve('forge:a', { stopReason: 'error', diagnostic: 'ECONNRESET', output: [], forgeWorkStarted: false })
  await microtasks()
  harness.scheduler.stop(harness.agent, 'plan-1')
  t.mock.timers.tick(30000)
  await microtasks()
  assert.equal(harness.started.length, 1)
  assert.equal(harness.state().runs.a.status, 'interrupted')
  assert.equal(harness.state().runs.a.stopReason, 'aborted')
  assert.equal(harness.scheduler.scheduleRecovery(harness.agent, 'plan-1', 'a'), false)
})

test('retry_wait recovery uses its persisted deadline and retry budget', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const harness = makeHarness([stage('a')], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  harness.apply(RECORD.stageRetryScheduled, { planId: 'plan-1', stageId: 'a', attempt: 3, autoRetries: 2, retryReason: 'network', route: { provider: 'p', model: 'm' }, retryAt: Date.now() + 5000, at: Date.now() })
  assert.equal(harness.scheduler.scheduleRecovery(harness.agent, 'plan-1', 'a'), true)
  await microtasks()
  assert.equal(harness.started.length, 0)
  t.mock.timers.tick(4999)
  await microtasks()
  assert.equal(harness.started.length, 0)
  t.mock.timers.tick(1)
  await microtasks()
  assert.equal(harness.started.length, 1)
  assert.equal(harness.state().runs.a.autoRetries, 2)
  assert.equal(harness.state().runs.a.attempt, 3)
  harness.completed('forge:a')
  await microtasks()
})

test('an old retry wait without a recorded safe cause becomes an interrupted outcome', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const h = makeHarness([stage('a')], { autoRetry: true })
  t.after(() => h.scheduler.abortAll())
  h.apply(RECORD.stageRetryScheduled, { planId: 'plan-1', stageId: 'a', attempt: 2, autoRetries: 1, retryAt: Date.now(), at: Date.now() })
  assert.equal(h.scheduler.scheduleRecovery(h.agent, 'plan-1', 'a'), false)
  t.mock.timers.tick(30000)
  await microtasks()
  assert.equal(h.started.length, 0)
  assert.equal(h.scheduler.hasRun(h.session), false)
  assert.equal(h.state().runs.a.attempt, 1)
  assert.equal(h.state().runs.a.reasonCode, 'result_unknown')
  assert.equal(h.state().runs.a.retryHistory[0].reason, 'legacy_automatic')
})

test('read-only work with text output and a transport error waits for an explicit retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const h = makeHarness([{ ...stage('a'), writeScope: undefined, readOnly: true }], { autoRetry: true })
  t.after(() => h.scheduler.abortAll())
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  h.resolve('forge:a', { stopReason: 'error', diagnostic: 'ECONNRESET', output: [{ type: 'text', text: '2 + 3 = 5' }], forgeWorkStarted: true })
  await microtasks()
  t.mock.timers.tick(30000)
  await microtasks()
  assert.equal(h.started.length, 1)
  assert.equal(h.state().runs.a.status, 'failed')
  assert.equal(h.state().runs.a.reasonCode, 'result_unknown')
  assert.deepEqual(h.state().runs.a.delivered, [])
  assert.equal(h.state().runs.a.childSessionId, 'child-1')
  h.apply(RECORD.stageAction, { planId: 'plan-1', stageId: 'a', action: 'retry', at: Date.now() })
  h.scheduler.retry(h.agent, 'plan-1', 'a', null, 2)
  await microtasks()
  h.completed('forge:a')
  await microtasks()
  assert.equal(h.state().runs.a.status, 'completed')
  assert.equal(h.state().runs.a.reasonCode, undefined)
  assert.equal(h.state().runs.a.retryHistory[0].reasonCode, 'result_unknown')
})

test('host error with visible output and no report is diagnosed without assuming success', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const h = makeHarness([{ ...stage('a'), writeScope: undefined, readOnly: true }, stage('b', ['a'])], { autoRetry: true })
  t.after(() => h.scheduler.abortAll())
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  h.resolve('forge:a', { stopReason: 'error', output: [{ type: 'text', text: '2 + 3 = 5' }], forgeWorkStarted: true })
  await microtasks()
  t.mock.timers.tick(30000)
  await microtasks()
  const { plan, runs } = h.state()
  assert.equal(runs.a.status, 'failed')
  assert.equal(runs.a.reasonCode, 'child_error_without_report')
  assert.equal(runs.a.childSessionId, 'child-1')
  assert.deepEqual(runs.a.delivered, [])
  assert.deepEqual(runs.a.checks, [])
  assert.equal(statusOf(plan.confirmed, runs, 'b'), 'blocked')
  const summary = buildSummary(plan, plan.confirmed, runs, {}, 'synthetic-summary', null, { source: 'host' })
  assert.equal(summary.stats.delivered, 0)
  assert.equal(summary.checks.passed, 0)
  assert.deepEqual(h.started.map(item => item.rawLabel), ['forge:a#1'])
  assert.equal(h.log.some(event => event.type === RECORD.stageRetryScheduled), false)
})

test('long Markdown stage deliveries survive normalization and settlement', async t => {
  const harness = makeHarness([stage('a')])
  t.after(() => harness.scheduler.abortAll())
  const markdown = '# Findings\n\n' + '- substantive finding\n'.repeat(100)
  assert.deepEqual(normalizeReport({ delivered: [markdown], checks: [], leftovers: [] }).delivered, [markdown.trim()])
  harness.scheduler.launch(harness.agent, 'plan-1')
  await microtasks()
  harness.resolve('forge:a', { stopReason: 'completed', output: [{ type: 'text', text: markdown }] })
  await microtasks()
  // The one-time follow-up confirms the delivery in a structured report.
  const structured = { delivered: [markdown], checks: [], leftovers: [] }
  harness.resolve('forge:a#1-report', { stopReason: 'completed', output: [], structured })
  await microtasks()
  assert.equal(harness.state().runs.a.delivered[0], markdown.trim())
})

test('a refused startup connection retries without pretending that a child was created', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const harness = makeHarness([stage('a')], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  let calls = 0
  const base = harness.scheduler.deps.startActivation
  harness.scheduler.deps.startActivation = async request => {
    calls += 1
    if (calls === 1) throw Object.assign(new Error('synthetic connection refusal'), { code: 'ECONNREFUSED' })
    return base(request)
  }
  harness.scheduler.launch(harness.agent, 'plan-1')
  await microtasks()
  assert.equal(harness.state().runs.a.status, 'retry_wait')
  assert.equal(harness.state().runs.a.childSessionId, undefined)
  t.mock.timers.tick(2000)
  await microtasks()
  assert.equal(calls, 2)
  harness.resolve('forge:a', { stopReason: 'completed', actualRoute: { provider: 'observed', model: 'actual' }, output: [] })
  await microtasks()
  harness.resolve('forge:a#2-report', { stopReason: 'completed', output: [] })
  await microtasks()
  assert.deepEqual(harness.state().runs.a.actualRoute, { provider: 'observed', model: 'actual' })
  assert.equal(harness.state().runs.a.status, 'completed')
  assert.equal(harness.state().runs.a.retryHistory[0].reason, 'network')
})

test('explicit stop disposes in-flight work and does not auto retry its aborted result', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const harness = makeHarness([stage('a')], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  let disposals = 0
  const base = harness.scheduler.deps.startActivation
  harness.scheduler.deps.startActivation = async request => {
    const activation = await base(request)
    return { ...activation, dispose: async () => {
      disposals += 1
      if (harness.pending.length) harness.resolve('forge:a', { stopReason: 'aborted', output: [] })
    } }
  }
  harness.scheduler.launch(harness.agent, 'plan-1')
  await microtasks()
  harness.scheduler.stop(harness.agent, 'plan-1')
  await microtasks()
  t.mock.timers.tick(30000)
  await microtasks()
  assert.ok(disposals >= 1)
  assert.equal(harness.state().runs.a.status, 'interrupted')
  assert.equal(harness.state().runs.a.autoRetries, 0)
  assert.equal(harness.started.length, 1)
})

test('unexpected restart interruption waits for an explicit decision', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const harness = makeHarness([stage('a')], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  harness.apply(RECORD.stageSettled, { planId: 'plan-1', stageId: 'a', status: 'interrupted', stopReason: 'interrupted', reasonCode: 'restarted', attempt: 2, autoRetries: 1, expectedRoute: { provider: 'p', model: 'm' }, delivered: [], checks: [], leftovers: [], at: Date.now() })
  assert.equal(harness.scheduler.scheduleRecovery(harness.agent, 'plan-1', 'a'), false)
  t.mock.timers.tick(30000)
  await microtasks()
  assert.equal(harness.started.length, 0)
  assert.equal(harness.state().runs.a.status, 'interrupted')
  assert.equal(harness.state().runs.a.reasonCode, 'restarted')
  assert.equal(harness.state().runs.a.autoRetries, 1)
})

test('a structured report survives abnormal termination without rerunning the stage', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const harness = makeHarness([{ ...stage('a'), writeScope: undefined, readOnly: true }], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  const markdown = '# Failed attempt\n\n' + '- evidence retained\n'.repeat(100)
  harness.scheduler.launch(harness.agent, 'plan-1')
  await microtasks()
  harness.resolve('forge:a', { stopReason: 'error', output: [], diagnostic: 'ECONNRESET', forgeWorkStarted: true, structured: { delivered: [markdown], checks: [{ text: 'partial', passed: false }], leftovers: ['unfinished'] } })
  await microtasks()
  const events = harness.log.filter(event => [RECORD.stageSettled, RECORD.stageRetryScheduled].includes(event.type))
  assert.deepEqual(events.map(event => event.type), [RECORD.stageSettled])
  assert.equal(events[0].data.attempt, 1)
  assert.equal(events[0].data.status, 'failed')
  assert.equal(events[0].data.reasonCode, 'report_received_after_error')
  assert.equal(events[0].data.childSessionId, 'child-1')
  assert.equal(events[0].data.delivered[0], markdown.trim())
  assert.deepEqual(events[0].data.checks, [{ text: 'partial', status: 'failed' }])
  assert.deepEqual(events[0].data.leftovers, ['unfinished'])
  t.mock.timers.tick(30000)
  await microtasks()
  assert.equal(harness.started.length, 1)
  assert.equal(harness.nudges(), 1)
})

test('stopping a model wait without a live run remains cancelled after reconstruction', async t => {
  const harness = makeHarness([stage('a')], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  harness.apply(RECORD.stageModelCheck, { planId: 'plan-1', stageId: 'a', attempt: 2, autoRetries: 1, expectedRoute: { provider: 'p', model: 'wanted' }, actualRoute: { provider: 'p', model: 'other' }, at: Date.now() })
  assert.equal(harness.scheduler.stop(harness.agent, 'plan-1'), true)
  assert.equal(harness.state().runs.a.status, 'interrupted')
  assert.equal(harness.state().runs.a.stopReason, 'aborted')
  assert.equal(harness.state().runs.a.autoRetries, 1)
  const recovered = new ForgeScheduler({ ...harness.scheduler.deps })
  t.after(() => recovered.abortAll())
  assert.equal(recovered.scheduleRecovery(harness.agent, 'plan-1', 'a'), false)
  await microtasks()
  assert.equal(harness.started.length, 0)
})

test('stopped retry wait is not restored by a fresh scheduler', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const harness = makeHarness([{ ...stage('a'), writeScope: undefined, readOnly: true }], { autoRetry: true })
  t.after(() => harness.scheduler.abortAll())
  harness.scheduler.launch(harness.agent, 'plan-1')
  await microtasks()
  harness.resolve('forge:a', { stopReason: 'error', diagnostic: 'ECONNRESET', output: [], forgeWorkStarted: false })
  await microtasks()
  harness.scheduler.stop(harness.agent, 'plan-1')
  await microtasks()
  const recovered = new ForgeScheduler({ ...harness.scheduler.deps })
  t.after(() => recovered.abortAll())
  assert.equal(recovered.scheduleRecovery(harness.agent, 'plan-1', 'a'), false)
  t.mock.timers.tick(30000)
  await microtasks()
  assert.equal(harness.started.length, 1)
  assert.equal(harness.state().runs.a.autoRetries, 1)
  assert.equal(harness.state().runs.a.stopReason, 'aborted')
})

test('session closure cancels waiting work but deliberate shutdown preserves its retry deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const cancelled = makeHarness([stage('a')], { autoRetry: true })
  const preserved = makeHarness([stage('a')], { autoRetry: true })
  for (const harness of [cancelled, preserved]) {
    t.after(() => harness.scheduler.abortAll())
    harness.apply(RECORD.stageRetryScheduled, { planId: 'plan-1', stageId: 'a', attempt: 2, autoRetries: 1, retryReason: 'network', route: { provider: 'p', model: 'm' }, retryAt: Date.now() + 2000, at: Date.now() })
  }
  cancelled.scheduler.abortSession(cancelled.session)
  preserved.scheduler.abortSession(preserved.session, { preserveWaits: true })
  assert.equal(cancelled.state().runs.a.stopReason, 'aborted')
  assert.equal(preserved.state().runs.a.status, 'retry_wait')
  const recovered = new ForgeScheduler({ ...preserved.scheduler.deps })
  t.after(() => recovered.abortAll())
  assert.equal(recovered.scheduleRecovery(preserved.agent, 'plan-1', 'a'), true)
  t.mock.timers.tick(2000)
  await microtasks()
  assert.equal(preserved.started.length, 1)
  preserved.completed('forge:a')
  await microtasks()
})

test('write scopes prove only simple literal paths disjoint; uncertain scopes conflict globally', () => {
  for (const value of ['', undefined, 'src/*.js', 'src/a?.js', '!src/**', '{src,test}/**', 'src/**/a', '../outside', '/absolute', 'C:\\absolute', 'src/**,test/**', 'read only']) {
    assert.equal(normalizedWriteScope(value), null, String(value))
    assert.equal(workspaceWriteRegion(process.cwd(), value), null, String(value))
  }
  assert.deepEqual(normalizedWriteScope('src\\cart/**'), { path: 'src/cart', directory: true })
  const a = workspaceWriteRegion(process.cwd(), 'src/cart/**')
  assert.equal(writeRegionsConflict(a, workspaceWriteRegion(process.cwd(), 'src/cart/item.js')), true)
  assert.equal(writeRegionsConflict(a, workspaceWriteRegion(process.cwd(), 'src/cartography/**')), false)
  assert.equal(writeRegionsConflict(null, a), true)
  assert.equal(workspaceWriteRegion('relative-workspace', 'src/**'), null)
})

test('overlapping writers queue before route checks and automatically wake after actual completion', async () => {
  const h = makeHarness([{ ...stage('a'), writeScope: 'src/cart/**' }, { ...stage('b'), writeScope: 'src/cart/item.js' }, stage('c')])
  const notices = []
  const checked = []
  h.scheduler.deps.onQueue = (_agent, notice) => notices.push(notice)
  h.scheduler.deps.checkRoute = async (_agent, stage) => { checked.push(stage.id); return { ok: true } }
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  assert.deepEqual(h.started.map(item => item.label), ['forge:a', 'forge:c'])
  assert.deepEqual(checked, ['a', 'c'], 'queued stage must not make model preflight requests')
  assert.equal(h.state().runs.b?.attempt ?? 0, 0)
  assert.ok(notices.some(item => item.stageId === 'b' && item.reason === 'write_scope_conflict'))
  h.completed('forge:a')
  await microtasks()
  assert.ok(h.started.some(item => item.label === 'forge:b'))
  assert.ok(notices.some(item => item.stageId === 'b' && item.reason === null))
  h.completed('forge:b')
  h.completed('forge:c')
  await microtasks()
  assert.equal(h.nudges(), 1)
})

test('missing scope is a global exclusive writer even across different known workspaces', async () => {
  const writeLeases = createWriteLeaseRegistry()
  const a = makeHarness([{ ...stage('a'), writeScope: undefined }], {}, { writeLeases })
  const b = makeHarness([stage('b')], {}, { writeLeases })
  b.session.header.cwd = process.cwd() + '/another-workspace'
  a.scheduler.launch(a.agent, 'plan-1')
  b.scheduler.launch(b.agent, 'plan-1')
  await microtasks()
  assert.equal(a.started.length, 1)
  assert.equal(b.started.length, 0)
  a.completed('forge:a')
  await microtasks()
  assert.equal(b.started.length, 1)
  b.completed('forge:b')
  await microtasks()
})

test('read-only stages take no write lease and run beside an exclusive writer', async () => {
  const writeLeases = createWriteLeaseRegistry()
  const a = makeHarness([{ ...stage('a'), writeScope: undefined }, { ...stage('r'), writeScope: undefined, readOnly: true }], {}, { writeLeases })
  const b = makeHarness([{ ...stage('b'), writeScope: undefined, readOnly: true }], {}, { writeLeases })
  b.session.id = 'read-only-session'
  const notices = []
  a.scheduler.deps.onQueue = (_agent, notice) => notices.push(notice)
  a.scheduler.launch(a.agent, 'plan-1')
  b.scheduler.launch(b.agent, 'plan-1')
  await microtasks()
  assert.deepEqual(a.started.map(item => item.label).sort(), ['forge:a', 'forge:r'], 'the reader ignores the global writer lease')
  assert.equal(b.started.length, 1, 'a reader in another session is not blocked either')
  assert.deepEqual(notices, [], 'no write-scope queue notice for a reader')
  a.completed('forge:r')
  b.completed('forge:b')
  await microtasks()
  const c = makeHarness([{ ...stage('c'), writeScope: undefined }], {}, { writeLeases })
  c.session.id = 'writer-session'
  c.scheduler.launch(c.agent, 'plan-1')
  await microtasks()
  assert.equal(c.started.length, 0, 'the exclusive writer still holds its lease')
  a.completed('forge:a')
  await microtasks()
  assert.equal(c.started.length, 1, 'releasing reader handles never released the writer lease early')
  c.completed('forge:c')
  await microtasks()
})

test('sessions sharing one lease registry share leases but distinct workspaces may run concurrently', async () => {
  const writeLeases = createWriteLeaseRegistry()
  const a = makeHarness([{ ...stage('a'), writeScope: 'shared/**' }], {}, { writeLeases })
  const b = makeHarness([{ ...stage('b'), writeScope: 'shared/item.js' }], {}, { writeLeases })
  const c = makeHarness([{ ...stage('c'), writeScope: 'shared/item.js' }], {}, { writeLeases })
  b.session.id = 'second-session'
  c.session.id = 'third-session'
  c.session.header.cwd = process.cwd() + '/separate-workspace'
  a.scheduler.launch(a.agent, 'plan-1')
  b.scheduler.launch(b.agent, 'plan-1')
  c.scheduler.launch(c.agent, 'plan-1')
  await microtasks()
  assert.equal(a.started.length, 1)
  assert.equal(b.started.length, 0)
  assert.equal(c.started.length, 1)
  a.completed('forge:a')
  await microtasks()
  assert.equal(b.started.length, 1)
  b.completed('forge:b')
  c.completed('forge:c')
  await microtasks()
})

test('waiting stage cancellation does not start later or consume retry budget', async () => {
  const writeLeases = createWriteLeaseRegistry()
  const a = makeHarness([{ ...stage('a'), writeScope: 'shared/**' }], {}, { writeLeases })
  const b = makeHarness([{ ...stage('b'), writeScope: 'shared/**' }], {}, { writeLeases })
  a.scheduler.launch(a.agent, 'plan-1')
  b.scheduler.launch(b.agent, 'plan-1')
  await microtasks()
  assert.equal(b.started.length, 0)
  b.scheduler.stop(b.agent, 'plan-1')
  a.completed('forge:a')
  await microtasks()
  assert.equal(b.started.length, 0)
  assert.equal(b.state().runs.b?.autoRetries ?? 0, 0)
})

test('unknown workspace excludes every writer until disposal completes', async () => {
  const writeLeases = createWriteLeaseRegistry()
  const a = makeHarness([stage('a')], {}, { writeLeases })
  const b = makeHarness([stage('b')], {}, { writeLeases })
  delete a.session.header.cwd
  let finishDisposal
  a.scheduler.launch(a.agent, 'plan-1')
  await microtasks()
  a.started[0].activation.dispose = () => new Promise(resolve => { finishDisposal = resolve })
  b.scheduler.launch(b.agent, 'plan-1')
  await microtasks()
  assert.equal(b.started.length, 0)
  a.scheduler.stop(a.agent, 'plan-1')
  await microtasks()
  assert.equal(b.started.length, 0, 'abort signal alone does not release a live writer')
  finishDisposal()
  await microtasks()
  assert.equal(b.started.length, 1)
  b.completed('forge:b')
  a.resolve('forge:a', { stopReason: 'aborted', output: [] })
  await microtasks()
})

test('failed disposal keeps a write lease until the activation result settles', async () => {
  const writeLeases = createWriteLeaseRegistry()
  const a = makeHarness([{ ...stage('a'), writeScope: 'shared/**' }], {}, { writeLeases })
  const b = makeHarness([{ ...stage('b'), writeScope: 'shared/**' }], {}, { writeLeases })
  a.scheduler.launch(a.agent, 'plan-1')
  await microtasks()
  a.started[0].activation.dispose = async () => { throw new Error('dispose failed') }
  b.scheduler.launch(b.agent, 'plan-1')
  a.scheduler.stop(a.agent, 'plan-1')
  await microtasks()
  assert.equal(b.started.length, 0)
  a.resolve('forge:a', { stopReason: 'aborted', output: [] })
  await microtasks()
  assert.equal(b.started.length, 1)
  b.completed('forge:b')
  await microtasks()
})

test('queueing behind model preflight does not bypass route mismatch or capacity retry', async () => {
  const h = makeHarness([{ ...stage('a'), writeScope: 'shared/**' }, { ...stage('b'), writeScope: 'shared/**' }])
  let allowCheck
  h.scheduler.deps.checkRoute = async (_agent, stage) => stage.id === 'a'
    ? new Promise(resolve => { allowCheck = resolve }) : { ok: true }
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  assert.equal(h.started.length, 0)
  allowCheck({ ok: false, reason: 'wrong model' })
  await microtasks()
  assert.equal(h.state().runs.a.status, 'waiting_model')
  assert.deepEqual(h.started.map(item => item.label), ['forge:b'])
  h.completed('forge:b')
  await microtasks()
})

test('skipping a write-queued stage removes its wait and lets the run finish', async () => {
  const h = makeHarness([{ ...stage('a'), writeScope: 'shared/**' }, { ...stage('b'), writeScope: 'shared/**' }])
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  assert.equal(h.started.length, 1)
  h.settle('b', 'skipped')
  h.scheduler.resume(h.agent, 'plan-1')
  h.completed('forge:a')
  await microtasks()
  assert.equal(h.started.length, 1)
  assert.equal(h.scheduler.hasRun(h.session), false)
  assert.equal(h.nudges(), 1)
})


test('external wake during model preflight does not queue or start the same stage twice', async () => {
  const h = makeHarness([stage('a')])
  let allowCheck
  let checks = 0
  const notices = []
  h.scheduler.deps.onQueue = (_agent, notice) => notices.push(notice)
  h.scheduler.deps.checkRoute = async () => {
    checks += 1
    return new Promise(resolve => { allowCheck = resolve })
  }
  h.scheduler.launch(h.agent, 'plan-1')
  await microtasks()
  h.scheduler.resume(h.agent, 'plan-1')
  await microtasks()
  assert.equal(checks, 1)
  assert.deepEqual(notices, [])
  allowCheck({ ok: true })
  await microtasks()
  assert.equal(h.started.length, 1)
  h.completed('forge:a')
  await microtasks()
  assert.equal(h.scheduler.hasRun(h.session), false)
})


test('automatic retry cannot exceed total attempt budget already consumed manually', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const h = makeHarness([{ ...stage('a'), writeScope: undefined, readOnly: true }], { autoRetry: true, maxRetries: 1 })
  h.settle('a', 'failed', { attempt: 1, autoRetries: 0 })
  h.scheduler.retry(h.agent, 'plan-1', 'a', null, 2)
  await microtasks()
  assert.equal(h.started.length, 1)
  h.resolve('forge:a', { stopReason: 'error', diagnostic: 'ECONNRESET', output: [], forgeWorkStarted: false })
  await microtasks()
  assert.equal(h.state().runs.a.status, 'failed')
  assert.equal(h.state().runs.a.attempt, 2)
  t.mock.timers.tick(30000)
  await microtasks()
  assert.equal(h.started.length, 1)
})
