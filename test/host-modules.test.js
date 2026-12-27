import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import fs from 'node:fs/promises'
import path from 'node:path'
import manifest from '../package.json' with { type: 'json' }
register('./resolve-hooks.mjs', import.meta.url)
const service = await import('../lib/service.js')
const { installMethods } = await import('../lib/host/shared.js')
const modelGuard = await import('../lib/host/model-guard.js')
const root = path.resolve(import.meta.dirname, '..')
const { ForgeModeService } = service

// The methods each lib/host module installs on ForgeModeService.
const METHODS = {
  'state.js': ['state', 'hostText', 'safeState', 'historyEntry', 'loggedActive', 'active', 'isRoot', 'isLive', 'append', 'noticeSummary', 'steer', 'sessionTitles', 'repairSessionTitle', 'observeUserMessageForTitle'],
  'artifact-export.js': ['observeSessionEvent', 'exportArtifacts', 'exportCurrentPlan', 'recordArtifactResult'],
  'model-guard.js': ['checkStageRoute', 'checkChildModel', 'startGuardedActivation'],
  'mode.js': ['stopScheduler', 'set', 'closeOpenPlan', 'setInner', 'reconcileInterrupted', 'resumeReadyStages'],
  'commands.js': ['registerCommands', 'command', 'subcommand', 'useTemplate', 'request', 'queueRequest', 'replanRequest', 'acceptSummary', 'summaryCommand', 'stageCommand', 'outcome', 'summaryPending', 'roundRunning', 'progressCounts', 'progressText', 'nextStep', 'statusText', 'doctorText', 'doctorJson', 'leaseText', 'deliverRequest', 'deliverQueuedRequests'],
  'tools.js': ['registerTools', 'registerStageReport', 'proposeStages', 'reportSummary'],
  'fallback-questions.js': ['schedule', 'scheduleOnce', 'scheduleTextFallback', 'askStages', 'scheduleSummaryFallback', 'askSummary', 'scheduleAttentionFallback', 'askAttention', 'attentionTarget', 'askStageAttention', 'attentionOptions', 'attentionQuestion', 'routeLabel', 'attentionMarkdown', 'applyAttentionChoice', 'askNudgeAttention', 'planMarkdown', 'summaryMarkdown', 'cancelFallbackQuestions', 'cancelFallbackTimers', 'questionSignal'],
  'decisions.js': ['saveTemplate', 'decide', 'summaryDecision', 'stageAction', 'writeLeases', 'releaseLease'],
  'models.js': ['currentRoute', 'preflightOne', 'preflight', 'models', 'modelInfo'],
  'remote.js': ['clientOnline', 'clientCount', 'config', 'updateConfig', 'resumeAfterGateOff', 'hello', 'waitingForClient', 'transport', 'health', 'noteTransport', 'registerTypert'],
  'nudge.js': ['scheduleStageNotices', 'sendStageNotices', 'resetNudge', 'clearNudgeRetry', 'scheduleNudgeRetry', 'nudgeEligible', 'writeHostSummary', 'settledCopy', 'nudgeSummary', 'resumeNudge', 'wakeSummary'],
  'http-router.js': ['registerHttp', 'agentFor', 'handleHttp', 'readBody', 'sendJson'],
}

test('ForgeModeService installs every method from the Host modules', () => {
  const own = Object.getOwnPropertyNames(ForgeModeService.prototype).filter(name => name !== 'constructor').sort()
  assert.deepEqual(own, ['shutdown', ...Object.values(METHODS).flat()].sort())
  for (const name of own) {
    const descriptor = Object.getOwnPropertyDescriptor(ForgeModeService.prototype, name)
    assert.equal(descriptor.enumerable, false, `${name} stays non-enumerable like a class method`)
    assert.equal(typeof descriptor.value, 'function', name)
  }
  assert.equal(ForgeModeService.inject.join(','), 'tools,systemPrompt,sessionProjections,agents')
})

test('each lib/host module owns exactly the methods installed from it', async () => {
  const listed = (await fs.readdir(path.join(root, 'lib/host'))).filter(name => name.endsWith('.js')).sort()
  assert.deepEqual(listed, [...Object.keys(METHODS), 'shared.js'].sort())
  for (const [file, names] of Object.entries(METHODS)) {
    const module = await import(`../lib/host/${file}`)
    const classes = Object.values(module).filter(value => typeof value === 'function' && /^class\b/.test(Function.prototype.toString.call(value)))
    assert.equal(classes.length, 1, `${file} exports one host class`)
    const [host] = classes
    assert.deepEqual(Object.getOwnPropertyNames(host.prototype).filter(name => name !== 'constructor').sort(), [...names].sort(), file)
    for (const name of names) assert.equal(ForgeModeService.prototype[name], host.prototype[name], `${file} ${name}`)
  }
})

test('service.js still re-exports sameModelRoute and index.js exposes the same class', async () => {
  assert.equal(service.sameModelRoute, modelGuard.sameModelRoute)
  const index = await import('../lib/index.js')
  assert.equal(index.name, manifest.name)
  assert.equal(index.ForgeModeService, ForgeModeService)
  assert.equal(index.default, ForgeModeService)
})

test('installMethods copies descriptors, skips constructors and refuses duplicate names', () => {
  class Target { own() { return 'own' } }
  class First { constructor() { this.x = 1 } hello() { return this.name } }
  class Second { own() { return 'other' } }
  installMethods(Target, First)
  assert.equal(Object.hasOwn(Target.prototype, 'hello'), true)
  assert.equal(Target.prototype.constructor, Target)
  assert.equal(Object.getOwnPropertyDescriptor(Target.prototype, 'hello').enumerable, false)
  assert.equal(Target.prototype.hello.call({ name: 'forge' }), 'forge')
  assert.throws(() => installMethods(Target, Second), /duplicate host method own/)
  assert.equal(new Target().own(), 'own')
})
