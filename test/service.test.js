import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import fs from 'node:fs'
// Exact peers use marked unit doubles by default; real host is opt-in.
register('./resolve-hooks.mjs', import.meta.url)
const { ForgeModeService } = await import('../lib/service.js')
import { Session } from './fixtures/host/session.mjs'
const { createAgent, createHostContext, createProjection } = await import('./fixtures/host/runtime.mjs')
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { forgeProjectionDefinition } from '../lib/projection.js'
import { hostDictionaries } from '../lib/host-locale.js'
import { RECORD } from '../lib/events.js'
import { VERSION } from '../lib/typert-spec.js'

// A service built through its real constructor with injected collaborators:
// the projection folds the fixture session log, the config store and the
// scheduler are stubs, and no init() runs (no registrations, no listeners).
// Tests that need init use the full host stand-in in service-host.test.js.
function makeService(initial = {}, options = {}) {
  const launched = []
  const agent = createAgent('s1')
  const { session, steered, injected } = agent
  const log = session.log
  const host = createHostContext({ services: options.healthDeps ?? {}, agents: [agent] })
  // Unit cases observe publication explicitly through observeSessionEvent.
  delete session.publish
  const config = { enabled: true, provider: 'spawn', maxParallel: 4, maxStages: 12, maxRetries: 2, planIdleMinutes: 60 }
  const scheduler = {
    launch: (...args) => { launched.push(args) },
    stop: () => undefined,
    retry: () => undefined,
    rework: () => undefined,
    resume: () => undefined,
    resetRound: () => undefined,
    isBusy: () => false,
    anyBusy: () => false,
    hasRun: () => false,
    abortSession: () => undefined,
    abortAll: () => undefined,
  }
  const service = new ForgeModeService(host.ctx, {}, {
    store: { file: '/forge/config.json', get: () => config, getError: () => null, update() {}, flush: () => true, close: () => true },
    createScheduler: () => scheduler,
    // No backoff by default: an undelivered notice is exhausted at once.
    nudgeRetryDelays: options.nudgeRetryDelays ?? [],
  })
  service.projection = createProjection(forgeProjectionDefinition)
  const state = () => service.state(session)
  const apply = (type, data) => service.append(session, type, data)
  const stage = (id, dependencies = []) => ({ id, title: id, description: `do ${id}`, acceptance: [`${id} ok`], dependencies, selected: true, route: null })
  if (initial.stages) {
    apply(RECORD.mode, { active: true })
    apply(RECORD.planProposed, { planId: 'plan-1', callId: 'call-1', goal: 'g', acceptance: ['a'], stages: initial.stages, proposedAt: Date.now() })
    if (initial.confirmed) {
      apply(RECORD.planConfirmed, { planId: 'plan-1', acceptance: ['a'], stages: initial.confirmed, at: 2 })
      for (const [stageId, status] of Object.entries(initial.runs ?? {})) {
        apply(RECORD.stageSettled, {
          planId: 'plan-1', stageId, status, attempt: 1, route: null, stopReason: status === 'completed' ? 'completed' : 'error',
          delivered: [], checks: [], leftovers: [], at: 3, ...(status === 'failed' ? { diagnostic: 'boom' } : {}),
        })
      }
    }
  }
  // Route preflight always passes unless the test says otherwise.
  service.preflightOne = options.preflight ?? (async () => ({ ok: true }))
  return { service, host, agent, session, log, steered, injected, launched, apply, stage, state }
}

const routeA = { provider: 'test-provider', model: 'model-a' }
const routeB = { provider: 'test-provider', model: 'model-b' }

test('Forge notice and settled-body copy exists in both host locales', () => {
  const keys = [
    'noticePlanStart', 'noticeReplan', 'noticeCancel', 'noticeRework', 'noticeAllSettled',
    'settledHead', 'settledHeadNoSummary', 'settledResults', 'settledAcceptance', 'settledNotPassed',
    'settledEvidence', 'settledLeftovers', 'settledDiagnostic', 'settledInstruction',
  ]
  for (const key of keys) {
    assert.ok(hostDictionaries.zh[key], `zh.${key}`)
    assert.ok(hostDictionaries.en[key], `en.${key}`)
  }
  assert.deepEqual(Object.keys(hostDictionaries.zh).sort(), Object.keys(hostDictionaries.en).sort())
})

test('saving and opening a template is scoped to the accepted plan and creates a draft only', async () => {
  const stages = ['build', 'verify'].map((id, index) => ({ id, title: id, description: 'do ' + id,
    acceptance: ['ok'], dependencies: index === 0 ? [] : ['build'], selected: index === 0, route: null }))
  const h = makeService({ stages, confirmed: stages, runs: { build: 'completed' } })
  const saved = []
  h.service.templates = { save: (name, plan, options) => saved.push({ name, ...plan, options }), get: name => saved.find(item => item.name === name) ?? null }
  h.apply(RECORD.summary, { planId: 'plan-1', callId: 's1-summary', delivered: [], checks: { items: [] }, leftovers: [], at: 4 })
  assert.equal(h.service.saveTemplate(h.agent, 'plan-1', 's1-summary', 'Cart checks').status, 'refused')
  await h.service.summaryDecision(h.agent, 'plan-1', { kind: 'accepted' })
  assert.equal(h.service.saveTemplate(h.agent, 'plan-1', 'stale', 'Cart checks').status, 'refused')
  assert.equal(h.service.saveTemplate(h.agent, 'plan-1', 's1-summary', 'Cart checks').status, 'accepted')
  assert.deepEqual(saved[0].options.sessionIds, ['s1', undefined])
  const callsBefore = h.steered.length
  assert.equal(h.service.command(h.agent, 'use "Cart checks" Verify the new fixture', [], 'cmd-1').kind, 'success')
  assert.equal(h.state().plan.goal, 'Verify the new fixture')
  assert.deepEqual(h.state().plan.template, { name: 'Cart checks', selected: ['build'] })
  assert.equal(h.state().plan.callId, 'cmd-1')
  assert.equal(h.state().plan.confirmed, null)
  assert.equal(h.launched.length, 0)
  assert.equal(h.steered.length, callsBefore, 'opening a local draft does not send stored text to the model')
  assert.equal(h.service.command(h.agent, 'use "Cart checks"', [], 'cmd-2').kind, 'error', 'cannot replace a pending draft')
  h.service.cancelFallbackTimers()
})

test('confirmation freezes the current pending model and acceptance keeps Forge enabled', async () => {
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [] }
  const h = makeService({ stages: [stage] })
  h.agent.model = { current: () => routeA }
  h.agent.session.requestHeader = () => ({ config: routeB })
  const outcome = await h.service.decide(h.agent, 'plan-1', { kind: 'start', stages: [{ id: 'a', selected: true, route: null }], acceptance: ['ok'] })
  assert.equal(outcome.status, 'accepted')
  assert.deepEqual(h.state().plan.confirmed.stages[0].expectedRoute, routeA)
  h.apply(RECORD.summary, { planId: 'plan-1', callId: 'summary', delivered: [], checks: { items: [] }, leftovers: [], at: 4 })
  assert.equal((await h.service.summaryDecision(h.agent, 'plan-1', { kind: 'accepted' })).status, 'accepted')
  assert.equal(h.state().active, true)
  assert.equal(h.state().plan.closed, true)
})

test('model preflight rejects missing and changed routes before creating any child', async () => {
  const h = makeService()
  h.service.ctx.get = () => ({ resolveCallConfig: async () => routeB })
  assert.equal((await h.service.checkStageRoute(h.agent, { expectedRoute: routeA }, null)).ok, false)
  const unknown = await h.service.checkStageRoute(h.agent, {}, null)
  assert.equal(unknown.ok, false)
  assert.equal(unknown.expectedRoute, null)
})

test('guard is registered before activation publication and rejects a mismatched step before a model call', async () => {
  const h = makeService()
  let modelCalls = 0
  let selection = routeB
  let childId
  h.service.ctx.get = () => ({ startActivation: async spec => {
    childId = spec.childId
    assert.ok(h.service.modelGuards.has(childId))
    const allowed = h.service.checkChildModel({ agent: { id: childId }, modelSelection: selection })
    if (allowed) modelCalls += 1
    return { childId, result: Promise.resolve({ stopReason: allowed ? 'completed' : 'refusal', output: [] }), dispose() {} }
  } })
  const first = await h.service.startGuardedActivation({ agentOptions: routeA }, { expectedRoute: routeA })
  assert.deepEqual((await first.result).forgeModelMismatch.actualRoute, routeB)
  assert.equal(modelCalls, 0)
  assert.equal(h.service.modelGuards.has(childId), false)
  selection = routeA
  const next = await h.service.startGuardedActivation({ agentOptions: routeA }, { expectedRoute: routeA })
  const result = await next.result
  assert.equal(result.forgeModelMismatch, undefined)
  assert.deepEqual(result.actualRoute, routeA)
  assert.equal(modelCalls, 1)
})

test('model confirmation rejects stale choices and retries only the paused stage without spending its attempt', async () => {
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: routeA, expectedRoute: routeA }
  const h = makeService({ stages: [stage], confirmed: [stage] })
  const retries = []
  h.service.scheduler.retry = (...args) => retries.push(args)
  h.apply(RECORD.stageModelCheck, { planId: 'plan-1', stageId: 'a', attempt: 1, expectedRoute: routeA, actualRoute: routeB, at: 3 })
  assert.equal((await h.service.stageAction(h.agent, 'plan-1', 'a', 'accept-model', routeA)).status, 'refused')
  assert.equal(retries.length, 0)
  assert.equal((await h.service.stageAction(h.agent, 'plan-1', 'a', 'accept-model', routeB)).status, 'accepted')
  assert.equal(retries.length, 1)
  assert.deepEqual(retries[0].slice(1), ['plan-1', 'a', routeB, 1])
  assert.equal(h.log.at(-2).type, RECORD.stageModelDecision)
})

test('artifact export reports write failure without blocking and records successful recovery', async () => {
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [] }
  const h = makeService({ stages: [stage] })
  const seen = []
  let failure = true
  h.service.artifactStore = { writeSnapshot: async snapshot => {
    seen.push(snapshot)
    return failure ? { ok: false, error: 'read only workspace' } : { ok: true, directory: 'D:/demo/docs/forge-runs/plan-1' }
  } }
  h.session.header.cwd = 'D:/demo'
  h.service.exportArtifacts(h.session, h.log.at(-1))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.state().artifacts.error, 'read only workspace')
  assert.equal(seen[0].workspace, 'D:/demo')
  failure = false
  h.service.exportArtifacts(h.session, h.log[1])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.state().artifacts.error, '')
  assert.equal(h.state().artifacts.directory, 'D:/demo/docs/forge-runs/plan-1')
})

test('append keeps the host sequence contract and exports the published event envelope', () => {
  const session = Session.create('artifact-contract')
  const { service } = makeService()
  const exports = []
  service.exportArtifacts = (...args) => exports.push(args)
  const seq = service.append(session, RECORD.mode, { active: true })
  assert.equal(typeof seq, 'number')
  assert.equal(exports.length, 0, 'the append return is not an event')
  const event = { type: RECORD.mode, data: { active: true }, seq, time: Date.now(), ignorable: true }
  service.observeSessionEvent(session, event)
  assert.deepEqual(exports, [[session, event]])
  service.observeSessionEvent(session, { ...event, type: RECORD.artifacts })
  assert.equal(exports.length, 1, 'export status cannot recursively export itself')
})

test('plan confirmation rechecks cancellation after asynchronous preflight', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [] }
  const h = makeService({ stages: [stage] }, { preflight: () => gate })
  h.agent.model = { current: () => routeA }
  const pending = h.service.decide(h.agent, 'plan-1', { kind: 'start', stages: [{ id: 'a', selected: true, route: routeA }] })
  h.apply(RECORD.planDecision, { planId: 'plan-1', kind: 'cancel', at: 3 })
  release({ ok: true })
  assert.equal((await pending).status, 'settled')
  assert.equal(h.launched.length, 0)
  assert.equal(h.state().plan.confirmed, null)
})

test('retry cannot restart a stage when Forge is switched off during preflight', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: routeA }
  const h = makeService({ stages: [stage], confirmed: [stage], runs: { a: 'failed' } }, { preflight: () => gate })
  let retries = 0
  h.service.scheduler.retry = () => { retries += 1 }
  const pending = h.service.stageAction(h.agent, 'plan-1', 'a', 'retry', routeA)
  h.service.command(h.agent, 'off', [])
  release({ ok: true })
  assert.equal((await pending).status, 'settled')
  assert.equal(retries, 0)
  assert.equal(h.state().active, false)
})

test('concurrent model confirmations accept only the first dispatch', async () => {
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: routeA, expectedRoute: routeA }
  const h = makeService({ stages: [stage], confirmed: [stage] })
  h.apply(RECORD.stageModelCheck, { planId: 'plan-1', stageId: 'a', attempt: 1, expectedRoute: routeA, actualRoute: routeB, at: 3 })
  let busy = false
  let retries = 0
  h.service.scheduler.isBusy = () => busy
  h.service.scheduler.retry = () => { busy = true; retries += 1 }
  const outcomes = await Promise.all([
    h.service.stageAction(h.agent, 'plan-1', 'a', 'accept-model', routeB),
    h.service.stageAction(h.agent, 'plan-1', 'a', 'retry-model', routeA),
  ])
  assert.deepEqual(outcomes.map(item => item.status), ['accepted', 'settled'])
  assert.equal(retries, 1)
  assert.equal(h.log.filter(event => event.type === RECORD.stageModelDecision).length, 1)
})

const startedPlans = launched => launched.length

test('decide(start) is refused once Forge mode is no longer active', async () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const { service, agent, apply, launched } = makeService({ stages: [stage('a')] })
  apply(RECORD.mode, { active: false })
  const result = await service.decide(agent, 'plan-1', { kind: 'start', stages: [{ id: 'a', selected: true, route: null }], acceptance: ['a'] })
  assert.equal(result.status, 'refused')
  assert.match(result.reason, /Forge|未开启|已关闭/)
  assert.equal(startedPlans(launched), 0)
})

test('/forge off cancels an open plan before switching the mode off', async () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const { service, agent, state, log } = makeService({ stages: [stage('a')] })
  const outcome = service.command(agent, 'off', [])
  assert.equal(outcome.kind, 'success')
  assert.equal(state().active, false)
  const decisions = log.filter(event => event.type === RECORD.planDecision).map(event => event.data)
  assert.deepEqual(decisions.map(decision => decision.kind), ['off'])
  assert.equal(state().plan.closed, true)
})

test('the all-settled wake-up is sent once per plan and never after a summary exists', () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const { service, agent, steered, apply, state } = makeService({
    stages: [stage('a')],
    confirmed: [stage('a')],
    runs: { a: 'failed' },
  })
  // finish(), the stop grace timer and settle paths all call this.
  service.nudgeSummary(agent, 'plan-1')
  service.nudgeSummary(agent, 'plan-1')
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(steered.length, 1, 'one wake-up per plan')
  assert.equal(service.nudgeRetryTimers.size, 0, 'no retry timer that would repeat the wake-up')
  assert.equal(state().summary.source, 'host', 'the Host summary is written before the wake-up')
  assert.equal(service.fallbackTimers.size, 1, 'only the no-Client text fallback for the Host summary')
  // The Lead reported a summary: nothing may wake the Lead any more.
  apply(RECORD.summary, {
    planId: 'plan-1', callId: 'c9', delivered: [], checks: { passed: 0, total: 1, items: [] }, leftovers: [], at: 4,
  })
  assert.equal(state().summary.source, 'lead')
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(steered.length, 1)
})

test('health reports the transport that is actually in use', () => {
  const { service } = makeService({}, {
    healthDeps: { subagents: {}, llm: {}, userQuestions: {}, commands: {} },
  })
  const health = service.health()
  assert.equal(health.ok, true)
  assert.equal(health.version, VERSION)
  assert.equal(health.rpc, 'http', 'HTTP is the transport until a typert call succeeds')
  service.noteTransport('typert')
  assert.equal(service.health().rpc, 'typert')
  service.noteTransport('http')
  assert.equal(service.health().rpc, 'http')
})

test('real-host integration: Gateway binding and synchronous plugin record append', { skip: process.env.DSH_TEST_REAL_HOST !== '1' ? 'requires opt-in real DSH peer modules' : false }, async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { symbols } = await import('@deepseek-ai/cordis')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-forge-test-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const ctx = new Context()
    const service = new ForgeModeService(ctx, {})
    const binding = service.typertRemote
    assert.ok(binding, 'service must carry a typertRemote binding')
    const original = Reflect.get(service, symbols.original)
    assert.equal(binding.service, original ?? service, 'binding.service must be the original service')
    assert.equal(binding.serviceKey, 'forgeMode')
    assert.equal(binding.namespace, 'forgeMode')
    service[symbols.check] === undefined || service[symbols.check]()
    const sessionApi = await import('@deepseek-ai/dsh-session')
    let session
    if (sessionApi.Session) {
      session = sessionApi.Session.create('forge-test')
    } else {
      const { Session: StoreSession } = await import('@deepseek-ai/dsh-session-store')
      const { ArraySessionData } = await import('@deepseek-ai/dsh-session-data')
      const data = new ArraySessionData({ header: { id: 'forge-test', origin: 'root' }, inheritedEventCount: 0, events: [] })
      session = StoreSession.fromData(data, { mode: 'create' })
    }
    const seq = service.append(session, RECORD.mode, { active: true })
    const event = session.log[seq]
    assert.equal(event.type, RECORD.mode)
    assert.equal(event.ignorable, true)
    assert.equal(event.data.active, true)
    service.store.close()
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('HTTP business requests mark HTTP as the transport; heartbeat and probes do not', async () => {
  const { service } = makeService({}, { healthDeps: { subagents: {}, llm: {}, userQuestions: {}, webServer: {}, connection: { requestRejection: () => undefined } } })
  service.noteTransport('typert')
  assert.equal(service.health().rpc, 'typert')
  const call = async (method, url) => {
    const res = { status: 0, body: '', writeHead(status) { this.status = status }, end(body = '') { this.body = body } }
    const req = Readable.from([Buffer.from('{}')])
    Object.assign(req, { method, url, headers: { host: '127.0.0.1:9289', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    await service.handleHttp(req, res)
    return res
  }
  await call('POST', '/dsh-forge/hello')
  await call('GET', '/dsh-forge/health')
  await call('GET', '/dsh-forge/config')
  assert.equal(service.health().rpc, 'typert', 'heartbeat/probe/config reads say nothing about the Client transport')
  await call('POST', '/dsh-forge/decide')
  assert.equal(service.health().rpc, 'http', 'a business request proves the Client is on HTTP')
})

test('transport() acknowledges the mode the Client reports', () => {
  const { service } = makeService()
  assert.deepEqual(service.transport('typert'), { ok: true, rpc: 'typert' })
  assert.deepEqual(service.transport('http'), { ok: true, rpc: 'http' })
  service.transport('nonsense')
  assert.equal(service.health().rpc, 'http')
})

test('a user retry starts a new round, so the next all-settled wake-up is sent once more', () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const { service, agent, steered, apply } = makeService({
    stages: [stage('a')],
    confirmed: [stage('a')],
    runs: { a: 'failed' },
  })
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(steered.length, 1)
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(steered.length, 1, 'no second wake-up in the same round')
  // The user retries and the stage completes.
  service.resetNudge(agent.session, 'plan-1')
  apply(RECORD.stageSettled, {
    planId: 'plan-1', stageId: 'a', status: 'completed', attempt: 2, route: null, stopReason: 'completed',
    delivered: ['ok'], checks: [{ text: 'ok', status: 'passed' }], leftovers: [], at: 5,
  })
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(steered.length, 2, 'the retried round is announced exactly once')
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(steered.length, 2)
})

test('an undecided Host summary keeps stage retry open and is rebuilt when the retried round ends', async () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const { service, agent, steered, apply, state, log } = makeService({
    stages: [stage('a')],
    confirmed: [stage('a')],
    runs: { a: 'failed' },
  })
  const retries = []
  service.scheduler.retry = (...args) => retries.push(args)
  service.nudgeSummary(agent, 'plan-1')
  assert.deepEqual([state().summary.source, state().summary.callId, state().summary.checks.passed], ['host', 'host:plan-1:2:0', 0])
  assert.match(steered.at(-1).content[0].text, /"notPassed":\[\{"point":"A1","text":"ok","status":"failed","reported":false\}\]/)
  assert.equal((await service.stageAction(agent, 'plan-1', 'a', 'retry', null)).status, 'accepted', 'not refused as roundDone')
  assert.equal(retries.length, 1)
  assert.equal(log.at(-1).type, RECORD.nudgeRound)
  assert.equal(state().summary, null, 'the stale Host summary is dropped for the new round')
  apply(RECORD.stageSettled, {
    planId: 'plan-1', stageId: 'a', status: 'completed', attempt: 2, route: null, stopReason: 'completed',
    delivered: ['ok'], checks: [{ index: 1, text: 'ok', status: 'passed' }], leftovers: [], at: 5,
  })
  service.nudgeSummary(agent, 'plan-1')
  assert.deepEqual([state().summary.source, state().summary.callId, state().summary.checks.passed], ['host', 'host:plan-1:2:1', 1])
  assert.equal(steered.length, 2)
  // /forge wake still works while the Host summary waits for its decision.
  assert.equal((await service.wakeSummary(agent, 'plan-1')).status, 'accepted')
  assert.equal(steered.length, 3)
  assert.equal(state().summary.source, 'host')
  // Lead enrichment is optional: an undecided Lead summary keeps stage
  // actions open just like an undecided Host summary.
  apply(RECORD.summary, { planId: 'plan-1', callId: 'sum-1', source: 'lead', delivered: [], checks: { items: [] }, leftovers: [], at: 6 })
  assert.equal((await service.stageAction(agent, 'plan-1', 'a', 'skip', null)).reason, service.hostText(agent, 'cannotSkip'))
  assert.equal((await service.wakeSummary(agent, 'plan-1')).status, 'settled', 'no wake for an already-written Lead summary')
  // Once the user decides, the round is closed for stage actions and wake-ups.
  apply(RECORD.summaryDecision, { planId: 'plan-1', decision: 'accepted', at: 7 })
  assert.equal((await service.stageAction(agent, 'plan-1', 'a', 'skip', null)).reason, service.hostText(agent, 'roundDone'))
  assert.equal((await service.wakeSummary(agent, 'plan-1')).status, 'settled')
})

test('the Host summary is not written for an inactive, closed or unsettled plan, and a write failure is logged', () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const unsettled = makeService({ stages: [stage('a'), stage('b')], confirmed: [stage('a'), stage('b')], runs: { a: 'completed' } })
  assert.equal(unsettled.service.writeHostSummary(unsettled.agent, 'plan-1'), false)
  assert.equal(unsettled.service.writeHostSummary(unsettled.agent, 'other-plan'), false)
  const failing = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'completed' } })
  const append = failing.service.append
  failing.service.append = (session, type, data) => {
    if (type === RECORD.summary) throw new Error('log closed')
    return append.call(failing.service, session, type, data)
  }
  assert.equal(failing.service.writeHostSummary(failing.agent, 'plan-1'), false)
  assert.match(String(failing.host.logs.warn.at(-1)?.[0]), /Host summary/)
  failing.service.nudgeSummary(failing.agent, 'plan-1')
  assert.equal(failing.steered.length, 1, 'the Lead is still woken when the Host summary could not be written')
  assert.doesNotMatch(failing.steered[0].content[0].text, /Host 已按阶段报告生成/)
  const closed = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'completed' } })
  closed.apply(RECORD.planDecision, { planId: 'plan-1', kind: 'off', at: 9 })
  assert.equal(closed.service.writeHostSummary(closed.agent, 'plan-1'), false)
  const inactive = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'completed' } })
  inactive.apply(RECORD.mode, { active: false })
  assert.equal(inactive.service.writeHostSummary(inactive.agent, 'plan-1'), false)
  assert.equal(inactive.state().summary, null)
})

// ---------------------------------------------------------------------------
// Round 2, item 3: `/forge off` must also close a confirmed plan that is still
// running, and nothing may relaunch subagents once the mode is off.

test('/forge off closes a confirmed, unfinished plan and stops the scheduler', () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const stops = []
  const { service, agent, state, log } = makeService({
    stages: [stage('a'), stage('b')],
    confirmed: [stage('a'), stage('b')],
    runs: { a: 'completed' },   // b is still pending -> the plan is unfinished
  })
  service.scheduler.stop = (_agent, planId) => { stops.push(planId) }
  const outcome = service.command(agent, 'off', [])
  assert.equal(outcome.kind, 'success')
  assert.equal(state().active, false)
  assert.deepEqual(stops, ['plan-1'])
  assert.equal(state().plan.closed, true, 'the confirmed plan is closed')
  const kinds = log.filter(event => event.type === RECORD.planDecision).map(event => event.data.kind)
  assert.deepEqual(kinds, ['off'], 'one closing decision is recorded')
})

test('after /forge off neither retry nor retest can start subagents', async () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const { service, agent, launched, apply } = makeService({
    stages: [stage('a')],
    confirmed: [stage('a')],
    runs: { a: 'failed' },
  })
  const retries = []
  service.scheduler.retry = (...args) => { retries.push(args) }
  service.scheduler.launch = (...args) => { launched.push(args) }
  const before = await service.stageAction(agent, 'plan-1', 'a', 'retry', null)
  assert.equal(before.status, 'accepted', 'sanity: retry works while Forge is on')
  apply(RECORD.mode, { active: false })
  const retry = await service.stageAction(agent, 'plan-1', 'a', 'retry', null)
  assert.equal(retry.status, 'refused')
  assert.match(retry.reason, /Forge/)
  assert.equal(retries.length, 1, 'no retry was handed to the scheduler after the mode was switched off')
  apply(RECORD.summary, {
    planId: 'plan-1', callId: 'c9', delivered: [], checks: { passed: 0, total: 1, items: [] }, leftovers: [], at: 4,
  })
  const launchesBeforeRetest = launched.length
  const retest = await service.summaryDecision(agent, 'plan-1', { kind: 'retest', extraChecks: ['补测一项'] })
  assert.equal(retest.status, 'refused')
  assert.match(retest.reason, /Forge/)
  assert.equal(launched.length, launchesBeforeRetest, 'retest did not relaunch the scheduler')
})

test('retest over the item cap keeps the first checks and warns instead of refusing', async () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const { service, agent, launched, apply, state, log } = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'completed' } })
  apply(RECORD.summary, { planId: 'plan-1', callId: 'c9', delivered: [], checks: { passed: 0, total: 1, items: [] }, leftovers: [], at: 4 })
  const extraChecks = Array.from({ length: 33 }, (_, index) => `check ${index}`)
  const outcome = await service.summaryDecision(agent, 'plan-1', { kind: 'retest', extraChecks })
  assert.equal(outcome.status, 'accepted')
  assert.equal(outcome.warnings.length, 1)
  assert.match(outcome.warnings[0], /30/)
  assert.match(outcome.warnings[0], /3/)
  assert.equal(state().plan.confirmed.stages.at(-1).acceptance.length, 30)
  assert.equal(log.find(event => event.type === RECORD.summaryDecision).data.extraChecks.length, 30)
  assert.equal(launched.length, 1)
  const small = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'completed' } })
  small.apply(RECORD.summary, { planId: 'plan-1', callId: 'c9', delivered: [], checks: { passed: 0, total: 1, items: [] }, leftovers: [], at: 4 })
  const plain = await small.service.summaryDecision(small.agent, 'plan-1', { kind: 'retest', extraChecks: ['x'] })
  assert.deepEqual(plain, { status: 'accepted', kind: 'retest' }, 'no warnings key when nothing was dropped')
})

// ---------------------------------------------------------------------------
// Round 4: mode narration and Forge status/steer notices must not render as
// right-side user speech. They carry a non-user source with form 'notice';
// only the user's own `/forge <request>` text stays a user message.

test('steer messages use the forge-mode notice source and a short human summary', () => {
  const { service, agent, steered } = makeService()
  service.steer(agent, '阶段结果\n{"id":"a"}', 'Forge：2 个阶段已结束，正在生成小结')
  const notice = steered.at(-1)
  assert.equal(notice.source.kind, 'forge-mode')
  assert.equal(notice.source.form, 'notice')
  assert.equal(notice.source.summary, 'Forge：2 个阶段已结束，正在生成小结')
  assert.equal(notice.content[0].text, '阶段结果\n{"id":"a"}')
})

test('toggling Forge injects no narration notice; the command banner is the only hint', () => {
  const { service, agent, steered, injected, state } = makeService()
  const on = service.command(agent, '', [])
  assert.equal(on.kind, 'success')
  assert.equal(state().active, true)
  assert.equal(injected.length, 0, 'no narration is injected when the mode commits')
  assert.ok(steered.every(message => message.source.kind !== 'forge-mode'), 'no notice is steered for the toggle')
  const off = service.command(agent, 'off', [])
  assert.equal(off.kind, 'success')
  assert.equal(off.text, '已退出 Forge 模式，可随时重新开启。')
  assert.equal(state().active, false)
  assert.equal(injected.length, 0)
  assert.ok(steered.every(message => message.source.kind !== 'forge-mode'))
})

test('the notice summary is one line, whitespace-collapsed and capped at 120 characters', () => {
  const { service, agent, steered } = makeService()
  const long = 'x'.repeat(300)
  service.steer(agent, long)
  const notice = steered.at(-1)
  assert.equal(notice.source.summary, `${'x'.repeat(119)}…`)
  assert.equal(notice.content[0].text, long, 'the model still sees the full text')
  service.steer(agent, '第一行\n  第二行\t三')
  assert.equal(steered.at(-1).source.summary, '第一行 第二行 三')
})

test('/forge <request> keeps the user text as a real user message', () => {
  const { service, agent, steered } = makeService()
  const outcome = service.command(agent, '给购物车加优惠券', [])
  assert.equal(outcome.kind, 'success')
  const userMessage = steered.find(message => message.source.kind === 'user')
  assert.ok(userMessage, 'the request is steered as a user message')
  assert.equal(userMessage.content.at(-1).text, '给购物车加优惠券')
  assert.ok(steered.every(message => message.source.kind !== 'user' || message === userMessage), 'no other user-sourced message')
})

function titleStub(initial, sourceKind = 'fallback') {
  const calls = []
  let current = initial
  return {
    calls,
    get: () => current === undefined ? undefined : { title: current, source: { kind: sourceKind } },
    rename: (session, title) => {
      calls.push([session.id, title])
      current = title
      return { title }
    },
  }
}

test('the first real requirement replaces a legacy Forge-marked session title', () => {
  const titles = titleStub('[Forge] 用户已开启 Forge 模式。')
  const { service, agent } = makeService({}, { healthDeps: { sessionTitle: titles } })
  service.command(agent, '给购物车加优惠券', [])
  assert.deepEqual(titles.calls, [['s1', '给购物车加优惠券']])
})

test('a user-pinned title and a missing title are left to DSH', () => {
  const pinned = titleStub('[Forge] 用户已开启 Forge 模式。', 'user')
  const missing = titleStub(undefined)
  for (const titles of [pinned, missing]) {
    const { service, agent } = makeService({}, { healthDeps: { sessionTitle: titles } })
    service.command(agent, '给购物车加优惠券', [])
    assert.deepEqual(titles.calls, [])
  }
})

test('a real user message repairs a legacy Forge title; a Forge notice does not', () => {
  const titles = titleStub('[Forge] 用户已开启 Forge 模式。')
  const { service, session } = makeService({}, { healthDeps: { sessionTitle: titles } })
  service.observeUserMessageForTitle(session, {
    type: 'user/message',
    data: { source: { kind: 'forge-mode' }, content: [{ type: 'text', text: '内部通知' }] },
  })
  assert.deepEqual(titles.calls, [])
  service.observeUserMessageForTitle(session, {
    type: 'user/message',
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: '实现购物车' }] },
  })
  assert.deepEqual(titles.calls, [['s1', '实现购物车']])
})

test('a session-title service that throws never breaks the command', () => {
  const titles = {
    get: () => { throw new Error('not live') },
    rename: () => { throw new Error('unreachable') },
  }
  const { service, agent, host } = makeService({}, { healthDeps: { sessionTitle: titles } })
  assert.equal(service.command(agent, '给购物车加优惠券', []).kind, 'success')
  assert.match(String(host.logs.warn.at(-1)?.[0]), /session title repair failed/)
})

// ---------------------------------------------------------------------------
// Round 6 (B4 regression): the all-settled notice must survive a nudge that
// sees a not-yet-terminal state, a failed delivery, and a restart.

test('a plan whose last settle is not folded yet is nudged once it becomes terminal', () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const { service, agent, steered, apply, state } = makeService({
    stages: [stage('a'), stage('b')],
    confirmed: [stage('a'), stage('b')],
    runs: { a: 'completed' },   // b has no run yet: the drain may finish before it is folded
  })
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(steered.length, 0, 'a not-yet-terminal plan is left alone')
  apply(RECORD.stageSettled, {
    planId: 'plan-1', stageId: 'b', status: 'failed', attempt: 1, route: null, stopReason: 'error',
    delivered: [], checks: [], leftovers: [], diagnostic: 'boom', at: 7,
  })
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(steered.length, 1, 'the terminal plan is nudged')
  assert.equal(steered[0].source.kind, 'forge-mode')
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(steered.length, 1, 'the same round is not nudged twice')
  assert.ok(state().nudged && Object.keys(state().nudged).length === 1, 'the delivery is recorded durably')
})

test('a failed delivery is not counted and is retried until it succeeds', async () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const { service, agent, state } = makeService({
    stages: [stage('a')],
    confirmed: [stage('a')],
    runs: { a: 'completed' },
  })
  let attempts = 0
  const sent = []
  service.steer = (_agent, text) => {
    attempts += 1
    if (attempts < 3) return false
    sent.push(text)
    return true
  }
  service.nudgeRetryDelays = [5, 5, 5]
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(sent.length, 0, 'nothing is sent while delivery fails')
  assert.equal(state().nudged && Object.keys(state().nudged).length, 0, 'a failed delivery is not counted')
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(attempts, 3, 'the notice is retried')
  assert.equal(sent.length, 1, 'exactly one delivery succeeds')
  service.nudgeSummary(agent, 'plan-1')
  assert.equal(attempts, 3, 'after success no further retry runs')
})

test('resume nudges an all-terminal plan without a summary exactly once', () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  // The restored log already contains both settles; nothing runs in memory.
  const harness = makeService({
    stages: [stage('a'), stage('b')],
    confirmed: [stage('a'), stage('b')],
    runs: { a: 'completed' },
  })
  harness.apply(RECORD.stageSettled, {
    planId: 'plan-1', stageId: 'b', status: 'failed', attempt: 1, route: null, stopReason: 'error',
    delivered: [], checks: [], leftovers: [], diagnostic: 'boom', at: 7,
  })
  harness.service.resumeNudge(harness.agent)
  assert.equal(harness.steered.length, 1, 'the restored all-terminal plan is nudged once')
  assert.equal(harness.state().summary.source, 'host', 'a restored all-terminal plan without a summary gets its Host summary')
  harness.service.resumeNudge(harness.agent)
  assert.equal(harness.steered.length, 1, 'a second resume (restart) does not repeat it (durable key)')
  assert.equal(Object.keys(harness.state().nudged).length, 1)
})

test('resume redelivers once when the notice was delivered but the summary never came', () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const harness = makeService({
    stages: [stage('a'), stage('b')],
    confirmed: [stage('a'), stage('b')],
    runs: { a: 'completed' },
  })
  harness.apply(RECORD.stageSettled, {
    planId: 'plan-1', stageId: 'b', status: 'failed', attempt: 1, route: null, stopReason: 'error',
    delivered: [], checks: [], leftovers: [], diagnostic: 'boom', at: 7,
  })
  // Round 0 was delivered (nudged recorded) but the process was killed before
  // the Lead produced the summary — exactly the killed-mid-window state.
  harness.apply(RECORD.nudged, { planId: 'plan-1', revision: harness.state().plan.revision, round: 0, at: 8 })
  harness.service.resumeNudge(harness.agent)
  assert.equal(harness.steered.length, 1, 'the unconsumed notice is redelivered once on resume')
  assert.equal(harness.state().nudgeRounds['plan-1'], 1, 'a fresh round backs the redelivery')
  // The redelivery itself is recorded under the new round key.
  assert.equal(Object.keys(harness.state().nudged).length, 2, 'the redelivery is recorded under a fresh round key')
  // Reopening the session again in the same process does not repeat it.
  harness.service.resumeNudge(harness.agent)
  assert.equal(harness.steered.length, 1, 'a further resume in the same process stays quiet')
})


async function invokeHttp(service, { peer, method = 'POST', url = '/dsh-forge/config', headers = {}, body = '{}' } = {}) {
  const req = Readable.from([Buffer.from(body)])
  Object.assign(req, { method, url, headers: { host: '127.0.0.1:9289', 'content-type': 'application/json', ...headers }, socket: { remoteAddress: '127.0.0.1' } })
  const res = { status: 0, body: '', writeHead(status) { this.status = status }, end(body = '') { this.body = body } }
  await service.handleHttp(req, res, peer)
  return { status: res.status, body: res.body ? JSON.parse(res.body) : null }
}

test('HTTP fallback uses Host Connection identity for every route and never bootstraps a public token', async () => {
  let writes = 0
  let admissions = 0
  const service = makeService().service
  service.updateConfig = () => { writes++; return { enabled: false } }
  service.ctx.get = name => name === 'connection' ? { requestRejection(req) {
    admissions++
    if (req.headers.host !== '127.0.0.1:9289' || (req.headers.origin && req.headers.origin !== 'http://127.0.0.1:9289')) return 403
    return req.headers.authorization === 'Bearer test-identity' ? undefined : 401
  } } : undefined
  assert.equal((await invokeHttp(service)).status, 401)
  assert.equal((await invokeHttp(service, { headers: { authorization: 'Bearer test-identity', origin: 'https://attacker.invalid' } })).status, 403)
  assert.equal((await invokeHttp(service, { headers: { authorization: 'Bearer test-identity', host: 'rebound.invalid' } })).status, 403)
  assert.equal((await invokeHttp(service, { headers: { authorization: 'Bearer test-identity', origin: 'null' } })).status, 403)
  assert.equal((await invokeHttp(service, { headers: { authorization: 'Bearer test-identity', 'content-type': 'text/plain' } })).status, 415)
  for (const url of ['/dsh-forge/health', '/dsh-forge/config']) assert.equal((await invokeHttp(service, { method: 'GET', url })).status, 401)
  assert.equal(writes, 0)
  const allowed = await invokeHttp(service, { headers: { authorization: 'Bearer test-identity', origin: 'http://127.0.0.1:9289' } })
  assert.equal(allowed.status, 200)
  assert.equal(writes, 1)
  assert.equal(admissions, 8)
  const health = await invokeHttp(service, { method: 'GET', url: '/dsh-forge/health', headers: { authorization: 'Bearer test-identity' } })
  assert.equal(health.status, 200)
  assert.ok(!JSON.stringify(health.body).includes('test-identity'))
  assert.ok(!Object.keys(health.body).some(key => /token|secret/i.test(key)))
})

test('DSH 0.3 HTTP requests require a live owner peer supplied by the web server', async () => {
  const service = makeService().service
  service.ctx.get = name => name === 'connection' ? { admit: () => assert.fail('already admitted by webServer') } : undefined
  const request = { method: 'GET', url: '/dsh-forge/health' }
  const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  for (const peer of [undefined, {}, { principal: { kind: 'guest' } }, { ...owner, signal: AbortSignal.abort() }]) {
    assert.equal((await invokeHttp(service, { ...request, peer })).status, 403)
  }
  const result = await invokeHttp(service, { ...request, peer: owner })
  assert.equal(result.status, 200)
  assert.equal(result.body.capabilities.authenticatedHttp, true)
})

test('HTTP authentication fails closed when Connection is unavailable or throws', async () => {
  const { service } = makeService()
  assert.equal((await invokeHttp(service, { method: 'GET', url: '/dsh-forge/health' })).status, 503)
  service.ctx.get = () => ({ requestRejection() { throw new Error('test auth failure') } })
  assert.equal((await invokeHttp(service)).status, 503)
})

test('exhausted summary notification is durable visible and manually recoverable without automatic spam', async () => {
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: null }
  const h = makeService({ stages: [stage], confirmed: [stage], runs: { a: 'completed' } })
  // No actionable Host summary (writing it failed): this wake really is the
  // only way to get a summary, so exhaustion stays visible.
  h.service.writeHostSummary = () => false
  let attempts = 0
  h.service.steer = () => { attempts++; return false }
  h.service.nudgeSummary(h.agent, 'plan-1')
  assert.equal(attempts, 1)
  assert.match(h.state().nudgeFailure.reason, /wake/)
  const restored = forgeProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(h.state())))
  assert.equal(forgeProjectionDefinition.wire.view(restored).nudgeFailure.planId, 'plan-1')
  h.service.nudgeSummary(h.agent, 'plan-1')
  h.service.resumeNudge(h.agent)
  assert.equal(attempts, 1, 'exhaustion survives normal resume without another automatic send')
  assert.equal(h.log.filter(event => event.type === RECORD.nudgeExhausted).length, 1)
  h.service.steer = () => { attempts++; return true }
  assert.equal((await h.service.wakeSummary(h.agent, 'plan-1')).status, 'accepted')
  assert.equal(attempts, 2)
  assert.equal(h.state().nudgeFailure, null)
  assert.equal(h.state().nudgeRounds['plan-1'], 1)
  assert.equal((await h.service.wakeSummary(h.agent, 'wrong-plan')).status, 'settled')
})

test('a failed optional Lead wake after the Host summary is not a blocking failure', async () => {
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: null }
  const h = makeService({ stages: [stage], confirmed: [stage], runs: { a: 'completed' } })
  let attempts = 0
  h.service.steer = () => { attempts++; return false }
  h.service.nudgeSummary(h.agent, 'plan-1')
  assert.equal(h.state().summary.source, 'host', 'the summary is already written and actionable')
  assert.equal(h.state().nudgeFailure, null, 'the optional enrichment failure is not shown as a blocker')
  assert.equal(h.log.filter(event => event.type === RECORD.nudgeExhausted).length, 0)
  // /forge wake still rebuilds and re-sends the optional notice on demand.
  h.service.steer = () => { attempts++; return true }
  assert.equal((await h.service.wakeSummary(h.agent, 'plan-1')).status, 'accepted')
  assert.equal(attempts, 2)
  assert.equal(h.state().summary.source, 'host')
  assert.equal(h.state().summary.callId, 'host:plan-1:2:1')
})

test('the no-Client summary text shows A labels, reasons, extras and commentary', () => {
  const h = makeService()
  h.service.hello('en')
  const summary = {
    checks: { passed: 1, total: 2, items: [
      { stageId: 'a', index: 1, text: 'a1', status: 'passed', evidence: 'npm test' },
      { stageId: 'a', index: 2, text: 'a2', status: 'failed', source: 'lead', reason: 'manual repro' },
    ] },
    extraChecks: { passed: 0, total: 1, items: [{ stageId: '', text: 'global check', status: 'failed', source: 'lead' }] },
    commentary: 'Overall fine',
    leftovers: ['docs later'],
  }
  const text = h.service.summaryMarkdown(summary, h.agent)
  for (const expected of [
    'Checks: 1/2 passed',
    '- A1 [passed] a1 (evidence: npm test)',
    '- A2 [failed] a2 (reason: manual repro)',
    'Additional checks: 0/1 passed',
    '- [failed] global check',
    'Commentary:',
    'Overall fine',
    'Remaining items:',
    '- docs later',
  ]) assert.ok(text.includes(expected), expected)
})

test('text fallback questions are withdrawn when the Client returns or a plan decision arrives', async () => {
  const h = makeService()
  let signal
  let started
  const ready = new Promise(resolve => { started = resolve })
  h.service.ctx.get = name => name === 'userQuestions' ? { ask(spec) {
    signal = spec.signal
    started()
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'ASK_CANCELLED' })), { once: true }))
  } } : undefined
  h.apply(RECORD.mode, { active: true })
  h.apply(RECORD.planProposed, { planId: 'p', callId: 'c', goal: 'g', acceptance: [], stages: [h.stage('a')], proposedAt: 1 })
  const pending = h.service.askStages(h.agent, 'p')
  await ready
  assert.equal(signal.aborted, false)
  h.service.hello('en', 's1')
  assert.equal(signal.aborted, true)
  await pending
  h.service.clientSeen.delete('s1')
  h.service.clientSeenAt = 0
  const pending2 = h.service.askStages(h.agent, 'p')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(signal.aborted, false)
  h.service.observeSessionEvent(h.session, { type: RECORD.planDecision, data: { planId: 'p' } })
  assert.equal(signal.aborted, true)
  await pending2
})

test('help status doctor and explicit Host language are read-only and use matching locale dictionaries', async () => {
  const { hostDictionaries } = await import('../lib/host-locale.js')
  assert.deepEqual(Object.keys(hostDictionaries.zh).sort(), Object.keys(hostDictionaries.en).sort())
  const h = makeService()
  h.agent.options.locale = 'en-US'
  assert.match(h.service.command(h.agent, 'help', []).text, /\/forge status/)
  assert.equal(h.state().active, false)
  const status = h.service.command(h.agent, 'status', []).text
  assert.match(status, /^Forge: off/)
  assert.match(status, /No plan is active/)
  const doctor = JSON.parse(h.service.command(h.agent, 'doctor --json', []).text)
  assert.equal(doctor.capabilities.authenticatedHttp, false)
  assert.equal(doctor.retryPolicy.automaticRetryLimit, 2)
  assert.ok(doctor.warnings.length > 0)
  assert.deepEqual(doctor.leases, [])
  const readable = h.service.command(h.agent, 'doctor', []).text
  assert.match(readable, /Forge doctor/)
  assert.match(readable, /✓ projection/)
  assert.match(readable, /✗ commands/)
  assert.equal(h.service.command(h.agent, '', []).kind, 'success')
  assert.equal(h.steered.length, 0)
  assert.equal(h.service.hello('en').presenceIntervalMs, 45000)
  assert.match(h.service.hostText(null, 'liveRoot'), /online root chat/)
  assert.equal(h.service.command({ ...h.agent, session: { ...h.session, header: { origin: 'subagent' } } }, '', []).text.includes('root chat'), true)
})

test('manual retry honors the shared total attempt budget including automatic attempts', async () => {
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: routeA, expectedRoute: routeA }
  const h = makeService({ stages: [stage], confirmed: [stage] })
  const retries = []
  h.service.scheduler.retry = (...args) => retries.push(args)
  h.apply(RECORD.stageSettled, { planId: 'plan-1', stageId: 'a', status: 'failed', attempt: 3, route: routeA, autoRetries: 2, checks: [], delivered: [], leftovers: [], at: 5 })
  assert.equal((await h.service.stageAction(h.agent, 'plan-1', 'a', 'retry', routeA)).status, 'refused')
  assert.equal(retries.length, 0)
  h.service.store.get = () => ({ maxRetries: 5, enabled: true })
  assert.equal((await h.service.stageAction(h.agent, 'plan-1', 'a', 'retry', routeA)).status, 'accepted')
  assert.equal(retries[0][4], 4)
})

test('configuration persistence failures are returned immediately after the update', () => {
  const h = makeService(); let error = null; let flushed = false
  h.service.store = { file: '/config.json', get: () => ({}), getError: () => error, update() {}, flush() { flushed = true; error = 'disk full'; return false } }
  assert.equal(h.service.updateConfig({ enabled: false }).configError, 'disk full')
  assert.equal(flushed, true)
})

test('deferred artifact results preserve the active plan and clear a visible write error on recovery', () => {
  const h = makeService({ stages: [{ id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [] }] })
  h.service.recordArtifactResult(h.session, 'plan-1', { ok: false, directory: 'docs/forge-runs/p1', error: 'snapshot failed' })
  assert.equal(h.state().artifacts.error, 'snapshot failed')
  h.service.recordArtifactResult(h.session, 'stale-plan', { ok: true, directory: 'wrong' })
  assert.equal(h.state().artifacts.error, 'snapshot failed')
  h.service.recordArtifactResult(h.session, 'plan-1', { ok: true, directory: 'docs/forge-runs/p1' })
  assert.equal(h.state().artifacts.error, '')
})

test('shutdown awaits the captured final event before flushing and allows no later exports', async () => {
  const h = makeService({ stages: [{ id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [] }] })
  const order = []; let resolveWrite
  const written = new Promise(resolve => { resolveWrite = resolve })
  h.service.scheduler.abortAll = () => order.push('abort')
  h.service.store.close = () => { order.push('close'); return true }
  h.service.artifactStore = { async writeSnapshot(input) { order.push(input.event.type); await written; order.push('written'); return { ok: true, directory: 'docs/forge-runs/p1' } }, async flush() { order.push('flush'); return [{ ok: true }] } }
  h.service.exportArtifacts(h.session, { type: RECORD.mode, data: { active: false } })
  const shutdown = h.service.shutdown()
  await Promise.resolve()
  assert.deepEqual(order, ['abort', RECORD.mode])
  assert.equal(h.service.exportTasks.size, 1)
  h.service.exportArtifacts(h.session, { type: 'after-shutdown', data: {} })
  resolveWrite()
  await shutdown
  assert.deepEqual(order, ['abort', RECORD.mode, 'written', 'flush', 'close'])
  assert.equal(h.service.exportTasks.size, 0)
})

test('manual export replays only the current plan through official sessionQuery and calls no model', async () => {
  const h = makeService({ stages: [{ id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [] }] })
  h.service.clientLocale = 'en'; const seen = []; let reads = 0
  h.service.ctx.get = name => name === 'sessionQuery' ? { async readSession(id) { assert.equal(id, 's1'); reads++; return { events: [...h.log] } } } : undefined
  h.service.artifactStore = { async writeSnapshot(input) { seen.push(input); return { ok: true, directory: 'docs/forge-runs/plan-1' } }, async flush() { return [] } }
  const result = await h.service.command(h.agent, 'export')
  assert.equal(result.kind, 'success'); assert.match(result.text, /Replayed 1 Forge/)
  assert.equal(reads, 1); assert.equal(seen.length, 2)
  assert.equal(seen[0].event.type, RECORD.planProposed)
  assert.equal(seen[1].event, undefined)
  assert.equal(h.launched.length, 0); assert.equal(h.steered.length, 0)
})

test('manual export states the limited snapshot-only recovery when history is unavailable', async () => {
  const h = makeService({ stages: [{ id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [] }] })
  h.service.clientLocale = 'en'; let snapshots = 0
  h.service.artifactStore = { async writeSnapshot() { snapshots++; return { ok: true, directory: 'docs/forge-runs/plan-1' } }, async flush() { return [] } }
  const result = await h.service.command(h.agent, 'export')
  assert.equal(result.kind, 'success'); assert.match(result.text, /missing earlier events and attempt reports were not rebuilt/)
  assert.equal(snapshots, 1)
})

/* ------------------------------------------------- W3-A reliability */

test('route checks tell an unavailable check from a mismatch and cache only verified routes', async () => {
  const h = makeService()
  const unavailable = await h.service.checkStageRoute(h.agent, { expectedRoute: routeA }, null)
  assert.equal(unavailable.ok, false)
  assert.equal(unavailable.kind, 'unavailable', 'no llm service')
  let calls = 0
  let answer = async () => routeA
  const signals = []
  h.service.ctx.get = () => ({ resolveCallConfig: async (route, signal) => { calls += 1; signals.push(signal); return answer(route) } })
  assert.deepEqual(await h.service.checkStageRoute(h.agent, { expectedRoute: routeA }, null), { ok: true, expectedRoute: routeA, actualRoute: routeA })
  assert.ok(signals[0] instanceof AbortSignal)
  assert.equal((await h.service.checkStageRoute(h.agent, { expectedRoute: routeA }, null)).ok, true)
  assert.equal(calls, 1, 'a verified route is served from the cache')
  h.service.routeCache.clear()
  answer = async () => { throw new Error('llm timed out') }
  const failed = await h.service.checkStageRoute(h.agent, { expectedRoute: routeA }, null)
  assert.deepEqual([failed.ok, failed.kind, failed.reason], [false, 'unavailable', 'llm timed out'])
  answer = async () => routeB
  for (let index = 0; index < 2; index += 1) {
    const mismatch = await h.service.checkStageRoute(h.agent, { expectedRoute: routeA }, null)
    assert.deepEqual([mismatch.ok, mismatch.kind], [false, 'mismatch'])
  }
  assert.equal(calls, 4, 'failures and mismatches are always re-resolved')
  assert.equal((await h.service.checkStageRoute(h.agent, {}, null)).kind, 'mismatch', 'a missing expected route needs the user')
})

test('a stage still being restarted blocks the all-settled wake-up and the summary tool', async () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const h = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'failed' } })
  let busy = true
  h.service.scheduler.anyBusy = (session, ids) => { assert.deepEqual(ids, ['a']); return busy }
  h.service.nudgeSummary(h.agent, 'plan-1')
  assert.equal(h.steered.length, 0)
  await assert.rejects(h.service.reportSummary({ delivered: [], checks: [], leftovers: [] }, { agent: h.agent, callId: 'sum' }), /unsettled|未|not/i)
  assert.equal(h.state().summary, null)
  busy = false
  h.service.nudgeSummary(h.agent, 'plan-1')
  assert.equal(h.steered.length, 1)
})

test('stop leaves a durable marker on the plan; a retry clears it', async () => {
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: routeA, expectedRoute: routeA }
  const h = makeService({ stages: [stage], confirmed: [stage], runs: { a: 'failed' } })
  const stops = []
  h.service.scheduler.stop = (...args) => stops.push(args)
  assert.equal((await h.service.stageAction(h.agent, 'plan-1', '*', 'stop')).status, 'accepted')
  assert.equal(stops.length, 1)
  assert.deepEqual(h.log.at(-1).data, { planId: 'plan-1', stageId: '*', action: 'stop', route: null, at: h.log.at(-1).data.at })
  assert.equal(h.state().plan.stopped, true)
  assert.equal((await h.service.stageAction(h.agent, 'plan-1', 'a', 'retry', routeA)).status, 'accepted')
  assert.equal(h.state().plan.stopped, undefined)
  assert.equal(h.state().runs.a.status, 'pending', 'the retry is visible before its start')
})

test('write leases are listed and force-released only with an explicit confirmation', async () => {
  const h = makeService()
  const holder = createAgent('holder')
  const lease = { sessionId: 'holder', planId: 'plan-9', stageId: 'w', writeScope: 'src/**', heldSince: 1, heldMs: 5, running: true, stopped: true }
  const released = []
  h.service.scheduler.heldLeases = () => [lease]
  h.service.scheduler.forceReleaseLease = (planId, stageId) => {
    released.push([planId, stageId])
    return stageId === 'w' ? { ...lease, agent: holder } : null
  }
  assert.deepEqual(h.service.writeLeases(), { leases: [lease] })
  assert.equal((await h.service.releaseLease(h.agent, 'plan-9', 'w', false)).status, 'refused')
  assert.equal((await h.service.releaseLease(h.agent, 'plan-9', 'w')).status, 'refused')
  assert.equal((await h.service.releaseLease(h.agent, '', 'w', true)).status, 'refused')
  assert.equal(released.length, 0, 'nothing is released without confirmation')
  assert.equal((await h.service.releaseLease(h.agent, 'plan-9', 'gone', true)).status, 'settled')
  assert.deepEqual(await h.service.releaseLease(h.agent, 'plan-9', 'w', true), { status: 'accepted', kind: 'release-lease' })
  assert.deepEqual(released, [['plan-9', 'gone'], ['plan-9', 'w']])
  const audit = holder.session.log.at(-1)
  assert.equal(audit.type, RECORD.stageAction)
  assert.equal(audit.data.action, 'release-lease')
  assert.equal(audit.data.stageId, 'w')
  h.service.ctx.agents.get = () => undefined
  assert.equal((await h.service.releaseLease(h.agent, 'plan-9', 'w', true)).status, 'refused', 'only a live root session may release')
})

/* ------------------------------------------------- W3-A review fixes */

test('a deterministic route error pauses for the user as a mismatch; transport failures stay unavailable', async () => {
  const h = makeService()
  let error
  h.service.ctx.get = () => ({ resolveCallConfig: async () => { throw error } })
  for (const code of ['UNSUPPORTED_REASONING_EFFORT', 'NO_ADAPTER', 'INVALID_MODEL_INFO']) {
    error = Object.assign(new Error(`bad route ${code}`), { code })
    const result = await h.service.checkStageRoute(h.agent, { expectedRoute: { ...routeA, reasoningEffort: 'max' } }, null)
    assert.deepEqual([result.ok, result.kind, result.reason, result.actualRoute], [false, 'mismatch', `bad route ${code}`, null])
  }
  error = Object.assign(new Error('wrapped'), { cause: { code: 'NO_ADAPTER' } })
  assert.equal((await h.service.checkStageRoute(h.agent, { expectedRoute: routeA }, null)).kind, 'mismatch')
  for (const transient of [
    Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError', code: 23 }),
    Object.assign(new Error('aborted'), { name: 'AbortError', code: 'NO_ADAPTER' }),
    Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    new Error('no code'),
  ]) {
    error = transient
    assert.equal((await h.service.checkStageRoute(h.agent, { expectedRoute: routeA }, null)).kind, 'unavailable', transient.message)
  }
})

test('a verified route is cached for ROUTE_CACHE_TTL_MS and each check waits ROUTE_CHECK_TIMEOUT_MS at most', async t => {
  const { ROUTE_CACHE_TTL_MS, ROUTE_CHECK_TIMEOUT_MS } = await import('../lib/host/model-guard.js')
  assert.equal(ROUTE_CACHE_TTL_MS, 30_000)
  assert.equal(ROUTE_CHECK_TIMEOUT_MS, 5_000)
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const timeouts = []
  t.mock.method(AbortSignal, 'timeout', ms => { timeouts.push(ms); return new AbortController().signal })
  const h = makeService()
  let calls = 0
  h.service.ctx.get = () => ({ resolveCallConfig: async () => { calls += 1; return routeA } })
  const check = () => h.service.checkStageRoute(h.agent, { expectedRoute: routeA }, null)
  assert.equal((await check()).ok, true)
  t.mock.timers.tick(ROUTE_CACHE_TTL_MS - 1)
  assert.equal((await check()).ok, true)
  assert.equal(calls, 1, 'served from the cache before the TTL ends')
  t.mock.timers.tick(1)
  assert.equal((await check()).ok, true)
  assert.equal(calls, 2, 're-resolved once the TTL ended')
  assert.deepEqual(timeouts, [ROUTE_CHECK_TIMEOUT_MS, ROUTE_CHECK_TIMEOUT_MS])
})

test('a lease release passes a localized diagnostic for the stopped holder attempt', async () => {
  const h = makeService()
  const holder = createAgent('holder')
  const seen = []
  h.service.scheduler.forceReleaseLease = (planId, stageId, options) => { seen.push(options); return { planId, stageId, agent: holder } }
  assert.equal((await h.service.releaseLease(h.agent, 'plan-9', 'w', true)).status, 'accepted')
  assert.deepEqual(seen, [{ diagnostic: h.service.hostText(h.agent, 'leaseReleased') }])
  assert.match(seen[0].diagnostic, /force-released|强制释放/)
})

test('/forge wake reports a stage still being restarted instead of a silent no-op', async () => {
  const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const h = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'failed' } })
  h.service.scheduler.anyBusy = () => true
  const outcome = await h.service.wakeSummary(h.agent, 'plan-1')
  assert.deepEqual(outcome, { status: 'settled', reason: h.service.hostText(h.agent, 'starting') })
  assert.equal(h.steered.length, 0)
  h.service.scheduler.anyBusy = () => false
  assert.equal((await h.service.wakeSummary(h.agent, 'plan-1')).status, 'accepted')
})

// ---------------------------------------------------------------------------
// W4-A: commands, readable diagnostics and state-driven text fallbacks.

test('/forge status is readable, help lists commands and doctor lists held leases', () => {
  const stage = id => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const fixture = makeService({ stages: [stage('a'), stage('b')], confirmed: [stage('a'), stage('b')], runs: { a: 'failed' } })
  fixture.service.scheduler.heldLeases = () => [{
    sessionId: 's1', planId: 'plan-1', stageId: 'a', writeScope: 'src/a.js',
    heldSince: 1, heldMs: 4200, running: true, stopped: false,
  }]
  const status = fixture.service.command(fixture.agent, 'status', []).text
  assert.match(status, /计划《g》/)
  assert.match(status, /0\/2 完成/)
  assert.match(status, /1 个失败/)
  assert.match(status, /下一步：/)
  const doctor = fixture.service.command(fixture.agent, 'doctor', []).text
  assert.match(doctor, /✓ 投影/)
  assert.match(doctor, /✗ 命令/)
  assert.match(doctor, /持有的写入租约/)
  assert.match(doctor, /plan-1 \/ a · 已持有 4 秒（运行中）/)
  assert.match(doctor, /\/forge doctor --json/)
  const raw = JSON.parse(fixture.service.command(fixture.agent, 'doctor --json', []).text)
  assert.equal(raw.leases[0].stageId, 'a')
  const help = fixture.service.command(fixture.agent, 'help', []).text
  assert.ok(help.split('\n').length > 10, 'one command per line')
  assert.match(help, /\/forge queue/)
  assert.match(help, /示例：/)
  assert.equal(fixture.service.hostText(null, 'commandHint'), '[需求 | off | status | doctor | help]')
  const proposed = makeService({ stages: [stage('a')] })
  assert.match(proposed.service.command(proposed.agent, 'status', []).text, /1 个阶段待确认/)
})

test('a request during a running plan reports progress, queues durably, and starts after acceptance', async () => {
  const stage = id => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const h = makeService({ stages: [stage('a'), stage('b')], confirmed: [stage('a'), stage('b')], runs: { a: 'completed' } })
  h.apply(RECORD.stageStarted, {
    planId: 'plan-1', stageId: 'b', attempt: 1, route: null, expectedRoute: null, actualRoute: null, autoRetries: 0, at: 4,
  })
  const reply = h.service.command(h.agent, '加导出', [])
  assert.equal(reply.kind, 'success')
  assert.match(reply.text, /计划《g》进行中 1\/2/)
  assert.match(reply.text, /\/forge queue/)
  assert.match(reply.text, /\/forge replan/)
  assert.equal(h.steered.filter(message => message.source.kind === 'user').length, 0)
  assert.equal(h.service.pendingRequests.get('s1').message, '加导出')
  assert.equal(h.service.command(h.agent, 'queue', []).kind, 'success')
  assert.equal(h.state().queuedRequest.message, '加导出')
  assert.equal(h.service.pendingRequests.has('s1'), false)
  h.apply(RECORD.summary, { planId: 'plan-1', callId: 'sum', delivered: [], checks: { items: [] }, leftovers: [], at: 5 })
  const accepted = await h.service.summaryDecision(h.agent, 'plan-1', { kind: 'accepted' })
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.delivered, true)
  const user = h.steered.filter(message => message.source.kind === 'user')
  assert.equal(user.length, 1)
  assert.equal(user[0].content.at(-1).text, '加导出')
  assert.equal(h.state().queuedRequest, null)
})

test('a request while a summary is pending asks for accept-and-start and /forge accept starts it', async () => {
  const stage = id => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const h = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'completed' } })
  h.apply(RECORD.summary, { planId: 'plan-1', callId: 'sum', delivered: [], checks: { items: [] }, leftovers: [], at: 4 })
  const reply = h.service.command(h.agent, '新需求', [])
  assert.match(reply.text, /上一轮小结尚未处理/)
  assert.match(reply.text, /\/forge accept/)
  assert.equal(h.steered.filter(message => message.source.kind === 'user').length, 0)
  const accepted = await h.service.command(h.agent, 'accept', [])
  assert.equal(accepted.kind, 'success')
  assert.equal(h.state().decided.decision, 'accepted')
  assert.equal(h.steered.filter(message => message.source.kind === 'user').at(-1).content.at(-1).text, '新需求')
})

test('round actions do not silently discard attachments or stop the running plan', async () => {
  const stage = { id: 'a', title: 'A', description: 'do a', acceptance: ['ok'], dependencies: [], selected: true, route: null }
  const h = makeService({ stages: [stage], confirmed: [stage] })
  const attachment = { type: 'text', text: 'supporting material' }
  h.service.command(h.agent, 'new requirement', [attachment])
  for (const command of ['queue', 'replan']) {
    const result = await h.service.command(h.agent, command, [])
    assert.equal(result.kind, 'error')
    assert.equal(result.text, h.service.hostText(h.agent, 'cmdRoundAttachments'))
  }
  assert.equal(h.state().queuedRequest, null)
  assert.notEqual(h.state().plan.stopped, true)
  assert.deepEqual(h.service.pendingRequests.get('s1').attachments, [attachment])
  assert.equal(h.service.command(h.agent, 'queue text only', []).kind, 'success')
  assert.equal(h.state().queuedRequest.message, 'text only')
})

test('replanning from the card requires nonblank feedback before closing the plan', async () => {
  const h = makeService({ stages: [{ id: 'a', title: 'A', description: 'do a', acceptance: ['ok'] }] })
  const result = await h.service.decide(h.agent, 'plan-1', { kind: 'replan', feedback: '  ' })
  assert.equal(result.status, 'refused')
  assert.equal(h.state().plan.closed, false)
})

test('/forge replan stops the current plan and records the request as replan feedback', async () => {
  const stage = id => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const h = makeService({ stages: [stage('a')], confirmed: [stage('a')] })
  h.service.command(h.agent, '改成增量导出', [])
  const result = await h.service.command(h.agent, 'replan', [])
  assert.equal(result.kind, 'success')
  assert.equal(h.state().plan.stopped, true)
  assert.equal(h.state().plan.lastDecision.kind, 'replan')
  assert.equal(h.state().plan.lastDecision.feedback, '改成增量导出')
})

test('the summary text fallback asks again when retest or rework has no note', async () => {
  const stage = id => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const h = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'completed' } })
  h.apply(RECORD.summary, { planId: 'plan-1', callId: 'sum', delivered: [], checks: { items: [] }, leftovers: [], at: 4 })
  const asks = []
  h.service.ctx.get = name => name === 'userQuestions' ? {
    ask(spec) {
      asks.push(spec)
      const selected = asks.length === 1 ? '补测' : '返工'
      return Promise.resolve({ answers: [{ id: 'forge-summary', selected: [selected], custom: asks.length === 1 ? '' : '修复叠加规则' }] })
    },
  } : undefined
  await h.service.askSummary(h.agent, 'plan-1')
  assert.equal(asks.length, 2, 'an empty retest note re-asks instead of being ignored')
  assert.match(asks[1].questions[0].question, /补测需要至少一条检查项/)
  assert.equal(h.state().decided.decision, 'rework')
  assert.equal(h.state().decided.note, '修复叠加规则')
})

test('the no-Client fallback asks about waiting_model, failed and needs_attention states', async () => {
  const stage = id => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const retries = []
  const ask = answer => spec => Promise.resolve({ answers: [{ id: 'forge-attention', selected: [answer] }] })

  const waiting = makeService({ stages: [stage('a')], confirmed: [stage('a')] })
  waiting.apply(RECORD.stageModelCheck, {
    planId: 'plan-1', stageId: 'a', attempt: 1, route: routeA, expectedRoute: routeA,
    actualRoute: routeB, autoRetries: 0, check: 'mismatch', diagnostic: 'differs', at: 4,
  })
  waiting.service.scheduler.retry = (...args) => retries.push(args)
  let specs = []
  waiting.service.ctx.get = name => name === 'userQuestions' ? { ask(spec) { specs.push(spec); return ask('接受实际模型')(spec) } } : undefined
  await waiting.service.askAttention(waiting.agent)
  assert.equal(specs.length, 1)
  assert.match(specs[0].questions[0].question, /实际使用了 test-provider\/model-b/)
  assert.deepEqual(retries[0][3], routeB)

  const failed = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'failed' } })
  failed.service.scheduler.retry = (...args) => retries.push(args)
  specs = []
  failed.service.ctx.get = name => name === 'userQuestions' ? { ask(spec) { specs.push(spec); return ask('重试')(spec) } } : undefined
  await failed.service.askAttention(failed.agent)
  assert.equal(specs.length, 1)
  assert.match(specs[0].questions[0].question, /失败/)
  assert.equal(failed.state().runs.a.status, 'pending')

  const attention = makeService({ stages: [stage('a')], confirmed: [stage('a')] })
  attention.apply(RECORD.stageSettled, {
    planId: 'plan-1', stageId: 'a', status: 'completed', attempt: 1, route: null, stopReason: 'completed',
    delivered: [], checks: [{ index: 1, text: 'a ok', status: 'failed' }], leftovers: [], at: 5,
  })
  specs = []
  attention.service.ctx.get = name => name === 'userQuestions' ? { ask(spec) { specs.push(spec); return ask('继续')(spec) } } : undefined
  await attention.service.askAttention(attention.agent)
  assert.equal(specs.length, 1)
  assert.match(specs[0].questions[0].question, /未通过的检查或缺少报告/)
  assert.equal(attention.state().runs.a.attentionAcknowledged, true)
})

test('client presence is per session and health warnings come from the locale', () => {
  const h = makeService()
  h.service.hello('en', 's2')
  assert.equal(h.service.clientCount('s2'), 1)
  assert.equal(h.service.clientCount('s1'), 0)
  assert.equal(h.service.clientCount(), 1)
  h.service.clientLocale = 'zh'
  assert.match(h.service.hostText(null, 'missingService', { name: 'llm' }), /缺少 Host 服务/)
  h.agent.options.locale = 'en'
  assert.match(h.service.hostText(h.agent, 'missingService', { name: 'llm' }), /Missing Host service/)
})

test('/forge stage subcommands act on failed, needs_attention and waiting_model states', async () => {
  const stage = id => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const retries = []
  const h = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'failed' } })
  h.service.scheduler.retry = (...args) => retries.push(args)
  const retried = await h.service.command(h.agent, 'retry a 修复空指针', [])
  assert.equal(retried.kind, 'success')
  assert.equal(retries[0][5].feedback, '修复空指针')
  assert.equal(h.state().runs.a.status, 'pending')

  const skip = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'failed' } })
  assert.equal((await skip.service.command(skip.agent, 'skip a', [])).kind, 'success')
  assert.equal(skip.state().runs.a.status, 'skipped')

  const waiting = makeService({ stages: [stage('a')], confirmed: [stage('a')] })
  waiting.apply(RECORD.stageModelCheck, {
    planId: 'plan-1', stageId: 'a', attempt: 1, route: routeA, expectedRoute: routeA,
    actualRoute: routeB, autoRetries: 0, check: 'mismatch', diagnostic: 'differs', at: 4,
  })
  const waitingRetries = []
  waiting.service.scheduler.retry = (...args) => waitingRetries.push(args)
  const accepted = await waiting.service.command(waiting.agent, 'accept-model a', [])
  assert.equal(accepted.kind, 'success')
  assert.deepEqual(waitingRetries[0][3], routeB)

  const stop = makeService({ stages: [stage('a')], confirmed: [stage('a')] })
  assert.equal((await stop.service.command(stop.agent, 'stop', [])).kind, 'success')
  assert.equal(stop.state().plan.stopped, true)
})

test('the no-Client fallback handles nudge exhaustion and stays silent for a session with a Client', async () => {
  const stage = id => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const h = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'completed' } })
  h.apply(RECORD.nudgeExhausted, { planId: 'plan-1', revision: 1, round: 0, reason: 'lead asleep', at: 5 })
  let asks = 0
  let woken = 0
  h.service.wakeSummary = async () => { woken += 1; return { status: 'accepted' } }
  h.service.ctx.get = name => name === 'userQuestions' ? {
    ask() { asks += 1; return Promise.resolve({ answers: [{ id: 'forge-attention', selected: ['重新唤醒 Lead'] }] }) },
  } : undefined
  await h.service.askAttention(h.agent)
  assert.equal(asks, 1)
  assert.equal(woken, 1)
  h.service.hello('en', 's1')
  await h.service.askAttention(h.agent)
  assert.equal(asks, 1, 'a Client card in this session suppresses the text fallback')
})

test('a stage settlement schedules one attention fallback and a per-session Client cancels it', () => {
  const stage = id => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
  const h = makeService({ stages: [stage('a')], confirmed: [stage('a')], runs: { a: 'failed' } })
  h.service.scheduleAttentionFallback(h.session, { type: RECORD.stageSettled })
  h.service.scheduleAttentionFallback(h.session, { type: RECORD.stageSettled })
  assert.equal(h.service.fallbackSchedules.size, 1, 'repeated events do not stack timers')
  h.service.hello('en', 's1')
  assert.equal(h.service.fallbackSchedules.size, 0, 'the session Client cancels the pending fallback')
})

test('an in-plan rework resets only the selected stages and their dependents, without a Lead turn', async () => {
  const stage = (id, dependencies = [], extra = {}) => ({ id, title: id, description: id, acceptance: [`${id} ok`], dependencies, selected: true, route: routeA, expectedRoute: routeA, ...extra })
  const stages = [stage('a'), stage('b', ['a']), stage('c')]
  const h = makeService({ stages, confirmed: stages, runs: { a: 'completed', b: 'completed', c: 'completed' } })
  h.apply(RECORD.summary, { planId: 'plan-1', callId: 'sum-1', delivered: [], checks: { items: [] }, extraChecks: { items: [] }, leftovers: [], at: 5 })
  const calls = []
  h.service.scheduler.rework = (...args) => calls.push(args)
  const result = await h.service.summaryDecision(h.agent, 'plan-1', { kind: 'rework', stageIds: ['a'], feedback: 'fix a' })
  assert.equal(result.status, 'accepted')
  assert.equal(result.kind, 'rework')
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1], 'plan-1')
  assert.deepEqual(calls[0][2].map(entry => entry.stageId), ['a', 'b'], 'the dependent is reset too')
  assert.deepEqual(calls[0][2].map(entry => entry.attempt), [2, 2])
  assert.equal(calls[0][2][0].feedback, 'fix a')
  assert.equal(h.steered.length, 0, 'an in-plan rework does not involve the Lead')
  const record = h.log.find(event => event.type === RECORD.summaryDecision)
  assert.equal(record.data.decision, 'rework')
  assert.deepEqual(record.data.stageIds, ['a', 'b'])
  assert.equal(record.data.feedback, 'fix a')
  assert.equal(h.state().runs.a.status, 'pending')
  assert.equal(h.state().runs.c.status, 'completed', 'the rest keeps its result')

  const invalid = makeService({ stages, confirmed: stages, runs: { a: 'completed', b: 'completed', c: 'completed' } })
  invalid.apply(RECORD.summary, { planId: 'plan-1', callId: 'sum-1', delivered: [], checks: { items: [] }, extraChecks: { items: [] }, leftovers: [], at: 5 })
  const refused = await invalid.service.summaryDecision(invalid.agent, 'plan-1', { kind: 'rework', stageIds: ['missing'], feedback: 'x' })
  assert.equal(refused.status, 'refused')
  assert.match(refused.reason, /missing/)
})

test('a rework without stage ids still asks the Lead to replan', async () => {
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: null }
  const h = makeService({ stages: [stage], confirmed: [stage], runs: { a: 'failed' } })
  h.apply(RECORD.summary, { planId: 'plan-1', callId: 'sum-1', delivered: [], checks: { items: [] }, extraChecks: { items: [] }, leftovers: [], at: 5 })
  const result = await h.service.summaryDecision(h.agent, 'plan-1', { kind: 'rework', note: '重新规划' })
  assert.equal(result.status, 'accepted')
  assert.equal(result.kind, 'rework')
  assert.equal(h.steered.length, 1)
  assert.match(h.steered[0].content[0].text, /重新规划/)
})

test('fix from failed checks reworks the owning stages and rewires a failed retest behind them', async () => {
  const stage = (id, dependencies = [], extra = {}) => ({ id, title: id, description: id, acceptance: [`${id} ok`], dependencies, selected: true, route: routeA, expectedRoute: routeA, ...extra })
  const stages = [stage('a'), stage('b', ['a']), stage('retest-1', [], { role: 'test' })]
  const h = makeService({ stages, confirmed: stages, runs: { a: 'completed', b: 'completed', 'retest-1': 'completed' } })
  h.apply(RECORD.summary, {
    planId: 'plan-1', callId: 'sum-1', delivered: [], checks: { items: [
      { stageId: 'retest-1', text: 'retest failed', status: 'failed', source: 'stage' },
    ] }, extraChecks: { items: [] }, leftovers: [], at: 5,
  })
  const calls = []
  h.service.scheduler.rework = (...args) => calls.push(args)
  const result = await h.service.summaryDecision(h.agent, 'plan-1', { kind: 'fix' })
  assert.equal(result.status, 'accepted')
  assert.equal(result.kind, 'fix')
  assert.deepEqual(calls[0][2].map(entry => entry.stageId), ['a', 'b', 'retest-1'])
  assert.match(calls[0][2][0].feedback, /retest failed/, 'the failed checks become the default feedback')
  const decision = h.log.find(event => event.type === RECORD.summaryDecision)
  assert.equal(decision.data.decision, 'fix')
  const confirmed = h.log.filter(event => event.type === RECORD.planConfirmed).at(-1)
  const retest = confirmed.data.stages.find(item => item.id === 'retest-1')
  assert.deepEqual(retest.dependencies, ['a', 'b'], 'the retest verifies the fixed work afterwards')
})

test('plan editing validates stage fields and re-runs normalizePlan before confirmation', async () => {
  const a = { id: 'a', title: 'A', description: 'do a', acceptance: ['a ok'], dependencies: [] }
  const b = { id: 'b', title: 'B', description: 'do b', acceptance: ['b ok'], dependencies: ['a'] }
  const h = makeService({ stages: [a, b] })
  h.agent.model = { current: () => routeA }
  const outcome = await h.service.decide(h.agent, 'plan-1', {
    kind: 'start',
    stages: [
      { id: 'a', selected: true, route: routeA, title: 'A edited', description: 'edited a', acceptance: ['edited acceptance'] },
      { id: 'b', selected: true, route: routeA },
    ],
    acceptance: ['global edited'],
  })
  assert.equal(outcome.status, 'accepted')
  const confirmed = h.state().plan.confirmed
  assert.equal(confirmed.stages[0].title, 'A edited')
  assert.equal(confirmed.stages[0].description, 'edited a')
  assert.deepEqual(confirmed.stages[0].acceptance, ['edited acceptance'])
  assert.deepEqual(confirmed.acceptance, ['global edited'])

  const bad = makeService({ stages: [a, b] })
  bad.agent.model = { current: () => routeA }
  const refused = await bad.service.decide(bad.agent, 'plan-1', {
    kind: 'start',
    stages: [{ id: 'a', selected: true, route: routeA, title: '   ' }, { id: 'b', selected: true, route: routeA }],
    acceptance: ['ok'],
  })
  assert.equal(refused.status, 'refused')
  assert.deepEqual(refused.fields, [{ field: 'stages[0].title', message: bad.service.hostText(bad.agent, 'editTitle') }])

  const tooMany = makeService({ stages: [a, b] })
  tooMany.agent.model = { current: () => routeA }
  const rejected = await tooMany.service.decide(tooMany.agent, 'plan-1', {
    kind: 'start',
    stages: [{ id: 'a', selected: true, route: routeA, acceptance: Array.from({ length: 31 }, (_value, index) => `check ${index}`) }, { id: 'b', selected: true, route: routeA }],
    acceptance: ['ok'],
  })
  assert.equal(rejected.status, 'refused')
  assert.equal(rejected.fields[0].field, 'stages[0].acceptance', 'normalizePlan re-validates the edited plan')
})

test('confirmation remembers the chosen routes and confirmed acceptance for the next plan', async () => {
  const a = { id: 'a', title: 'A', description: 'do a', acceptance: ['a ok'], dependencies: [], role: 'implement' }
  const b = { id: 'b', title: 'B', description: 'do b', acceptance: ['b ok'], dependencies: ['a'], role: 'test' }
  const h = makeService({ stages: [a, b] })
  h.agent.model = { current: () => routeA }
  const updates = []
  h.service.store.update = patch => updates.push(patch)
  const outcome = await h.service.decide(h.agent, 'plan-1', {
    kind: 'start',
    stages: [
      { id: 'a', selected: true, route: routeA, acceptance: ['edited a'] },
      { id: 'b', selected: true, route: routeB },
    ],
    acceptance: ['ok'],
  })
  assert.equal(outcome.status, 'accepted')
  const memory = updates.at(-1).memory
  const rememberedA = memory.stages.find(entry => entry.id === 'a')
  assert.deepEqual(rememberedA.route, routeA)
  assert.deepEqual(rememberedA.acceptance, ['edited a'])
  assert.deepEqual(memory.roles.implement.route, routeA)
  assert.deepEqual(memory.roles.test.route, routeB)
})

test('retry route semantics: last (default), session, explicit and invalid', async () => {
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: routeA, expectedRoute: routeA }
  const attemptRoute = async (route) => {
    const h = makeService({ stages: [stage], confirmed: [stage], runs: { a: 'failed' } })
    h.agent.model = { current: () => routeB }
    const calls = []
    h.service.scheduler.retry = (...args) => calls.push(args)
    const result = await h.service.stageAction(h.agent, 'plan-1', 'a', 'retry', route)
    return { result, route: calls[0]?.[3] }
  }
  assert.deepEqual((await attemptRoute('last')).route, routeA)
  assert.deepEqual((await attemptRoute(null)).route, routeA)
  assert.deepEqual((await attemptRoute(undefined)).route, routeA)
  assert.deepEqual((await attemptRoute('session')).route, routeB)
  assert.deepEqual((await attemptRoute(routeA)).route, routeA)
  const invalid = await attemptRoute('bogus')
  assert.equal(invalid.result.status, 'refused')
  assert.equal(invalid.route, undefined)
})
