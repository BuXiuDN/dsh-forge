// W3-C Host actions: continue / retry with feedback / skip on needs_attention
// stages, the gateOnFailedChecks round gate and a retest with a chosen model.
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { Readable } from 'node:stream'
register('./resolve-hooks.mjs', import.meta.url)
const { ForgeModeService } = await import('../lib/service.js')
const { createAgent, createHostContext, createProjection } = await import('./fixtures/host/runtime.mjs')
const { forgeProjectionDefinition } = await import('../lib/projection.js')
const { RECORD } = await import('../lib/events.js')

const routeA = { provider: 'test-provider', model: 'model-a' }
const routeB = { provider: 'test-provider', model: 'model-b' }

function makeService({ config: overrides = {}, preflight } = {}) {
  const agent = createAgent('s1', { agentOptions: { locale: 'en' } })
  agent.model = { current: () => routeA }
  const host = createHostContext({ services: { connection: { requestRejection: () => undefined } }, agents: [agent] })
  delete agent.session.publish
  const config = { enabled: true, provider: 'spawn', maxParallel: 4, maxStages: 12, maxRetries: 2, planIdleMinutes: 60, gateOnFailedChecks: false, ...overrides }
  const calls = { retry: [], resume: [], launch: [] }
  const scheduler = {
    launch: (...args) => { calls.launch.push(args) },
    stop: () => undefined,
    retry: (...args) => { calls.retry.push(args) },
    resume: (...args) => { calls.resume.push(args) },
    resetRound: () => undefined,
    isBusy: () => false,
    hasRun: () => false,
    abortSession: () => undefined,
    abortAll: () => undefined,
  }
  const service = new ForgeModeService(host.ctx, {}, {
    store: { file: '/forge/config.json', get: () => config, getError: () => null, update: patch => Object.assign(config, patch), flush: () => true, close: () => true },
    createScheduler: () => scheduler,
    nudgeRetryDelays: [],
  })
  service.projection = createProjection(forgeProjectionDefinition)
  service.preflightOne = preflight ?? (async () => ({ ok: true }))
  const apply = (type, data) => service.append(agent.session, type, data)
  const stages = [
    { id: 'a', title: 'A', description: 'do a', acceptance: ['a ok'], dependencies: [], selected: true, route: routeA, expectedRoute: routeA },
    { id: 'b', title: 'B', description: 'do b', acceptance: ['b ok'], dependencies: ['a'], selected: true, route: routeA, expectedRoute: routeA },
  ]
  apply(RECORD.mode, { active: true })
  apply(RECORD.planProposed, { planId: 'plan-1', callId: 'call-1', goal: 'g', acceptance: ['g ok'], stages, proposedAt: Date.now() })
  apply(RECORD.planConfirmed, { planId: 'plan-1', acceptance: ['g ok'], stages, at: 2 })
  const settle = (stageId, extra = {}) => apply(RECORD.stageSettled, {
    planId: 'plan-1', stageId, status: 'completed', attempt: 1, route: routeA, stopReason: 'completed',
    delivered: [`${stageId} done`], checks: [{ text: `${stageId} ok`, status: 'passed' }], leftovers: [], at: 3, ...extra,
  })
  const state = () => service.state(agent.session)
  const actions = () => agent.session.log.filter(event => event.type === RECORD.stageAction).map(event => event.data)
  return { service, agent, apply, settle, state, calls, config, actions }
}

test('continue acknowledges a needs_attention stage and resumes its dependents', async () => {
  const h = makeService({ config: { gateOnFailedChecks: true } })
  h.settle('a', { checks: [{ text: 'a ok', status: 'failed' }] })
  assert.equal(h.state().runs.a.attention, 'failed_checks')
  const outcome = await h.service.stageAction(h.agent, 'plan-1', 'a', 'continue')
  assert.deepEqual(outcome, { status: 'accepted', kind: 'continue' })
  assert.equal(h.state().runs.a.attentionAcknowledged, true)
  assert.equal(h.calls.resume.length, 1)
  assert.equal(h.actions().at(-1).action, 'continue')
  const again = await h.service.stageAction(h.agent, 'plan-1', 'a', 'continue')
  assert.equal(again.status, 'settled')
  assert.match(again.reason, /nothing to continue past/)
})

test('retry of a needs_attention stage records feedback and passes the previous attempt to the scheduler', async () => {
  const h = makeService()
  h.settle('a', { reportMissing: true, checks: [] })
  const prior = h.state().runs.a
  const outcome = await h.service.stageAction(h.agent, 'plan-1', 'a', 'retry', null, '  add the missing test  ')
  assert.deepEqual(outcome, { status: 'accepted', kind: 'retry' })
  assert.equal(h.actions().at(-1).feedback, 'add the missing test')
  const [, planId, stageId, route, attempt, context] = h.calls.retry[0]
  assert.deepEqual([planId, stageId, route, attempt], ['plan-1', 'a', routeA, 2])
  assert.equal(context.previous, prior)
  assert.equal(context.feedback, 'add the missing test')
  // A retry without feedback stores none.
  await h.service.stageAction(h.agent, 'plan-1', 'b', 'retry', null, 42)
  assert.equal('feedback' in h.actions().at(-1), false)
})

test('a clean completed stage still refuses retry, skip and continue', async () => {
  const h = makeService()
  h.settle('a')
  assert.equal((await h.service.stageAction(h.agent, 'plan-1', 'a', 'retry', null, 'again')).status, 'refused')
  assert.equal((await h.service.stageAction(h.agent, 'plan-1', 'a', 'skip')).status, 'refused')
  assert.equal((await h.service.stageAction(h.agent, 'plan-1', 'a', 'continue')).status, 'settled')
  assert.equal(h.calls.retry.length, 0)
})

test('feedback retries count against maxRetries', async () => {
  const h = makeService({ config: { maxRetries: 1 } })
  h.settle('a', { attempt: 2, checks: [{ text: 'a ok', status: 'failed' }] })
  const outcome = await h.service.stageAction(h.agent, 'plan-1', 'a', 'retry', null, 'once more')
  assert.equal(outcome.status, 'refused')
  assert.match(outcome.reason, /retry budget/)
})

test('skip settles a needs_attention stage as skipped', async () => {
  const h = makeService({ config: { gateOnFailedChecks: true } })
  h.settle('a', { checks: [{ text: 'a ok', status: 'failed' }] })
  assert.deepEqual(await h.service.stageAction(h.agent, 'plan-1', 'a', 'skip'), { status: 'accepted', kind: 'skip' })
  assert.equal(h.state().runs.a.status, 'skipped')
  assert.equal(h.state().runs.a.attention, null)
})

test('the gate holds the all-settled notice and the summary tool until the user acts', async () => {
  const h = makeService({ config: { gateOnFailedChecks: true } })
  h.settle('a')
  h.settle('b', { checks: [{ text: 'b ok', status: 'failed' }] })
  assert.equal(h.service.nudgeEligible(h.state(), 'plan-1'), null)
  await assert.rejects(h.service.reportSummary({ delivered: [], checks: [], leftovers: [] }, { agent: h.agent, callId: 'sum' }), /forge_report_summary/)
  await assert.rejects(h.service.proposeStages({}, { agent: h.agent, callId: 'p2' }))
  // No Host summary either while the gate holds the round open.
  assert.equal(h.service.writeHostSummary(h.agent, 'plan-1'), false)
  assert.equal(h.state().summary, null)
  h.config.gateOnFailedChecks = false
  assert.notEqual(h.service.nudgeEligible(h.state(), 'plan-1'), null)
  h.config.gateOnFailedChecks = true
  await h.service.stageAction(h.agent, 'plan-1', 'b', 'continue')
  assert.notEqual(h.service.nudgeEligible(h.state(), 'plan-1'), null)
  assert.equal(h.service.writeHostSummary(h.agent, 'plan-1'), true)
  assert.equal(h.state().summary.source, 'host')
})

test('restart recovery does not resume dependents the gate holds for the user', () => {
  const h = makeService({ config: { gateOnFailedChecks: true } })
  h.settle('a', { checks: [{ text: 'a ok', status: 'failed' }] })
  h.service.resumeReadyStages(h.agent, 'plan-1')
  assert.equal(h.calls.resume.length, 0)
  h.config.gateOnFailedChecks = false
  h.service.resumeReadyStages(h.agent, 'plan-1')
  assert.equal(h.calls.resume.length, 1, 'without the gate the dependent is ready and resumes')
})

test('turning the gate off releases a held plan and lets the round end', () => {
  const h = makeService({ config: { gateOnFailedChecks: true } })
  h.settle('a', { checks: [{ text: 'a ok', status: 'failed' }] })
  assert.equal(h.calls.resume.length, 0, 'the gate holds the dependent')
  h.service.updateConfig({ gateOnFailedChecks: false })
  assert.equal(h.calls.resume.length, 1, 'the config change resumes the plan')
  assert.equal(h.config.gateOnFailedChecks, false)
  // An all-terminal plan (the gate only held the round) is resumed too, so
  // the drain's finish writes the Host summary and sends the notice.
  const all = makeService({ config: { gateOnFailedChecks: true } })
  all.settle('a')
  all.settle('b', { checks: [{ text: 'b ok', status: 'failed' }] })
  all.service.updateConfig({ gateOnFailedChecks: false })
  assert.equal(all.calls.resume.length, 1)
})

test('continue with the gate off only acknowledges attention and does not wake the Lead again', async () => {
  const h = makeService({ config: { gateOnFailedChecks: false } })
  h.settle('a', { checks: [{ text: 'a ok', status: 'failed' }] })
  h.settle('b')
  h.apply(RECORD.summary, { planId: 'plan-1', callId: 'host:plan-1:2:0', source: 'host', delivered: [], checks: { items: [] }, leftovers: [], at: 5 })
  const rounds = h.state().nudgeRounds['plan-1'] ?? 0
  const outcome = await h.service.stageAction(h.agent, 'plan-1', 'a', 'continue')
  assert.deepEqual(outcome, { status: 'accepted', kind: 'continue' })
  assert.equal(h.state().runs.a.attentionAcknowledged, true)
  assert.equal(h.calls.resume.length, 0, 'nothing was held, so nothing resumes')
  assert.equal(h.state().nudgeRounds['plan-1'] ?? 0, rounds, 'no new round is started')
  assert.equal(h.state().summary.callId, 'host:plan-1:2:0', 'the Host summary is not dropped and rebuilt')
})

function summarize(h) {
  h.settle('a')
  h.settle('b')
  h.apply(RECORD.summary, { planId: 'plan-1', callId: 'sum', delivered: [], checks: { items: [] }, leftovers: [], at: 5 })
}

test('a retest may run on a user-chosen model that is preflighted first', async () => {
  const checked = []
  const h = makeService({ preflight: async route => { checked.push(route); return { ok: true } } })
  summarize(h)
  const outcome = await h.service.summaryDecision(h.agent, 'plan-1', { kind: 'retest', extraChecks: ['offline'], route: routeB })
  assert.deepEqual(outcome, { status: 'accepted', kind: 'retest' })
  assert.deepEqual(checked, [routeB])
  const retest = h.state().plan.confirmed.stages.at(-1)
  assert.equal(retest.id, 'retest-1')
  assert.deepEqual(retest.route, routeB)
  assert.deepEqual(retest.expectedRoute, routeB)
  assert.equal(h.calls.launch.length, 1)
  assert.equal(h.agent.steered.length, 0, 'a retest does not wake the Lead')
})

test('a retest without a model follows the session; bad or unavailable models are refused', async () => {
  const h = makeService({ preflight: async route => (route.model === 'gone' ? { ok: false, reason: 'gone' } : { ok: true }) })
  summarize(h)
  const malformed = await h.service.summaryDecision(h.agent, 'plan-1', { kind: 'retest', extraChecks: ['x'], route: { provider: 'p' } })
  assert.equal(malformed.status, 'refused')
  assert.match(malformed.reason, /Retest model/)
  const unavailable = await h.service.summaryDecision(h.agent, 'plan-1', { kind: 'retest', extraChecks: ['x'], route: { provider: 'p', model: 'gone' } })
  assert.deepEqual(unavailable, { status: 'refused', reason: 'gone' })
  assert.equal(h.state().plan.confirmed.stages.length, 2)
  assert.equal((await h.service.summaryDecision(h.agent, 'plan-1', { kind: 'retest', extraChecks: ['x'] })).status, 'accepted')
  const retest = h.state().plan.confirmed.stages.at(-1)
  assert.equal(retest.route, null)
  assert.deepEqual(retest.expectedRoute, routeA)
})

test('a retest decided elsewhere during the model preflight is not applied twice', async () => {
  let release
  const h = makeService({ preflight: () => new Promise(resolve => { release = () => resolve({ ok: true }) }) })
  summarize(h)
  const pending = h.service.summaryDecision(h.agent, 'plan-1', { kind: 'retest', extraChecks: ['x'], route: routeB })
  h.apply(RECORD.summaryDecision, { planId: 'plan-1', decision: 'accepted', at: 6 })
  release()
  assert.equal((await pending).status, 'settled')
  assert.equal(h.state().plan.confirmed.stages.length, 2)
})

test('the HTTP stage action forwards retry feedback', async () => {
  const h = makeService()
  h.settle('a', { checks: [{ text: 'a ok', status: 'failed' }] })
  const req = Readable.from([Buffer.from(JSON.stringify({ sessionId: 's1', planId: 'plan-1', stageId: 'a', action: 'retry', route: null, feedback: 'via http' }))])
  Object.assign(req, { method: 'POST', url: '/dsh-forge/stage-action', headers: { host: '127.0.0.1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
  let body = ''
  const res = { writeHead() { return res }, setHeader() {}, end(chunk) { body += chunk ?? '' } }
  await h.service.handleHttp(req, res)
  assert.equal(JSON.parse(body).value.status, 'accepted')
  assert.equal(h.calls.retry[0][5].feedback, 'via http')
})
