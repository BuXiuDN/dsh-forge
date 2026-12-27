import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
// Exact peers resolve to the unit doubles in test/fixtures/host.
register('./resolve-hooks.mjs', import.meta.url, { data: { splitSession: true } })
const { ForgeModeService } = await import('../lib/service.js')
const plugin = await import('../lib/index.js')
const { Service } = await import('@deepseek-ai/cordis')
const { appendPluginRecord } = await import('@deepseek-ai/dsh-session-store')
const { createAgent, createHostContext, createSession } = await import('./fixtures/host/runtime.mjs')
import { ForgeScheduler } from '../lib/scheduler.js'
import { ForgeArtifactStore } from '../lib/artifacts.js'
import { POLICY } from '../lib/prompt.js'
import { RECORD } from '../lib/events.js'
import { PACKAGE, VERSION, forgeDescriptors } from '../lib/typert-spec.js'

// Host-level tests: every service is built through `new ForgeModeService(ctx,
// config, deps)` and booted with its real `[Service.init]()` against the host
// stand-in (test/fixtures/host/runtime.mjs). No DSH process, no model calls:
// subagents and llm are deterministic stubs, the config store lives in a
// temporary DSH home and the scheduler is the real ForgeScheduler.

const routeA = { provider: 'test-provider', model: 'model-a' }
const routeB = { provider: 'test-provider', model: 'model-b' }

const tick = () => new Promise(resolve => setTimeout(resolve, 0))
async function waitFor(predicate, label = 'condition') {
  for (let index = 0; index < 400; index += 1) {
    if (predicate()) return
    await tick()
  }
  assert.fail(`timed out waiting for ${label}`)
}

const proposal = () => ({
  goal: 'ship the feature',
  acceptance: ['tests pass'],
  stages: [
    { id: 'build', title: 'Build', description: 'build it', acceptance: ['builds'] },
    { id: 'verify', title: 'Verify', description: 'verify it', acceptance: ['verified'], dependencies: ['build'] },
  ],
})

const report = stageId => ({ delivered: [`${stageId} done`], checks: [{ index: 1, text: `${stageId} ok`, status: 'passed' }], leftovers: [] })

/**
 * Subagent stand-in. Each activation runs the child's first step through the
 * Host pre-step chain before the "model call", exactly where DSH runs it.
 * `selection(spec)` picks the model the child step would really use.
 */
function subagentsStub(host, { selection = spec => spec.agentOptions, reportFor = report } = {}) {
  const calls = []
  let modelCalls = 0
  return {
    calls,
    getProvider: () => ({ capabilities: { outputSchema: true } }),
    get modelCalls() { return modelCalls },
    async startActivation(spec) {
      calls.push(spec)
      const child = { id: spec.childId, session: createSession(spec.childId, { origin: 'subagent' }), options: {} }
      const result = (async () => {
        const decision = await host.preStep({ agent: child, modelSelection: selection(spec), signal: new AbortController().signal })
        if (decision.kind === 'reject') return { stopReason: 'refusal', output: [] }
        modelCalls += 1
        const stageId = spec.label.replace(/^forge:/, '').replace(/#.*$/, '')
        return { stopReason: 'completed', output: [], structured: reportFor(stageId) }
      })()
      return { childId: spec.childId, result, dispose: async () => undefined }
    },
  }
}

function llmStub(overrides = {}) {
  return {
    resolveCallConfig: async requested => requested,
    listProviders: () => [{ id: 'test-provider', name: 'Test' }, { id: 'broken' }],
    listModels: async provider => {
      if (provider === 'broken') throw new Error('catalog offline')
      return [{ id: 'model-a', name: 'Model A', description: 'fast' }, { id: 'model-b' }]
    },
    resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'low' }, { id: 'high', name: 'High', description: 'slow' }], defaultEffort: 'low' } }),
    ...overrides,
  }
}

const homes = []
test.after(() => { for (const dir of homes) fs.rmSync(dir, { recursive: true, force: true }) })
function tempHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-forge-host-'))
  homes.push(dir)
  return dir
}

const booted = []
test.afterEach(async () => {
  for (const host of booted.splice(0)) await host.dispose()
})

/** Construct and init a service against the host stand-in. */
async function boot({ services = {}, agents, deps = {}, config = { locale: 'en' } } = {}) {
  const home = tempHome()
  const agentList = agents ?? [createAgent('s1', { cwd: home, agentOptions: { locale: 'en' } })]
  const host = createHostContext({ services, agents: agentList })
  const service = new ForgeModeService(host.ctx, config, {
    configOptions: { home, debounceMs: 1 },
    createScheduler: hooks => new ForgeScheduler({ ...hooks, autoRetryDelays: [0, 0], retryDelayMs: 0 }),
    ...deps,
  })
  booted.push(host)
  await service[Service.init]()
  const agent = agentList[0]
  return { host, service, agent, home, state: (target = agent) => service.state(target.session) }
}

const allowAll = { requestRejection: () => undefined }

async function invokeHttp(service, { method = 'POST', url = '/dsh-forge/config', headers = {}, body = '{}', remoteAddress = '127.0.0.1' } = {}) {
  const req = Readable.from([Buffer.from(body)])
  Object.assign(req, { method, url, headers: { host: '127.0.0.1:9289', 'content-type': 'application/json', ...headers }, socket: { remoteAddress } })
  const res = { status: 0, body: '', writeHead(status) { this.status = status }, end(value = '') { this.body = value } }
  await service.handleHttp(req, res)
  let parsed = null
  try { parsed = res.body ? JSON.parse(res.body) : null } catch { parsed = res.body }
  return { status: res.status, body: parsed }
}
const post = (service, url, value) => invokeHttp(service, { url: `/dsh-forge${url}`, body: JSON.stringify(value) })
const get = (service, url) => invokeHttp(service, { method: 'GET', url: `/dsh-forge${url}` })

test('the plugin entry keeps its Cordis shape and the constructor defaults to production collaborators', () => {
  assert.equal(plugin.default, ForgeModeService)
  assert.equal(plugin.ForgeModeService, ForgeModeService)
  assert.deepEqual(plugin.inject, ForgeModeService.inject)
  const home = tempHome()
  const host = createHostContext()
  // Cordis calls (ctx, config); the third argument only exists for tests.
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  let service
  try { service = new ForgeModeService(host.ctx, { maxParallel: 3 }) } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
  assert.equal(host.ctx.forgeMode, service, 'the service is published under its Cordis key')
  assert.ok(service.scheduler instanceof ForgeScheduler)
  assert.ok(service.artifactStore instanceof ForgeArtifactStore)
  assert.deepEqual(service.nudgeRetryDelays, [2_000, 10_000, 30_000])
  assert.equal(service.store.file, path.join(home, 'storages', 'dsh-forge', 'config.json'))
  assert.equal(service.store.get().maxParallel, 3, 'the bundle-patch config seeds the store')
  assert.equal(service.store.close(), true)
})

test('injected collaborators replace the store, artifact writer, scheduler and retry delays', () => {
  const host = createHostContext()
  const config = { enabled: true }
  const store = { file: 'memory', get: () => config, getError: () => null }
  const artifactStore = { writeSnapshot: async () => ({ ok: true }), flush: async () => [] }
  let hooks
  const scheduler = { marker: true }
  const service = new ForgeModeService(host.ctx, {}, { store, artifactStore, createScheduler: value => { hooks = value; return scheduler }, nudgeRetryDelays: [1] })
  assert.equal(service.store, store)
  assert.equal(service.artifactStore, artifactStore)
  assert.equal(service.scheduler, scheduler)
  assert.deepEqual(service.nudgeRetryDelays, [1])
  assert.deepEqual(Object.keys(hooks).sort(), ['append', 'checkRoute', 'config', 'isLive', 'logger', 'nudge', 'onQueue', 'startActivation', 'state'].sort())
  assert.equal(hooks.config(), store.get(), 'scheduler hooks read the injected store lazily')
  hooks.logger.warn('scheduler says %s', 'hi')
  assert.deepEqual(host.logs.warn.at(-1), ['scheduler says %s', 'hi'])
})

test('init registers the projection, policy, listeners, tools, commands, typert and HTTP routes', async () => {
  const registrations = { commands: [], typert: [], routes: [] }
  const services = {
    commands: { register: spec => { registrations.commands.push(spec); return () => {} } },
    typert: { register: spec => { registrations.typert.push(spec); return () => { registrations.typert.length = 0 } } },
    webServer: { register: spec => { registrations.routes.push(spec); return () => { registrations.routes.length = 0 } } },
  }
  const subagent = createAgent('child', { origin: 'subagent' })
  const { host, service, agent } = await boot({ services, agents: [createAgent('s1', { agentOptions: { locale: 'en' } }), subagent] })
  assert.deepEqual(host.projections.map(definition => definition.key), ['forge'])
  assert.ok(service.projection, 'state is readable after init')
  assert.deepEqual(['agent/pre-step', 'agent/created', 'agent/disposed', 'session/event'].filter(name => host.handlers.has(name)).length, 4)
  assert.deepEqual(host.tools.map(entry => entry.tool.name), ['forge_propose_stages', 'forge_report_summary'])
  assert.deepEqual(registrations.commands.map(spec => [spec.definitionId, spec.name]), [[PACKAGE, 'forge']])
  assert.equal(registrations.typert[0].package, PACKAGE)
  assert.equal(registrations.typert[0].face, 'host')
  assert.ok(registrations.typert[0].invocations.length > 0)
  assert.equal(registrations.routes[0].path, '/dsh-forge')
  assert.equal(registrations.routes[0].kind, 'prefix')
  assert.equal(registrations.routes[0].auth, 'required')

  const [section] = host.sections
  assert.equal(section.name, 'forge:policy')
  assert.equal(section.text({ agent }), '', 'no policy while Forge is off')
  assert.equal(section.text({}), '', 'no policy without an agent')
  assert.equal(registrations.commands[0].handler({ agent, rawInput: '  ', attachments: [] }).kind, 'success')
  assert.equal(section.text({ agent }), POLICY, 'the root chat gets the policy once Forge is on')
  assert.equal(section.text({ agent: subagent }), '', 'subagents never see the lead policy')
  assert.equal(section.text({ agent: { session: null } }), '', 'a broken agent never breaks the prompt')

  await host.dispose()
  assert.equal(registrations.routes.length, 0, 'scoped HTTP registration is disposed with the plugin')
  assert.equal(registrations.typert.length, 0)
  assert.equal(service.pluginAbort.signal.aborted, true, 'the cleanup effect runs shutdown')
})

test('init fails before wiring anything when projection registration fails', async () => {
  const host = createHostContext({ projectionFailure: new Error('projection store offline'), agents: [createAgent('s1')] })
  const service = new ForgeModeService(host.ctx, {}, { configOptions: { home: tempHome() } })
  await assert.rejects(service[Service.init](), /projection store offline/)
  assert.equal(host.handlers.size, 0)
  assert.equal(host.tools.length, 0)
  assert.equal(host.sections.length, 0)
  assert.throws(() => service.state(host.ctx.agents.get('s1').session), /not ready/)
  service.store.close()
})

test('optional Host services that are missing leave their registrations out', async () => {
  const { host, service } = await boot()
  assert.deepEqual(host.injections, [['commands'], ['typert'], ['webServer']])
  const health = service.health()
  assert.equal(health.ready, false)
  assert.equal(health.capabilities.projection, true)
  assert.deepEqual(health.warnings.filter(item => /Missing Host service/.test(item)).length, 4)
})

test('pre-step hook rejects a guarded child on the wrong model before next() and passes others through', async () => {
  const { host, service } = await boot()
  const signal = new AbortController().signal
  const child = { id: 'child-1', session: createSession('child-1', { origin: 'subagent' }) }
  let nextCalls = 0
  const next = async () => { nextCalls += 1; return { kind: 'continue' } }
  service.modelGuards.set('child-1', { expectedRoute: routeA, actualRoute: null })
  assert.deepEqual(await host.preStep({ agent: child, modelSelection: routeB, signal }, next), { kind: 'reject' })
  assert.equal(nextCalls, 0, 'a rejected step never reaches the model stream')
  assert.deepEqual(service.modelGuards.get('child-1').mismatch.actualRoute, routeB)
  assert.deepEqual(await host.preStep({ agent: child, modelSelection: { ...routeA, reasoningEffort: 'high' }, signal }, next), { kind: 'continue' })
  assert.equal(nextCalls, 1)
  assert.deepEqual(service.modelGuards.get('child-1').actualRoute, { ...routeA, reasoningEffort: 'high' })
  // Unguarded agents (the lead, other plugins' children) are not affected.
  assert.deepEqual(await host.preStep({ agent: { id: 'other', session: createSession('other') }, modelSelection: routeB, signal }, next), { kind: 'continue' })
  assert.equal(nextCalls, 2)
  // A later hook's rejection is returned untouched.
  assert.deepEqual(await host.preStep({ agent: child, modelSelection: routeA, signal }, async () => ({ kind: 'reject' })), { kind: 'reject' })
})

test('pre-step commits a queued mode switch once, and skips it when aborted or when the append fails', async () => {
  const { host, service, agent, state } = await boot()
  const [policy] = host.sections
  agent.session.openTurnStartSeq = 4
  assert.equal(service.command(agent, '', []).text, service.hostText(agent, 'onQueued'))
  assert.equal(state().active, false, 'an open turn defers the mode record')
  assert.equal(policy.text({ agent }), POLICY, 'prompt assembly uses the pending mode before pre-step commits it')
  const aborted = new AbortController()
  aborted.abort()
  await host.preStep({ agent, signal: aborted.signal })
  assert.equal(state().active, false, 'an aborted step does not commit the queued mode')
  const append = service.append
  service.append = () => { throw new Error('session log closed') }
  const live = new AbortController().signal
  assert.deepEqual(await host.preStep({ agent, signal: live }), { kind: 'continue' })
  assert.match(String(host.logs.warn.at(-1)?.[0]), /pending mode/)
  assert.equal(service.pending.has(agent.session), true, 'the switch stays queued after a failed append')
  service.append = append
  await host.preStep({ agent, signal: live })
  assert.equal(state().active, true)
  assert.equal(service.pending.has(agent.session), false)
  const modes = agent.session.log.filter(event => event.type === RECORD.mode)
  await host.preStep({ agent, signal: live })
  assert.equal(agent.session.log.filter(event => event.type === RECORD.mode).length, modes.length, 'nothing is re-committed')
  assert.equal(service.command(agent, 'off', []).text, service.hostText(agent, 'offQueued'))
  assert.equal(policy.text({ agent }), '', 'turn assembly drops the policy as soon as off is queued')
  assert.equal(state().active, true)
  await host.preStep({ agent, signal: live })
  assert.equal(state().active, false)
})

test('tool visibility follows root, mode and confirmation state and never throws', async () => {
  const { host, service, agent } = await boot()
  const propose = host.tool('forge_propose_stages')
  const summary = host.tool('forge_report_summary')
  const child = createAgent('child', { origin: 'subagent' })
  assert.equal(propose.options.when({ agent }), false, 'hidden while Forge is off')
  assert.equal(propose.options.when({}), false)
  service.command(agent, '', [])
  assert.equal(propose.options.when({ agent }), true)
  assert.equal(propose.options.when({ agent: child }), false, 'subagents cannot propose')
  assert.equal(summary.options.when({ agent }), false, 'no summary tool before a confirmed plan')
  assert.equal(summary.options.when({ agent: child }), false)
  assert.equal(propose.options.when({ agent: { session: null } }), false, 'a broken agent hides the tool')
  assert.equal(summary.options.when({ agent: { session: null } }), false)
  assert.equal(propose.tool.parameters.stages.items.properties.id.required, true)
  const call = propose.tool.presentCall(proposal())
  assert.match(call.content[0].text, /ship the feature[\s\S]*- Build/)
  assert.doesNotMatch(call.content[0].text, /- build/, 'the user-facing card shows titles, not stage ids')
  assert.equal(propose.tool.presentCall({}).content[0].text.trim(), '', 'partial streaming args render safely')
  assert.match(propose.tool.output.render({}, { stages: 2, planId: 'p' })[0].text, /2 stages, p/)
  assert.match(summary.tool.output.render({}, { passed: 1, total: 2 })[0].text, /1\/2/)
  assert.equal(summary.tool.presentCall().content[0].type, 'text')
  assert.deepEqual(summary.tool.presentResult({}, { content: ['x'] }).content, ['x'])
  const proposeCard = propose.tool.presentResult({ stages: [{ title: 'Build' }, { title: 'Verify' }] }, { content: ['y'], meta: { warnings: 2 } })
  assert.match(proposeCard.content[0].text, /2 stages/)
  assert.match(proposeCard.content[0].text, /auto-corrected 2/)
  assert.doesNotMatch(proposeCard.content[0].text, /^y$|plan-|build-it/, 'no render text, planId or stage ids')
})

test('proposeStages refuses wrong callers, disabled config, invalid plans and a running plan', async () => {
  const { host, service, agent, state } = await boot()
  const execute = (args, exec = { agent, callId: 'call-1' }) => host.tool('forge_propose_stages').tool.execute(args, exec)
  await assert.rejects(execute(proposal()), /requires Forge mode/)
  await assert.rejects(execute(proposal(), {}), /requires Forge mode/)
  service.command(agent, '', [])
  const child = createAgent('child', { origin: 'subagent' })
  child.session.log = agent.session.log
  await assert.rejects(execute(proposal(), { agent: child, callId: 'c' }), /root/)
  service.store.update({ enabled: false })
  await assert.rejects(execute(proposal()), /disabled|关闭/i)
  service.store.update({ enabled: true })
  await assert.rejects(execute({ goal: '', acceptance: [], stages: [] }), /goal/)
  assert.equal(state().plan, null, 'an invalid plan records nothing')
  service.hello('en', 's1')
  const value = await execute(proposal())
  assert.deepEqual({ stages: value.stages, status: value.status }, { stages: 2, status: 'awaiting-user' })
  assert.equal(state().plan.planId, value.planId)
  assert.equal(state().plan.callId, 'call-1')
  assert.equal(service.fallbackTimers.size, 0, 'a live Client gets the card; no text fallback timer')
  // A confirmed plan with an unfinished stage blocks a second proposal.
  service.append(agent.session, RECORD.planConfirmed, { planId: value.planId, acceptance: ['a'], stages: state().plan.stages.map(stage => ({ ...stage, selected: true, route: null, expectedRoute: routeA })), at: 2 })
  await assert.rejects(execute(proposal()), /already running/)
})

test('proposeStages auto-corrects fixable problems and returns localized warnings to the Lead', async () => {
  const { host, service, agent, state } = await boot()
  const propose = host.tool('forge_propose_stages')
  const execute = args => propose.tool.execute(args, { agent, callId: 'call-w' })
  service.command(agent, '', [])
  service.hello('en', 's1')
  const value = await execute({
    goal: 'ship the feature',
    acceptance: ['tests pass'],
    stages: [
      { id: 'Build It', title: 'Build', summary: 'Build the cart', description: 'build it', acceptance: ['builds'], writeScope: 'src/a.js src/b.js' },
      { id: 'review', title: 'Review', description: 'review it', acceptance: ['reviewed'], dependencies: ['Build It'], writeScope: 'none' },
    ],
  })
  assert.equal(value.status, 'awaiting-user')
  assert.deepEqual(value.warnings, [
    'stages[0].id "Build It" was normalized to "build-it"',
    'stages[0].writeScope "src/a.js src/b.js" is not one relative path or one directory ending in /**, so the stage will run exclusively',
    'stages[1].dependencies[0] "Build It" was normalized to "build-it"',
  ])
  assert.equal(value.warningsTitle, 'The Host auto-corrected or accepted these issues as they are. The plan is submitted; do not call the tool again:')
  // Warnings are durable on the plan record and visible in the plan view.
  assert.deepEqual(state().plan.warnings, value.warnings)
  assert.deepEqual(propose.tool.output.presentationMeta({}, value), { warnings: 3 })
  const card = propose.tool.presentResult({ stages: [{ title: 'Build' }, { title: 'Review' }] }, { content: [], meta: propose.tool.output.presentationMeta({}, value) })
  assert.match(card.content[0].text, /2 stages/)
  assert.match(card.content[0].text, /auto-corrected 3/)
  const stages = state().plan.stages
  assert.deepEqual(stages.map(stage => stage.id), ['build-it', 'review'])
  assert.equal(stages[0].summary, 'Build the cart')
  assert.equal(stages[1].readOnly, true)
  assert.deepEqual(stages[1].dependencies, ['build-it'])
  const rendered = propose.tool.output.render({}, value)[0].text
  assert.match(rendered, /2 stages/)
  assert.ok(rendered.includes('- stages[0].id "Build It" was normalized'), rendered)
  assert.ok(propose.tool.parameters.stages.items.properties.summary, 'schema offers the optional summary')
  assert.ok(propose.tool.output.schema.properties.warnings, 'output schema allows warnings')
  assert.doesNotMatch(propose.tool.description, /2[-–]12/, 'no hard-coded stage range')
  assert.match(propose.tool.parameters.stages.items.properties.writeScope.description, /\/\*\*|none/)
  service.store.update({ maxStages: 5 })
  assert.ok(host.sections[0].text({ agent }).includes('with 2-5 stages'), 'the policy follows maxStages')
})

test('without a Client the proposal arms the text fallback timer, which shutdown clears', async () => {
  const { host, service, agent } = await boot()
  service.command(agent, '', [])
  await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'c1' })
  assert.equal(service.fallbackTimers.size, 1)
  await service.shutdown()
  assert.equal(service.fallbackTimers.size, 0)
})

test('reportSummary requires a confirmed, fully settled plan and records the Host-counted checks', async () => {
  const { host, service, agent, state } = await boot()
  const execute = (args, exec = { agent, callId: 'sum-1' }) => host.tool('forge_report_summary').tool.execute(args, exec)
  const args = { delivered: [], checks: [], leftovers: [] }
  await assert.rejects(execute(args), /Forge/)
  await assert.rejects(execute(args, {}), /Forge/)
  service.command(agent, '', [])
  await assert.rejects(execute(args), /confirmed/i)
  service.hello('en', 's1')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'c1' })
  const stages = state().plan.stages.map(stage => ({ ...stage, selected: true, route: null, expectedRoute: routeA }))
  service.append(agent.session, RECORD.planConfirmed, { planId, acceptance: ['tests pass'], stages, at: 2 })
  assert.equal(host.tool('forge_report_summary').options.when({ agent }), true)
  await assert.rejects(execute(args), /settled|finished|结束/i)
  for (const stage of stages) {
    service.append(agent.session, RECORD.stageSettled, { planId, stageId: stage.id, status: 'completed', attempt: 1, route: null, stopReason: 'completed', delivered: [`${stage.id} done`], checks: [{ index: 1, text: `${stage.id} ok`, status: 'passed' }], leftovers: [], at: 3 })
  }
  const value = await execute({ delivered: [{ stageId: 'build', summary: 'built' }], checks: [], leftovers: ['docs later'] })
  assert.equal(value.outcome, 'awaiting-user')
  assert.equal(value.total, 2)
  assert.equal(value.passed, 2)
  assert.equal(state().summary.callId, 'sum-1')
  assert.deepEqual(state().summary.leftovers, ['docs later'])
  // Every argument is optional; an upgrade attempt is ignored and counted.
  const enriched = await execute({ commentary: 'overall fine', checks: [{ stageId: 'build', index: 1, text: 'builds', status: 'failed', reason: 'flaky build' },
    { stageId: 'verify', index: 1, text: 'verified', status: 'skipped' }, { stageId: '', text: 'alternate runtime', status: 'failed' }] }, { agent, callId: 'sum-2' })
  assert.deepEqual(enriched, { outcome: 'awaiting-user', passed: 1, total: 2, extraFailed: 1, leftovers: 1,
    delivered: 2, completed: 2, totalStages: 2, ignored: 1 })
  assert.equal(state().summary.commentary, 'overall fine')
  assert.equal(state().summary.checks.items[0].reason, 'flaky build')
  assert.equal(host.tool('forge_report_summary').tool.parameters.checks.required, undefined, 'checks are optional')
  assert.equal(host.tool('forge_report_summary').tool.parameters.delivered.required, undefined)
})

test('end to end through tools and HTTP: propose, confirm, run guarded children, summarize, accept', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  const subagents = subagentsStub(host)
  services.subagents = subagents
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en', 's1')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  const started = await post(service, '/decide', {
    sessionId: 's1', planId,
    decision: { kind: 'start', stages: [{ id: 'build', selected: true, route: null }, { id: 'verify', selected: true, route: null }] },
  })
  assert.deepEqual(started, { status: 200, body: { ok: true, value: { status: 'accepted', kind: 'start' } } })
  await waitFor(() => state().runs.verify?.status === 'completed', 'both stages to complete')
  assert.equal(subagents.calls.length, 2)
  assert.ok(subagents.calls.every(call => call.outputSchema !== undefined), 'providers with a native reporting capability retain it')
  assert.equal(subagents.modelCalls, 2)
  assert.deepEqual(subagents.calls.map(spec => spec.agentOptions), [routeA, routeA], 'the inherited model is frozen per stage')
  assert.deepEqual(state().runs.build.actualRoute, routeA, 'the pre-step guard records the route really used')
  assert.equal(service.modelGuards.size, 0, 'guards are released once each child result settles')
  await waitFor(() => Object.keys(state().nudged ?? {}).length === 1, 'the all-settled notice')
  assert.equal(state().summary.source, 'host', 'the Host summary exists before the Lead is woken')
  assert.equal(state().summary.callId, `host:${planId}:2:0`)
  const notice = agent.steered.at(-1)
  assert.equal(notice.source.kind, 'forge-mode')
  assert.equal(notice.source.form, 'notice')
  assert.equal(notice.source.summary, 'Forge: 2/2 stages completed · 2/2 acceptance points passed')
  assert.match(notice.content[0].text, /Stage results:/)
  assert.match(notice.content[0].text, /\(2\/2 acceptance points passed\)/)
  assert.match(notice.content[0].text, /Acceptance: 1\/1 passed/)
  assert.match(notice.content[0].text, /```json\n/)
  assert.ok(notice.content[0].text.split('\n')[0].startsWith('[Forge] All selected stages finished'))
  assert.ok(!notice.content[0].text.split('\n')[0].includes('{"'), 'the human first line carries no JSON')
  assert.equal(host.tool('forge_report_summary').options.when({ agent }), true)
  const summary = await host.tool('forge_report_summary').tool.execute({ delivered: [], checks: [], leftovers: [] }, { agent, callId: 'sum-1' })
  assert.deepEqual(summary, { outcome: 'awaiting-user', passed: 2, total: 2, extraFailed: 0, leftovers: 0,
    delivered: 2, completed: 2, totalStages: 2, ignored: 0 })
  assert.deepEqual([state().summary.source, state().summary.callId], ['lead', 'sum-1'], 'the Lead enrichment replaces the Host summary')
  assert.equal(state().history.filter(entry => entry.kind === 'summary').length, 0, 'one round keeps one summary card')
  const accepted = await post(service, '/summary-decision', { sessionId: 's1', planId, decision: { kind: 'accepted' } })
  assert.equal(accepted.body.value.status, 'accepted')
  assert.equal(state().plan.closed, true)
  assert.equal(state().active, true, 'acceptance keeps Forge on for the next request')
})

test('scoped-host stages record only their own live report and recover once when one is missing', async () => {
  let leadTools
  const services = { llm: llmStub(), connection: allowAll, tools: { include: source => { leadTools = source } } }
  const { host, service, agent, state } = await boot({ services })
  const other = host.addAgent(createAgent('unrelated', { origin: 'subagent' }))
  const callers = []
  const disposed = []
  assert.deepEqual(leadTools.getAll(agent), [])
  assert.deepEqual(leadTools.getAll(other), [])
  agent.model = { current: () => routeA }
  services.subagents = {
    getProvider: () => ({ capabilities: { agentOptions: true, depthLimit: true } }),
    async startActivation(spec) {
      assert.equal('outputSchema' in spec, false)
      const child = createAgent(spec.childId, { origin: 'subagent' })
      let tool
      let onResult
      let toolGuard
      child.ctx = { on(name, callback) {
        assert.equal(name, 'tools/result')
        onResult = callback
        return () => { onResult = undefined }
      }, tools: { register(definition) {
        assert.equal(tool, undefined)
        tool = definition
        return () => { disposed.push(child.id) }
      }, guard(callback) { toolGuard = callback; return () => { toolGuard = undefined } } } }
      host.addAgent(child)
      host.emit('agent/created', { agent: child })
      assert.equal(tool.name, 'forge_submit_stage_report')
      assert.deepEqual(leadTools.getAll(child), [])
      const submit = async (payload, caller = child, signal = spec.signal, { fail = false } = {}) => {
        let concludesTurn = false
        const exec = { agent: caller, signal, concludeTurn() { concludesTurn = true } }
        const output = await tool.execute(payload, exec)
        assert.equal(concludesTurn, true)
        onResult(exec, { isError: fail, concludesTurn: !fail })
        return output
      }
      callers.push(submit)
      const stageId = spec.label.replace(/^forge:/, '').replace(/#.*$/, '')
      const result = (async () => {
        await assert.rejects(submit(report(stageId)), /live Forge execution/)
        await host.preStep({ agent: child, modelSelection: spec.agentOptions, signal: spec.signal })
        if (stageId === 'build' && !spec.label.endsWith('-report')) return { stopReason: 'completed', output: [] }
        await assert.rejects(submit(report(stageId), agent), /live Forge execution/)
        await assert.rejects(submit(report(stageId), { ...child }), /live Forge execution/)
        await assert.rejects(submit(report(stageId), child, AbortSignal.abort()), /live Forge execution/)
        await assert.rejects(submit({ delivered: [], checks: [], leftovers: [] }), /numbered stage check/)
        assert.equal(await submit(report(stageId), child, spec.signal, { fail: true }), true)
        assert.equal(toolGuard(), undefined, 'a policy-rejected report does not consume the slot')
        assert.equal(await submit(report(stageId)), true)
        assert.match(toolGuard(), /already recorded/)
        await assert.rejects(submit(report(stageId)), /already recorded/)
        return { stopReason: 'completed', output: [] }
      })()
      return { childId: child.id, result, dispose: async () => undefined }
    },
  }
  service.command(agent, '', [])
  assert.deepEqual(leadTools.getAll(agent).map(tool => tool.name), ['forge_propose_stages'])
  const { planId } = await leadTools.get('forge_propose_stages', agent).execute(proposal(), { agent, callId: 'p1' })
  const started = await service.decide(agent, planId, { kind: 'start', stages: [
    { id: 'build', selected: true }, { id: 'verify', selected: true },
  ] })
  assert.equal(started.status, 'accepted')
  await waitFor(() => state().summary !== null, 'scoped stage reports')
  assert.equal(callers.length, 3, 'the missing first report has exactly one follow-up')
  assert.equal(disposed.length, 3)
  assert.equal(new Set(disposed).size, 3)
  assert.equal(service.modelGuards.size, 0)
  assert.deepEqual(state().summary.checks.items.map(item => [item.status, item.source]), [['passed', 'stage'], ['passed', 'stage']])
  for (const submit of callers) await assert.rejects(submit(report('build')), /live Forge execution/)
  assert.deepEqual(leadTools.getAll(agent).map(tool => tool.name), ['forge_propose_stages', 'forge_report_summary'])
})

test('a terminal failure and its blocked dependent appear once in the Lead summary', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  services.subagents = {
    async startActivation(spec) {
      return {
        childId: spec.childId,
        result: Promise.resolve({ stopReason: 'refusal', output: [{ type: 'text', text: 'synthetic child-only final text' }] }),
        dispose: async () => undefined,
      }
    },
  }
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  const stages = ['build', 'verify'].map(id => ({ id, selected: true, route: null }))
  await service.decide(agent, planId, { kind: 'start', stages })
  await waitFor(() => state().summary !== null, 'the failed round summary')
  assert.equal(agent.steered.length, 2, 'the start and final summary cover the terminal round')
  const notice = agent.steered.at(-1)
  assert.equal(notice.source.summary, 'Forge: 0/2 stages completed · 0/2 acceptance points passed')
  assert.match(notice.content[0].text, /Build \(failed\)[\s\S]*Verify \(blocked\)/)
  assert.doesNotMatch(notice.content[0].text, /synthetic child-only final text/)
  assert.deepEqual(state().summary.delivered.map(item => item.status), ['failed', 'blocked'])
})

test('a user retest checks existing results after a child error without rerunning the failed stage', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  const subagents = subagentsStub(host)
  const start = subagents.startActivation
  subagents.startActivation = async spec => {
    const activation = await start(spec)
    if (spec.label !== 'forge:build#1') return activation
    return {
      ...activation,
      result: activation.result.then(() => ({ stopReason: 'error', output: [{ type: 'text', text: 'synthetic existing result' }] })),
    }
  }
  services.subagents = subagents
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  const stages = ['build', 'verify'].map(id => ({ id, selected: true, route: null }))
  await service.decide(agent, planId, { kind: 'start', stages })
  await waitFor(() => state().summary !== null, 'the failed round summary')
  assert.equal(state().runs.build.reasonCode, 'child_error_without_report')
  assert.deepEqual(subagents.calls.map(spec => spec.label), ['forge:build#1'])
  assert.match(agent.steered.at(-1).content[0].text, /choose Retest in the summary to check existing results/)

  const verification = 'Inspect the existing synthetic result and verify its expected contents'
  const decision = await service.summaryDecision(agent, planId, { kind: 'retest', extraChecks: [verification] })
  assert.equal(decision.status, 'accepted')
  await waitFor(() => state().summary !== null && state().runs['retest-1']?.status === 'completed', 'the retest summary')
  assert.deepEqual(subagents.calls.map(spec => spec.label), ['forge:build#1', 'forge:retest-1#1'])
  const retestPrompt = subagents.calls.at(-1).prompt[0].text
  assert.ok(retestPrompt.includes(verification))
  assert.match(retestPrompt, /Verify the requested checks against the existing work/)
  assert.match(retestPrompt, /Do not create, modify, or delete project files/)
  assert.match(retestPrompt, /Build \(failed\)/)
  assert.equal(state().runs.build.status, 'failed')
  assert.equal(state().runs.build.attempt, 1)
  assert.ok(state().summary.checks.items.some(check => check.stageId === 'retest-1' && check.status === 'passed'))
  assert.ok(state().summary.checks.items.some(check => check.stageId === 'build' && check.status === 'failed'))
})

test('the plan goal replaces a legacy Forge-marked session title', async () => {
  const calls = []
  let current = { title: '[Forge] 用户已开启 Forge 模式。', source: { kind: 'fallback' } }
  const services = {
    llm: llmStub(),
    connection: allowAll,
    sessionTitle: {
      get: () => current,
      rename: (session, title) => {
        calls.push([session.id, title])
        current = { title, source: { kind: 'user' } }
        return { title }
      },
    },
  }
  const { host, service, agent } = await boot({ services })
  service.command(agent, '', [])
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  assert.ok(planId)
  assert.deepEqual(calls, [['s1', 'ship the feature']])
})

test('the Host summary is actionable without a Lead turn: retest, accept, and a late Lead call is refused', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  services.subagents = subagentsStub(host)
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en', 's1')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  await service.decide(agent, planId, { kind: 'start', stages: [{ id: 'build', selected: true, route: null }, { id: 'verify', selected: true, route: null }] })
  await waitFor(() => state().summary?.source === 'host', 'the Host summary')
  assert.deepEqual(state().summary.checks.items.map(item => [item.stageId, item.index, item.status, item.source]), [
    ['build', 1, 'passed', 'stage'],
    ['verify', 1, 'passed', 'stage'],
  ])
  assert.equal(service.fallbackTimers.size, 0, 'a live Client gets the card; no text fallback')
  // Retest straight from the Host summary: the retest round gets its own Host summary.
  const retest = await service.summaryDecision(agent, planId, { kind: 'retest', extraChecks: ['retest ok'] })
  assert.equal(retest.status, 'accepted')
  await waitFor(() => state().summary?.source === 'host' && state().decided === null, 'the retest Host summary')
  assert.equal(state().summary.callId, `host:${planId}:3:0`)
  assert.equal(state().summary.checks.total, 3)
  assert.equal(state().history.filter(entry => entry.kind === 'summary').length, 1, 'the first Host summary is archived with its retest decision')
  assert.equal((await service.summaryDecision(agent, planId, { kind: 'accepted' })).status, 'accepted')
  await assert.rejects(
    host.tool('forge_report_summary').tool.execute({ commentary: 'late' }, { agent, callId: 'late' }),
    /already handled/,
  )
  assert.equal(state().decided.decision, 'accepted', 'a late enrichment cannot reopen a decided round')
})

test('continue with the gate on resumes dependents and ends the round exactly once', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  services.subagents = subagentsStub(host, {
    reportFor: stageId => stageId === 'build'
      ? { ...report(stageId), checks: [{ index: 1, text: 'builds', status: 'failed' }] }
      : report(stageId),
  })
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  await service.updateConfig({ gateOnFailedChecks: true })
  await service.decide(agent, planId, { kind: 'start', stages: [{ id: 'build', selected: true, route: null }, { id: 'verify', selected: true, route: null }] })
  await waitFor(() => state().runs.build?.attention === 'failed_checks', 'build to need attention')
  assert.equal(state().runs.verify, undefined, 'the gate holds the dependent before it starts')
  assert.equal(state().summary, null, 'no summary while the gate holds the round')
  assert.match(agent.steered.at(-1).source.summary, /Build.*reported failed checks/)
  const failure = agent.session.log.find(event => event.type === RECORD.stageSettled && event.data.stageId === 'build')
  host.emit('session/event', agent.session, failure)
  host.emit('session/event', agent.session, failure)
  const wakes = agent.steered.length
  await tick()
  assert.equal(agent.steered.length, wakes, 're-observing the same attempt does not wake the Lead again')
  assert.deepEqual(await service.stageAction(agent, planId, 'build', 'continue'), { status: 'accepted', kind: 'continue' })
  await waitFor(() => state().summary?.source === 'host', 'the Host summary after continue')
  assert.equal(state().runs.verify.status, 'completed')
  assert.equal(agent.steered.length, wakes + 1, 'one all-settled wake, no duplicate')
})

test('continue with the gate off only acknowledges: no second wake and no rebuilt summary', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  services.subagents = subagentsStub(host, {
    reportFor: stageId => stageId === 'build'
      ? { ...report(stageId), checks: [{ index: 1, text: 'builds', status: 'failed' }] }
      : report(stageId),
  })
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  await service.decide(agent, planId, { kind: 'start', stages: [{ id: 'build', selected: true, route: null }, { id: 'verify', selected: true, route: null }] })
  await waitFor(() => state().summary?.source === 'host', 'the Host summary with the gate off')
  const callId = state().summary.callId
  const rounds = state().nudgeRounds[planId] ?? 0
  const wakes = agent.steered.length
  assert.deepEqual(await service.stageAction(agent, planId, 'build', 'continue'), { status: 'accepted', kind: 'continue' })
  assert.equal(state().runs.build.attentionAcknowledged, true)
  await tick()
  assert.equal(agent.steered.length, wakes, 'no second Lead wake')
  assert.equal(state().summary.callId, callId, 'the Host summary is not dropped and rebuilt')
  assert.equal(state().nudgeRounds[planId] ?? 0, rounds, 'no new round')
})

test('a child whose first step uses another model is rejected by the pre-step guard without a model call', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  const subagents = subagentsStub(host, { selection: () => routeB })
  services.subagents = subagents
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en', 's1')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  assert.equal((await service.decide(agent, planId, { kind: 'start', stages: [{ id: 'build', selected: true, route: null }, { id: 'verify', selected: false, route: null }] })).status, 'accepted')
  await waitFor(() => state().runs.build?.status === 'waiting_model', 'the model check pause')
  assert.equal(subagents.calls.length, 1)
  assert.equal(subagents.modelCalls, 0, 'the mismatched step never reached the model')
  assert.deepEqual(state().runs.build.actualRoute, routeB)
  assert.equal(service.modelGuards.size, 0)
  assert.match(agent.steered.at(-1).source.summary, /Build.*waiting for a model choice/)
})

test('a refused subagent connection is recorded and recovered automatically (fault injection)', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  let failures = 1
  const subagents = subagentsStub(host)
  const start = subagents.startActivation
  subagents.startActivation = async spec => {
    if (failures-- > 0) {
      subagents.calls.push(spec)
      throw Object.assign(new Error('synthetic connection refusal'), { code: 'ECONNREFUSED' })
    }
    return start(spec)
  }
  services.subagents = subagents
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en', 's1')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  await service.decide(agent, planId, { kind: 'start', stages: [{ id: 'build', selected: true, route: null }, { id: 'verify', selected: false, route: null }] })
  await waitFor(() => state().runs.build?.status === 'completed', 'the automatic retry')
  assert.equal(state().runs.build.attempt, 2)
  assert.equal(state().runs.build.autoRetries, 1)
  assert.equal(state().runs.build.retryHistory[0].reason, 'network')
  assert.equal(service.modelGuards.size, 0, 'a failed start drops its guard')
  assert.ok(agent.steered.every(message => !message.source.summary?.includes('Build» failed')), 'the automatic retry does not request a user decision')
  const failed = agent.session.log.find(event => event.type === RECORD.stageSettled && event.data.status === 'failed')
  assert.match(failed.data.diagnostic, /synthetic connection refusal/)
})

test('a start rejection after the first child step retains the child and waits instead of retrying', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  const subagents = subagentsStub(host)
  const start = subagents.startActivation
  subagents.startActivation = async spec => {
    const activation = await start(spec)
    await activation.result
    throw Object.assign(new Error('synthetic connection refusal'), { code: 'ECONNREFUSED' })
  }
  services.subagents = subagents
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  await service.decide(agent, planId, { kind: 'start', stages: [{ id: 'build', selected: true, route: null }, { id: 'verify', selected: false, route: null }] })
  await waitFor(() => state().runs.build?.status === 'interrupted', 'the unconfirmed child outcome')
  assert.equal(state().runs.build.reasonCode, 'result_unknown')
  assert.equal(state().runs.build.childSessionId, subagents.calls[0].childId)
  assert.equal(subagents.calls.length, 1)
  assert.equal(subagents.modelCalls, 1)
  assert.equal(service.modelGuards.size, 0)
  assert.equal(service.scheduler.heldLeases().length, 0)
  assert.equal(agent.session.log.some(event => event.type === RECORD.stageRetryScheduled), false)
})

function restoredSession(id, home, { runningStage = 'build', closed = false, active = true } = {}) {
  const session = createSession(id, { cwd: home })
  const planId = 'plan-restored'
  const stages = proposal().stages.map(stage => ({ ...stage, dependencies: stage.dependencies ?? [], selected: true, route: null, expectedRoute: routeA }))
  appendPluginRecord(session, RECORD.mode, { active: true })
  appendPluginRecord(session, RECORD.planProposed, { planId, callId: 'c', goal: 'g', acceptance: ['a'], stages, proposedAt: Date.now() })
  appendPluginRecord(session, RECORD.planConfirmed, { planId, acceptance: ['a'], stages, at: 2 })
  appendPluginRecord(session, RECORD.stageStarted, { planId, stageId: runningStage, attempt: 1, route: routeA, expectedRoute: routeA, childSessionId: 'old-child', at: 3 })
  if (closed) appendPluginRecord(session, RECORD.planDecision, { planId, kind: 'off', at: 4 })
  if (!active) appendPluginRecord(session, RECORD.mode, { active: false })
  return session
}

test('after a restart init marks orphaned work interrupted and an explicit retry can finish it', async () => {
  const home = tempHome()
  const agent = createAgent('s1', { session: restoredSession('s1', home), agentOptions: { locale: 'en' } })
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, state } = await boot({ services, agents: [agent] })
  const subagents = subagentsStub(host)
  services.subagents = subagents
  const interruptedRecords = () => agent.session.log.filter(event => event.type === RECORD.stageSettled && event.data.stopReason === 'interrupted')
  const interrupted = interruptedRecords()
  assert.equal(interrupted.length, 1)
  assert.ok(interrupted.every(event => event.data.attempt === 1), 'only the orphaned attempt is interrupted')
  assert.match(interrupted[0].data.diagnostic, /restarted/)
  assert.equal(interrupted[0].data.childSessionId, 'old-child')
  assert.equal(state().runs.build.reasonCode, 'restarted')
  assert.equal(agent.session.log.some(event => event.type === RECORD.stageRetryScheduled), false)
  service.reconcileInterrupted(agent)
  await host.preStep({ agent, signal: new AbortController().signal })
  assert.equal(interruptedRecords().length, 1, 'reconciliation is one-shot per restored session')
  assert.equal(state().runs.build.status, 'interrupted')
  assert.equal(subagents.calls.length, 0)
  assert.deepEqual(await service.stageAction(agent, state().plan.planId, 'build', 'retry'), { status: 'accepted', kind: 'retry' })
  await waitFor(() => state().runs.verify?.status === 'completed', 'the recovered plan to finish')
  assert.equal(state().runs.build.attempt, 2, 'the recovery is a new attempt')
  assert.deepEqual(state().runs.build.retryHistory.map(({ trigger, reason, reasonCode }) => ({ trigger, reason, reasonCode })), [
    { trigger: 'manual', reason: 'user_requested', reasonCode: 'restarted' },
  ])
  assert.equal(interruptedRecords().length, 1)
})

test('agent/created reconciles a session restored after init; closed or inactive plans are left alone', async () => {
  const { host, service, home } = await boot({ services: { llm: llmStub() } })
  const blocked = []
  service.scheduler.scheduleRecovery = (...args) => { blocked.push(args) }
  const closed = createAgent('closed', { session: restoredSession('closed', home, { closed: true }) })
  const inactive = createAgent('inactive', { session: restoredSession('inactive', home, { active: false }) })
  const child = createAgent('child', { origin: 'subagent' })
  for (const agent of [closed, inactive, child]) {
    host.addAgent(agent)
    host.emit('agent/created', { agent })
  }
  for (const agent of [closed, inactive]) {
    assert.equal(agent.session.log.some(event => event.type === RECORD.stageSettled), false, `${agent.id} is untouched`)
  }
  assert.equal(blocked.length, 0)
  const resumed = createAgent('resumed', { session: restoredSession('resumed', home) })
  host.addAgent(resumed)
  host.emit('agent/created', { agent: resumed })
  assert.equal(resumed.session.log.filter(event => event.type === RECORD.stageSettled).length, 1)
  assert.deepEqual(blocked.map(args => args.slice(1)), [['plan-restored', 'build']])
  // A reconciliation that throws is logged, never propagated to the Host.
  service.reconcileInterrupted = () => { throw new Error('boom') }
  service.resumeNudge = () => { throw new Error('boom too') }
  host.emit('agent/created', { agent: resumed })
  assert.deepEqual(host.logs.warn.slice(-2).map(args => args[0]), ['forge-mode: created-agent reconciliation failed %o', 'forge-mode: resume nudge failed %o'])
})

test('a disposed agent or an aborted turn stops its scheduler run', async () => {
  const { host, service, agent } = await boot()
  const aborted = []
  service.scheduler.abortSession = (session, options) => { aborted.push([session.id, options]) }
  host.emit('agent/disposed', { agent })
  host.emit('session/event', agent.session, { type: 'turn/end', data: { reason: { kind: 'aborted' } } })
  host.emit('session/event', agent.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  assert.deepEqual(aborted, [['s1', { preserveWaits: false }], ['s1', undefined]])
})

test('preflight validates each route, reports llm failures and passes reasoning effort through', async () => {
  const seen = []
  const services = { llm: llmStub({ resolveCallConfig: async requested => {
    seen.push(requested)
    if (requested.model === 'gone') throw new Error('model gone')
    return requested
  } }) }
  const { service, agent } = await boot({ services })
  assert.deepEqual(await service.preflight(agent, 'nope'), { results: [] })
  const { results } = await service.preflight(agent, [null, undefined, 7, { provider: 'p' }, { reasoningEffort: 'high' }, { ...routeA, reasoningEffort: 'high' }, { provider: 'p', model: 'gone' }])
  assert.deepEqual(results.slice(0, 2), [{ ok: true }, { ok: true }])
  assert.equal(results[2].ok, false)
  assert.match(results[2].reason, /routes\[2\]|2/)
  assert.match(results[3].reason, /provider/)
  assert.match(results[4].reason, /reasoningEffort/)
  assert.deepEqual(results[5], { ok: true })
  assert.deepEqual(results[6], { ok: false, reason: 'model gone' })
  assert.deepEqual(seen, [{ ...routeA, reasoningEffort: 'high' }, { provider: 'p', model: 'gone' }])
  delete services.llm
  assert.deepEqual(await service.preflightOne(null), { ok: true })
  assert.equal((await service.preflightOne(routeA)).ok, false, 'no routing service means no confirmation')
})

test('models and modelInfo degrade per provider instead of failing the catalog', async () => {
  const services = { llm: llmStub() }
  const { service, agent } = await boot({ services })
  agent.model = { current: () => routeA }
  const catalog = await service.models(agent)
  assert.deepEqual(catalog.current, routeA)
  assert.deepEqual(catalog.providers[0].models, [{ id: 'model-a', name: 'Model A', description: 'fast' }, { id: 'model-b', name: 'model-b' }])
  assert.equal(catalog.providers[1].error, 'catalog offline')
  assert.deepEqual(await service.modelInfo(agent, 'test-provider', 'model-a'), {
    efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'High', description: 'slow' }], defaultEffort: 'low',
  })
  services.llm = llmStub({ listProviders: () => { throw new Error('no providers') }, resolveModelInfo: async () => { throw new Error('info down') } })
  assert.deepEqual(await service.models(agent), { current: routeA, providers: [], unsupported: true, error: 'no providers' })
  assert.deepEqual(await service.modelInfo(agent, 'p', 'm'), { efforts: [], defaultEffort: null, error: 'info down' })
  services.llm = llmStub({ resolveModelInfo: async () => ({}) })
  assert.deepEqual(await service.modelInfo(agent, 'p', 'm'), { efforts: [], defaultEffort: null })
  delete services.llm
  assert.equal((await service.models(agent)).unsupported, true)
  assert.match((await service.modelInfo(agent, 'p', 'm')).error, /routing|model/i)
})

test('DSH 0.3 passes the authenticated peer through the registered settings route', async () => {
  let route
  const services = {
    connection: { admit: () => assert.fail('the web server already admitted the request') },
    webServer: { register(spec) { route = spec; return () => {} } },
  }
  const { service } = await boot({ services })
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  const request = async (method, identity) => {
    const req = Readable.from([Buffer.from(JSON.stringify({ patch: { maxParallel: 2 } }))])
    Object.assign(req, { method, url: '/dsh-forge/config', headers: { 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    const res = { writeHead(status) { this.status = status }, end(body) { this.value = JSON.parse(body) } }
    await route.handler(req, res, identity)
    return res
  }
  const before = service.config().maxParallel
  assert.equal((await request('GET', peer)).value.maxParallel, before)
  assert.equal((await request('POST', undefined)).status, 403)
  assert.equal(service.config().maxParallel, before)
  assert.equal((await request('POST', peer)).status, 200)
  assert.equal((await request('GET', peer)).value.maxParallel, 2)
})

test('HTTP config, hello and health routes read and persist through the real config store', async () => {
  const { service, home } = await boot({ services: { connection: allowAll } })
  const read = await get(service, '/config')
  assert.equal(read.status, 200)
  assert.equal(read.body.configPath, path.join(home, 'storages', 'dsh-forge', 'config.json'))
  const written = await post(service, '/config', { patch: { maxParallel: 2 } })
  assert.equal(written.status, 200)
  assert.equal(written.body.maxParallel, 2)
  assert.equal(JSON.parse(fs.readFileSync(read.body.configPath, 'utf8')).maxParallel, 2, 'the update is flushed to disk')
  assert.equal((await post(service, '/config', { maxStages: 5 })).body.maxStages, 5, 'a bare patch object is accepted')
  const rejected = await post(service, '/config', { patch: { artifacts: { dir: '../outside' } } })
  assert.equal(rejected.status, 500)
  assert.match(rejected.body.error.message, /relative path/)
  const hello = await post(service, '/hello', { locale: 'en-US', sessionId: 's1' })
  assert.deepEqual(hello.body, { ok: true, version: VERSION, presenceIntervalMs: 45000 })
  assert.equal(service.clientLocale, 'en-US')
  assert.equal(service.clientCount(), 1)
  assert.equal(service.clientCount('s1'), 1)
  assert.equal(service.clientCount('other'), 0)
  const health = await get(service, '/health')
  assert.equal(health.body.capabilities.authenticatedHttp, true)
  assert.equal(health.body.clients, 1)
})

test('HTTP session routes refuse offline sessions and dispatch live ones', async () => {
  const executed = []
  const services = {
    connection: allowAll,
    llm: llmStub(),
    commands: { register: () => () => {}, execute: async (agent, line, attachments, signal) => {
      executed.push([agent.id, line, attachments, signal instanceof AbortSignal])
      return { kind: 'success', text: 'ran' }
    } },
  }
  const { host, service, agent } = await boot({ services })
  const offline = { ok: false, error: { message: service.hostText(null, 'offline') } }
  for (const [url, body] of [['/command', { sessionId: 'ghost', line: '/forge' }], ['/preflight', { sessionId: 'ghost' }], ['/decide', { sessionId: 'ghost' }], ['/summary-decision', {}], ['/stage-action', { sessionId: 7 }]]) {
    assert.deepEqual((await post(service, url, body)).body, offline, url)
  }
  for (const url of ['/models?sessionId=ghost', '/model-info']) assert.deepEqual((await get(service, url)).body, offline, url)
  const child = createAgent('child', { origin: 'subagent' })
  host.addAgent(child)
  assert.deepEqual((await post(service, '/decide', { sessionId: 'child' })).body, offline, 'subagent sessions are never addressable')
  assert.deepEqual((await post(service, '/wake-summary', { sessionId: 'ghost' })).body.value.status, 'refused')

  assert.match((await post(service, '/command', { sessionId: 's1', line: 'rm -rf /' })).body.error.message, /forge/i)
  assert.deepEqual((await post(service, '/command', { sessionId: 's1', line: '/forge status' })).body, { ok: true, value: { kind: 'success', text: 'ran' } })
  assert.deepEqual(executed, [['s1', '/forge status', [], true]])
  const preflight = await post(service, '/preflight', { sessionId: 's1', routes: [routeA, 3] })
  assert.deepEqual(preflight.body.value.results.map(item => item.ok), [true, false])
  agent.model = { current: () => routeA }
  assert.deepEqual((await get(service, '/models?sessionId=s1')).body.value.current, routeA)
  assert.equal((await get(service, '/model-info?sessionId=s1&provider=test-provider&model=model-a')).body.value.defaultEffort, 'low')
  assert.equal((await post(service, '/decide', { sessionId: 's1', planId: 'none', decision: { kind: 'cancel' } })).body.value.status, 'settled')
  assert.equal((await post(service, '/summary-decision', { sessionId: 's1', planId: 'none', decision: { kind: 'accepted' } })).body.value.status, 'settled')
  assert.deepEqual((await post(service, '/stage-action', { sessionId: 's1', planId: 'none', stageId: 'a', action: 'retry' })).body.value, { status: 'refused', reason: 'Plan not found. Refresh the chat.' })
  assert.equal((await post(service, '/wake-summary', { sessionId: 's1', planId: 'none' })).body.value.status, 'settled')
  delete services.commands
  assert.deepEqual((await post(service, '/command', { sessionId: 's1', line: '/forge' })).body.error.message, service.hostText(null, 'commandsUnavailable'))
})

test('HTTP rejects non-loopback callers, unknown routes and malformed or oversized bodies', async () => {
  const { service } = await boot({ services: { connection: allowAll } })
  assert.equal((await invokeHttp(service, { remoteAddress: '10.0.0.8' })).status, 403)
  assert.equal((await invokeHttp(service, { remoteAddress: '::ffff:127.0.0.1', method: 'GET', url: '/dsh-forge/health' })).status, 200)
  assert.equal((await invokeHttp(service, { method: 'GET', url: '/elsewhere' })).status, 404)
  assert.equal((await invokeHttp(service, { method: 'GET', url: '/dsh-forge/nothing' })).status, 404)
  assert.equal((await post(service, '/nothing', {})).status, 404)
  assert.equal((await invokeHttp(service, { method: 'DELETE', url: '/dsh-forge/config' })).status, 404)
  const malformed = await invokeHttp(service, { url: '/dsh-forge/hello', body: '{not json' })
  assert.equal(malformed.status, 400)
  const huge = await invokeHttp(service, { url: '/dsh-forge/hello', body: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }) })
  assert.equal(huge.status, 400)
  assert.match(huge.body.error.message, /body too large/)
  assert.deepEqual((await invokeHttp(service, { url: '/dsh-forge/hello', body: '   ' })).body.ok, true, 'an empty body is an empty object')
})

test('HTTP handler failures become a 500 JSON error and are logged (fault injection)', async () => {
  const { host, service } = await boot({ services: { connection: allowAll } })
  service.decide = async () => { throw new Error('decide crashed') }
  const failed = await post(service, '/decide', { sessionId: 's1', planId: 'p', decision: { kind: 'cancel' } })
  assert.deepEqual(failed, { status: 500, body: { ok: false, error: { message: 'decide crashed' } } })
  assert.match(host.logs.warn.at(-1)[0], /http handler failed/)
  // A socket that is already gone does not turn into an unhandled throw.
  const res = { writeHead() { throw new Error('socket closed') }, end() {} }
  assert.doesNotThrow(() => service.sendJson(res, 200, { ok: true }))
})

/* ------------------------------------------------- W3-A reliability */

/** A confirmed plan whose stages were never started (DSH stopped while they queued). */
function pendingSession(id, home, { stopped = false, summary = false } = {}) {
  const session = createSession(id, { cwd: home })
  const planId = 'plan-pending'
  const stages = proposal().stages.map(stage => ({ ...stage, dependencies: stage.dependencies ?? [], selected: true, route: null, expectedRoute: routeA }))
  appendPluginRecord(session, RECORD.mode, { active: true })
  appendPluginRecord(session, RECORD.planProposed, { planId, callId: 'c', goal: 'g', acceptance: ['a'], stages, proposedAt: Date.now() })
  appendPluginRecord(session, RECORD.planConfirmed, { planId, acceptance: ['a'], stages, at: 2 })
  appendPluginRecord(session, RECORD.stageQueued, { planId, stageId: 'build', reason: 'capacity', blockedBy: [], queuedSince: 3, at: 3 })
  if (stopped) appendPluginRecord(session, RECORD.stageAction, { planId, stageId: '*', action: 'stop', at: 4 })
  if (summary) appendPluginRecord(session, RECORD.summary, { planId, callId: 'sum', delivered: [], checks: { items: [] }, leftovers: [], at: 5 })
  return session
}

test('after a restart a confirmed plan with only ready pending stages resumes on its own', async () => {
  const home = tempHome()
  const agent = createAgent('s1', { session: pendingSession('s1', home), agentOptions: { locale: 'en' } })
  const services = { llm: llmStub(), connection: allowAll }
  const holder = {}
  // The stub needs the booted host; a start issued during init waits for it.
  services.subagents = { async startActivation(spec) {
    while (holder.stub === undefined) await tick()
    return holder.stub.startActivation(spec)
  } }
  const { host, state } = await boot({ services, agents: [agent] })
  holder.stub = subagentsStub(host)
  await waitFor(() => state().runs.verify?.status === 'completed', 'the resumed plan to finish')
  assert.equal(state().runs.build.attempt, 1)
  assert.equal(state().runs.build.queueReason, null)
  assert.equal(agent.session.log.filter(event => event.type === RECORD.stageSettled && event.data.status === 'interrupted').length, 0)
})

test('a stopped plan or one that already has a summary is not resumed after a restart', async () => {
  const home = tempHome()
  const stopped = createAgent('stopped', { session: pendingSession('stopped', home, { stopped: true }) })
  const summarized = createAgent('summarized', { session: pendingSession('summarized', home, { summary: true }) })
  const resumed = []
  const { service } = await boot({ services: { llm: llmStub() }, agents: [stopped, summarized] })
  service.scheduler.resume = (...args) => resumed.push(args)
  for (const agent of [stopped, summarized]) service.reconcileInterrupted(agent)
  assert.deepEqual(resumed, [])
  assert.equal(service.state(stopped.session).plan.stopped, true)
})

test('HTTP and typert expose held write leases and a confirmed force release', async () => {
  const { service } = await boot({ services: { connection: allowAll } })
  const lease = { sessionId: 'other', planId: 'plan-x', stageId: 'w', writeScope: null, heldSince: 1, heldMs: 2, running: false, stopped: true }
  service.scheduler.heldLeases = () => [lease]
  const calls = []
  service.scheduler.forceReleaseLease = (planId, stageId) => { calls.push([planId, stageId]); return { ...lease, agent: undefined } }
  assert.deepEqual((await get(service, '/write-leases')).body, { ok: true, value: { leases: [lease] } })
  assert.equal((await post(service, '/release-lease', { sessionId: 's1', planId: 'plan-x', stageId: 'w' })).body.value.status, 'refused')
  assert.equal((await post(service, '/release-lease', { sessionId: 'ghost', planId: 'plan-x', stageId: 'w', confirm: true })).body.value.status, 'refused')
  assert.deepEqual(calls, [])
  assert.deepEqual((await post(service, '/release-lease', { sessionId: 's1', planId: 'plan-x', stageId: 'w', confirm: true })).body.value, { status: 'accepted', kind: 'release-lease' })
  assert.deepEqual(calls, [['plan-x', 'w']])
  const descriptor = forgeDescriptors.find(item => item.method === 'writeLeases')
  assert.deepEqual(descriptor.result.create().parse(service.writeLeases()), { leases: [lease] })
  const release = forgeDescriptors.find(item => item.method === 'releaseLease')
  const confirm = release.parameters.find(parameter => parameter.name === 'confirm').codec.create()
  assert.equal(confirm.parse(true), true)
  assert.throws(() => confirm.parse('yes'))
})

test('the real scheduler keeps its write leases on the service instance', async () => {
  const first = await boot()
  const second = await boot()
  assert.notEqual(first.service.scheduler.writeLeases, second.service.scheduler.writeLeases)
  assert.deepEqual(first.service.writeLeases(), { leases: [] })
})

/* ------------------------------------------------- W3-A review fixes */

/** Two independent stages: `a` was running and `b` waited for capacity when DSH stopped. */
function mixedSession(id, home, { stopped = false } = {}) {
  const session = createSession(id, { cwd: home })
  const planId = 'plan-mixed'
  const stages = ['a', 'b'].map(stageId => ({ id: stageId, title: stageId, description: stageId, acceptance: ['ok'], dependencies: [], selected: true, route: null, expectedRoute: routeA, writeScope: `${stageId}/**` }))
  appendPluginRecord(session, RECORD.mode, { active: true })
  appendPluginRecord(session, RECORD.planProposed, { planId, callId: 'c', goal: 'g', acceptance: ['a'], stages, proposedAt: Date.now() })
  appendPluginRecord(session, RECORD.planConfirmed, { planId, acceptance: ['a'], stages, at: 2 })
  appendPluginRecord(session, RECORD.stageStarted, { planId, stageId: 'a', attempt: 1, route: routeA, expectedRoute: routeA, childSessionId: 'old-child', at: 3 })
  appendPluginRecord(session, RECORD.stageQueued, { planId, stageId: 'b', reason: 'capacity', blockedBy: [], queuedSince: 3, at: 3 })
  if (stopped) appendPluginRecord(session, RECORD.stageAction, { planId, stageId: '*', action: 'stop', at: 4 })
  return session
}

test('after a restart a ready pending stage resumes even when the interrupted one gets no retry', async () => {
  const home = tempHome()
  const agent = createAgent('s1', { session: mixedSession('s1', home), agentOptions: { locale: 'en' } })
  const holder = {}
  const services = { llm: llmStub(), connection: allowAll, subagents: { async startActivation(spec) {
    while (holder.stub === undefined) await tick()
    return holder.stub.startActivation(spec)
  } } }
  const { host, state } = await boot({ services, agents: [agent], config: { locale: 'en', autoRetry: false } })
  holder.stub = subagentsStub(host)
  await waitFor(() => state().runs.b?.status === 'completed', 'the pending sibling to run')
  assert.deepEqual([state().runs.a.status, state().runs.a.stopReason], ['interrupted', 'interrupted'])
  assert.equal(agent.session.log.some(event => event.type === RECORD.stageRetryScheduled), false)
  assert.deepEqual(holder.stub.calls.map(spec => spec.label), ['forge:b#1'])
})

test('after a restart a stopped plan settles its orphaned running stage as stopped and starts nothing', async () => {
  const home = tempHome()
  const agent = createAgent('s1', { session: mixedSession('s1', home, { stopped: true }), agentOptions: { locale: 'en' } })
  const calls = []
  const services = { llm: llmStub(), connection: allowAll, subagents: { async startActivation(spec) { calls.push(spec); throw new Error('must not start') } } }
  const { service, state } = await boot({ services, agents: [agent], config: { locale: 'en', autoRetry: true } })
  await tick()
  const run = state().runs.a
  assert.deepEqual([run.status, run.stopReason, run.diagnostic], ['interrupted', 'aborted', service.hostText(agent, 'restartedStopped')])
  assert.equal(state().runs.b?.status ?? 'pending', 'pending')
  assert.equal(agent.session.log.some(event => event.type === RECORD.stageRetryScheduled), false)
  assert.equal(service.scheduler.hasRun(agent.session), false)
  assert.deepEqual(calls, [])
})

test('after a restart a stopped plan cancels a durable retry wait instead of arming it', async () => {
  const home = tempHome()
  const session = mixedSession('s1', home)
  appendPluginRecord(session, RECORD.stageSettled, { planId: 'plan-mixed', stageId: 'a', status: 'failed', stopReason: 'error', attempt: 1, delivered: [], checks: [], leftovers: [], at: 5 })
  appendPluginRecord(session, RECORD.stageRetryScheduled, { planId: 'plan-mixed', stageId: 'a', attempt: 2, autoRetries: 1, route: routeA, expectedRoute: routeA, retryAt: 6, at: 5 })
  appendPluginRecord(session, RECORD.stageAction, { planId: 'plan-mixed', stageId: '*', action: 'stop', at: 7 })
  const agent = createAgent('s1', { session, agentOptions: { locale: 'en' } })
  const calls = []
  const services = { llm: llmStub(), connection: allowAll, subagents: { async startActivation(spec) { calls.push(spec); throw new Error('must not start') } } }
  const { state } = await boot({ services, agents: [agent] })
  await tick()
  assert.deepEqual([state().runs.a.status, state().runs.a.stopReason], ['interrupted', 'aborted'])
  assert.deepEqual(calls, [])
})

test('an in-plan rework reruns only the selected stages and their dependents under the same planId', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  const subagents = subagentsStub(host)
  services.subagents = subagents
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en')
  const plan = {
    goal: 'ship the feature',
    acceptance: ['tests pass'],
    stages: [
      { id: 'build', title: 'Build', description: 'build it', acceptance: ['builds'] },
      { id: 'verify', title: 'Verify', description: 'verify it', acceptance: ['verified'], dependencies: ['build'] },
      { id: 'docs', title: 'Docs', description: 'write docs', acceptance: ['documented'] },
    ],
  }
  const { planId } = await host.tool('forge_propose_stages').tool.execute(plan, { agent, callId: 'call-1' })
  const started = await service.decide(agent, planId, {
    kind: 'start', stages: plan.stages.map(stage => ({ id: stage.id, selected: true, route: null })),
  })
  assert.equal(started.status, 'accepted')
  await waitFor(() => state().summary?.source === 'host', 'the first Host summary')
  assert.equal(subagents.calls.length, 3)
  const rework = await service.summaryDecision(agent, planId, { kind: 'rework', stageIds: ['build'], feedback: 'fix the build' })
  assert.equal(rework.status, 'accepted')
  await waitFor(() => state().summary?.source === 'host' && state().runs.build?.attempt === 2, 'the rework summary')
  assert.equal(state().plan.planId, planId, 'no new plan')
  assert.equal(state().runs.build.attempt, 2)
  assert.equal(state().runs.verify.attempt, 2, 'the dependent reran')
  assert.equal(state().runs.docs.attempt, 1, 'the unrelated stage kept its result')
  assert.equal(subagents.calls.length, 5, 'only build and verify ran again')
  const archived = state().history.filter(entry => entry.kind === 'summary').at(-1)
  assert.equal(archived.decided.decision, 'rework')
  assert.deepEqual(archived.decided.stageIds, ['build', 'verify'])
})

test('a proposed plan exposes remembered routes/acceptance and preset routes in the view', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({
    services,
    config: {
      locale: 'en',
      memory: { stages: [{ id: 'build', title: 'Build', route: routeA, acceptance: ['remembered build'], at: 1 }], roles: {} },
      presets: { economy: routeB, balanced: null, quality: null },
    },
  })
  services.subagents = subagentsStub(host)
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  const memory = state().plan.memory
  assert.equal(state().plan.planId, planId)
  assert.deepEqual(memory.stages.build.route, routeA)
  assert.deepEqual(memory.stages.build.acceptance, ['remembered build'])
  assert.deepEqual(memory.presets.economy, routeB)
  assert.equal(memory.presets.quality, null)
})

test('fix after a failed retest reruns the work first and then the retest, in order', async () => {
  const services = { llm: llmStub(), connection: allowAll }
  const { host, service, agent, state } = await boot({ services })
  const subagents = subagentsStub(host)
  services.subagents = subagents
  agent.model = { current: () => routeA }
  service.command(agent, '', [])
  service.hello('en')
  const { planId } = await host.tool('forge_propose_stages').tool.execute(proposal(), { agent, callId: 'call-1' })
  await service.decide(agent, planId, {
    kind: 'start', stages: [{ id: 'build', selected: true, route: null }, { id: 'verify', selected: true, route: null }],
  })
  await waitFor(() => state().summary?.source === 'host', 'the first Host summary')
  assert.equal((await service.summaryDecision(agent, planId, { kind: 'retest', extraChecks: ['retest check'] })).status, 'accepted')
  await waitFor(() => state().summary?.source === 'host' && state().summary.checks.total === 3, 'the retest summary')
  // Simulate the retest stage reporting a failed check.
  service.append(agent.session, RECORD.summary, {
    planId, callId: 'failed-retest', delivered: [],
    checks: { items: [{ stageId: 'retest-1', index: 1, text: 'retest check', status: 'failed', source: 'stage' }] },
    extraChecks: { items: [] }, leftovers: [], at: Date.now(),
  })
  assert.equal(state().summary.checks.items[0].status, 'failed')
  const before = subagents.calls.length
  const fix = await service.summaryDecision(agent, planId, { kind: 'fix' })
  assert.equal(fix.status, 'accepted')
  assert.equal(fix.kind, 'fix')
  assert.equal(subagents.calls.length, before, 'repair agents wait until the new plan is confirmed')
  assert.match(agent.steered.at(-1).source.summary, /rework requested/, 'the Lead receives a visible repair notice')
  const repairPlan = {
    goal: 'repair failed acceptance checks',
    acceptance: ['retest check'],
    stages: [
      { id: 'repair', title: 'Repair', description: 'fix the failing behavior', acceptance: ['retest check'] },
      { id: 'verify-repair', title: 'Verify repair', description: 'verify the repaired behavior', acceptance: ['repair verified'], dependencies: ['repair'] },
    ],
  }
  const { planId: repairPlanId } = await host.tool('forge_propose_stages').tool.execute(repairPlan, { agent, callId: 'repair-plan' })
  assert.notEqual(repairPlanId, planId)
  assert.equal(state().summary, null, 'the prior summary is archived when the repair plan is proposed')
  assert.equal(state().plan.goal, repairPlan.goal)
  await service.decide(agent, repairPlanId, { kind: 'start', stages: [{ id: 'repair', selected: true, route: routeA }, { id: 'verify-repair', selected: true, route: routeA }] })
  await waitFor(() => state().summary?.source === 'host', 'the repair summary')
  assert.equal(subagents.calls.length, before + 2, 'the confirmed repair plan launches its assigned agents')
  assert.equal(subagents.calls.at(-1).agentOptions.model, routeA.model)
  assert.equal(state().decided, null, 'the repair loop remains open until user acceptance')
})

test('HTTP and typert return one full archived card on demand', async () => {
  const { service, agent } = await boot({ services: { connection: allowAll } })
  const session = agent.session
  const stages = proposal().stages.map(item => ({ ...item, selected: true, route: null }))
  appendPluginRecord(session, RECORD.mode, { active: true })
  appendPluginRecord(session, RECORD.planProposed, { planId: 'plan-old', callId: 'call-old', goal: 'g', acceptance: ['a'], stages: proposal().stages, proposedAt: 1 })
  appendPluginRecord(session, RECORD.planConfirmed, { planId: 'plan-old', acceptance: ['a'], stages, at: 2 })
  appendPluginRecord(session, RECORD.stageStarted, { planId: 'plan-old', stageId: 'build', attempt: 1, route: null, at: 3 })
  appendPluginRecord(session, RECORD.stageSettled, { planId: 'plan-old', stageId: 'build', status: 'completed', attempt: 1, delivered: ['the full report text'], checks: [], leftovers: [], at: 4 })
  appendPluginRecord(session, RECORD.summary, { planId: 'plan-old', callId: 'sum-old', delivered: [], checks: { items: [] }, leftovers: [], at: 5 })
  appendPluginRecord(session, RECORD.summaryDecision, { planId: 'plan-old', decision: 'accepted', at: 6 })
  appendPluginRecord(session, RECORD.planProposed, { planId: 'plan-new', callId: 'call-new', goal: 'g2', acceptance: ['a'], stages: proposal().stages, proposedAt: 7 })
  const state = service.state(session)
  assert.equal(state.history.find(item => item.kind === 'plan').runs.build.delivered[0], 'the full report text')
  const response = await get(service, '/history?sessionId=s1&planId=plan-old&callId=call-old')
  assert.equal(response.body.ok, true)
  assert.equal(response.body.value.entry.kind, 'plan')
  assert.deepEqual(response.body.value.entry.runs.build.delivered, ['the full report text'])
  assert.equal(response.body.value.entry.plan.planId, 'plan-old')
  assert.deepEqual((await get(service, '/history?sessionId=ghost&planId=plan-old')).body, {
    ok: false, error: { message: service.hostText(null, 'offline') },
  })
  assert.equal((await get(service, '/history?sessionId=s1&planId=missing')).body.value.entry, null)
  const descriptor = forgeDescriptors.find(item => item.method === 'historyEntry')
  const parsed = descriptor.result.create().parse({ entry: { plan: { planId: 'plan-old' } } })
  assert.equal(parsed.entry.plan.planId, 'plan-old')
})
