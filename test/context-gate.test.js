// W3-C: upstream context (P0-1), needs_attention and gateOnFailedChecks
// (P0-5), retest context (P1-7 batch 1) and attempt labels (UX-2.6).
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ForgeScheduler, allSelectedTerminal, isReady, needsAttention, normalizeReport, retestResults, retryContext,
  stageLabel, statusOf, upstreamResults, UPSTREAM_DELIVERED_MAX,
} from '../lib/scheduler.js'
import { forgeProjectionDefinition, emptyState } from '../lib/projection.js'
import { RECORD, stageAttention, stageSettledSchema } from '../lib/events.js'
import { childPrompt, reportFollowUpPrompt, STAGE_REPORT_SCHEMA, summaryDecisionMessage } from '../lib/prompt.js'
import { isRetestStage, retestStage } from '../lib/plan.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULTS, normalizeConfig, openConfig, publicConfig } from '../lib/store.js'
import { forgeDescriptors } from '../lib/typert-spec.js'

const schedulers = new Set()
test.afterEach(() => {
  for (const scheduler of schedulers) scheduler.abortAll()
  schedulers.clear()
})

const flush = async (times = 8) => {
  for (let index = 0; index < times; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

const stage = (id, dependencies = [], extra = {}) => ({
  id, title: `Title ${id}`, description: `do ${id}`, acceptance: [`${id} ok`], dependencies, selected: true, route: null, writeScope: `stage-${id}/**`, ...extra,
})
const report = (extra = {}) => ({ delivered: ['done'], checks: [{ text: 'ok', passed: true }], leftovers: [], ...extra })

function harness(stages, config = {}) {
  let state = emptyState()
  let seq = 0
  const apply = (type, data) => { state = forgeProjectionDefinition.apply(state, { type, data, seq: ++seq, time: seq, ignorable: true }) }
  const session = { id: 's1', header: { cwd: process.cwd() } }
  const agent = { id: 's1', session }
  apply(RECORD.mode, { active: true })
  apply(RECORD.planProposed, { planId: 'plan-1', callId: 'call-1', goal: 'g', acceptance: ['a'], stages, proposedAt: 1 })
  apply(RECORD.planConfirmed, { planId: 'plan-1', acceptance: ['a'], stages, at: 2 })
  const started = []
  let child = 0
  let nudges = 0
  const settings = { provider: 'spawn', maxParallel: 4, maxRetries: 2, autoRetry: false, ...config }
  const scheduler = new ForgeScheduler({
    config: () => settings,
    state: () => state,
    append: (target, type, data) => apply(type, data),
    startActivation: async spec => {
      let resolve
      const result = new Promise(done => { resolve = done })
      const entry = { label: spec.label, prompt: spec.prompt[0].text, resolve, childId: `child-${++child}` }
      started.push(entry)
      return { childId: entry.childId, result, dispose: async () => undefined }
    },
    nudge: () => { nudges += 1 },
    isLive: () => true,
    logger: { warn() {}, error() {} },
  })
  schedulers.add(scheduler)
  const find = label => {
    const entry = started.find(item => item.label === label && item.done !== true)
    assert.ok(entry, `no activation ${label}; started ${started.map(item => item.label).join(', ')}`)
    return entry
  }
  const resolve = (label, result) => {
    const entry = find(label)
    entry.done = true
    entry.resolve(result)
  }
  return { agent, scheduler, started, settings, apply, find, resolve, state: () => state, nudges: () => nudges }
}

test('attention derives from failed checks or a missing report and continue clears it', () => {
  assert.equal(stageAttention({ status: 'completed', checks: [{ status: 'passed' }] }), null)
  assert.equal(stageAttention({ status: 'completed', checks: [{ status: 'failed' }] }), 'failed_checks')
  assert.equal(stageAttention({ status: 'completed', reportMissing: true, checks: [{ status: 'failed' }] }), 'no_report')
  assert.equal(stageAttention({ status: 'failed', checks: [{ status: 'failed' }] }), null)
  assert.equal(needsAttention({ status: 'completed', reportMissing: true, attentionAcknowledged: true }), false)

  const confirmed = { stages: [stage('a'), stage('b', ['a'])] }
  const runs = { a: { status: 'completed', checks: [{ status: 'failed' }] } }
  assert.equal(statusOf(confirmed, runs, 'a'), 'needs_attention')
  assert.equal(isReady(confirmed, runs, 'b'), true, 'default: dependents still run')
  assert.equal(isReady(confirmed, runs, 'b', { gate: true }), false, 'gate: dependents pause')
  assert.equal(statusOf(confirmed, runs, 'b'), 'pending', 'a paused dependent is not blocked')
  const leaf = { stages: [stage('a')] }
  assert.equal(allSelectedTerminal(leaf, runs), true)
  assert.equal(allSelectedTerminal(leaf, runs, { gate: true }), false, 'gate keeps the round open')
  runs.a.attentionAcknowledged = true
  assert.equal(statusOf(confirmed, runs, 'a'), 'completed')
  assert.equal(isReady(confirmed, runs, 'b', { gate: true }), true)
  assert.equal(allSelectedTerminal(leaf, runs, { gate: true }), true)
})

test('reports keep optional files and contracts; settled records and the projection store them per settlement', () => {
  assert.deepEqual(Object.keys(STAGE_REPORT_SCHEMA.properties).sort(), ['checks', 'contracts', 'delivered', 'files', 'leftovers'])
  assert.deepEqual(STAGE_REPORT_SCHEMA.required, ['delivered', 'checks', 'leftovers'])
  const normalized = normalizeReport(report({ files: ['src/a.js', ''], contracts: ['export add(a, b)'] }))
  assert.deepEqual(normalized.files, ['src/a.js'])
  assert.deepEqual(normalized.contracts, ['export add(a, b)'])
  assert.equal('files' in normalizeReport(report()), false)
  const settled = stageSettledSchema.parse({ planId: 'p', stageId: 's', status: 'completed', files: Array(80).fill('f'), contracts: ['c'], reportMissing: true })
  assert.equal(settled.files.length, 50)
  assert.equal(settled.reportMissing, true)
  assert.equal('reportMissing' in stageSettledSchema.parse({ planId: 'p', stageId: 's', reportMissing: 'yes' }), false)

  const h = harness([stage('a')])
  h.apply(RECORD.stageSettled, { planId: 'plan-1', stageId: 'a', status: 'completed', attempt: 1, delivered: [], checks: [], leftovers: [], reportMissing: true, files: ['x.js'], at: 3 })
  assert.equal(h.state().runs.a.attention, 'no_report')
  assert.deepEqual(h.state().runs.a.files, ['x.js'])
  h.apply(RECORD.stageAction, { planId: 'plan-1', stageId: 'a', action: 'continue', at: 4 })
  assert.equal(h.state().runs.a.attentionAcknowledged, true)
  assert.equal(statusOf(h.state().plan.confirmed, h.state().runs, 'a'), 'completed')
  h.apply(RECORD.stageSettled, { planId: 'plan-1', stageId: 'a', status: 'completed', attempt: 2, delivered: [], checks: [{ text: 'ok', status: 'passed' }], leftovers: [], at: 5 })
  const run = h.state().runs.a
  assert.equal(run.reportMissing, undefined, 'a later report does not inherit reportMissing')
  assert.equal(run.files, undefined, 'files belong to their settlement')
  assert.equal(run.attention, null)
  assert.equal(run.attentionAcknowledged, false)
  // continue is ignored for a stage that needs no attention
  const before = h.state()
  h.apply(RECORD.stageAction, { planId: 'plan-1', stageId: 'a', action: 'continue', at: 6 })
  assert.equal(h.state().runs, before.runs)
})

test('labels carry the attempt number within 64 characters', () => {
  assert.equal(stageLabel('impl', 2), 'forge:impl#2')
  assert.equal(stageLabel('impl', 0), 'forge:impl#1')
  const long = stageLabel('x'.repeat(80), 12, '-report')
  assert.equal(long.length, 64)
  assert.ok(long.endsWith('#12-report'))
})

test('upstream, retest and retry context are bounded and prefer files and contracts', () => {
  const confirmed = { stages: [stage('a'), stage('b'), stage('c', ['a', 'b']), stage('off', [], { selected: false })] }
  const runs = {
    a: { status: 'completed', childSessionId: 'child-a', delivered: ['x'.repeat(5000)], checks: [{ text: 'lint', status: 'failed' }, { text: 'ok', status: 'passed' }], leftovers: ['gap'] },
    b: { status: 'completed', delivered: ['y'.repeat(5000)], files: ['src/b.js'], contracts: ['b() returns 1'], checks: [], leftovers: [] },
  }
  const upstream = upstreamResults(confirmed, runs, ['a', 'b', 'off', 'missing'])
  assert.equal(upstream.length, 2)
  const [a, b] = upstream
  assert.equal(a.title, 'Title a')
  assert.equal(a.status, 'needs_attention')
  assert.equal(a.childSessionId, 'child-a')
  assert.equal(a.delivered.length, UPSTREAM_DELIVERED_MAX)
  assert.deepEqual(a.failedChecks, ['lint'])
  assert.deepEqual(a.leftovers, ['gap'])
  assert.ok(b.delivered.length < UPSTREAM_DELIVERED_MAX, 'listed files/contracts abridge the prose')
  assert.equal(b.childSessionId, undefined)

  const prompt = childPrompt({ goal: 'g', acceptance: [], stage: confirmed.stages[2], upstream })
  assert.ok(prompt.includes('Upstream results'))
  assert.ok(prompt.includes('### Title a (needs_attention)'))
  assert.ok(prompt.includes('Child session: child-a'))
  assert.ok(prompt.indexOf('- src/b.js') < prompt.indexOf('Delivered (abridged):'), 'files come before delivered prose')
  assert.ok(prompt.includes('Failed checks:\n- lint'))
  assert.ok(prompt.includes('files[]') && prompt.includes('contracts[]'))
  assert.equal(childPrompt({ goal: 'g', acceptance: [], stage: confirmed.stages[0] }).includes('Upstream results'), false)

  const retest = { ...retestStage(confirmed.stages, ['works offline']), selected: true }
  assert.equal(isRetestStage(retest), true)
  assert.equal(isRetestStage(confirmed.stages[0]), false)
  const summary = {
    delivered: [{ stageId: 'a', title: 'Title a', summary: 'lead summary of a' }],
    checks: { items: [{ stageId: 'a', text: 'lint', status: 'failed' }, { stageId: '', text: 'global', status: 'failed' }, { stageId: 'b', text: 'ok', status: 'passed' }] },
  }
  const plan = retestResults({ stages: [...confirmed.stages, retest] }, runs, summary, retest.id)
  assert.deepEqual(plan.stages.map(item => item.title), ['Title a', 'Title b', 'Title c'])
  assert.equal(plan.stages[0].delivered, 'lead summary of a', 'the summary text wins over the raw run')
  assert.deepEqual(plan.stages[0].failedChecks, [], 'compact: failures come from the summary only')
  assert.deepEqual(plan.failedChecks, ['Title a: lint', 'global'])
  const retestPrompt = childPrompt({ goal: 'g', acceptance: [], stage: retest, planResults: plan })
  assert.ok(retestPrompt.includes('Plan results so far'))
  assert.ok(retestPrompt.includes('Checks that failed in the last summary:\n- Title a: lint'))

  assert.equal(retryContext(undefined, ''), null)
  assert.equal(retryContext({ delivered: [], checks: [], leftovers: [] }), null)
  const retry = retryContext(runs.a, `  ${'f'.repeat(3000)} `)
  assert.equal(retry.feedback.length, 2000)
  assert.deepEqual(retry.failedChecks, ['lint'])
  const retryPrompt = childPrompt({ goal: 'g', acceptance: [], stage: confirmed.stages[0], retry: { feedback: 'use the cache', delivered: 'old', failedChecks: ['lint'], leftovers: ['gap'] } })
  for (const text of ['This is a retry', 'User feedback for this retry:\nuse the cache', 'Previous attempt delivered:\nold', 'Previous failed checks:\n- lint', 'Previous leftovers:\n- gap']) {
    assert.ok(retryPrompt.includes(text), text)
  }

  const followUp = reportFollowUpPrompt({ stage: confirmed.stages[0], output: 'final words', childSessionId: 'child-a' })
  for (const text of ['Your only task is to produce that report', 'Do not modify files', 'Previous child session: child-a', 'final words', 'A1. a ok', 'index, the point text, status passed|failed|skipped']) {
    assert.ok(followUp.includes(text), text)
  }
  assert.doesNotMatch(followUp, /checks\[\{text, passed\}\]/, 'the follow-up asks for the indexed report shape')
  assert.equal(reportFollowUpPrompt({ stage: { ...confirmed.stages[0], acceptance: [] } }).includes('Previous child session'), false)
  // The retest branch was dead code: a retest never steers the Lead.
  assert.doesNotMatch(summaryDecisionMessage('retest', { extraChecks: ['x'] }), /补测/)
})
test('a dependent stage receives the upstream result and an attempt-numbered label', async () => {
  const h = harness([stage('a'), stage('b', ['a'])])
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  assert.deepEqual(h.started.map(item => item.label), ['forge:a#1'])
  assert.equal(h.find('forge:a#1').prompt.includes('Upstream results'), false)
  h.resolve('forge:a#1', { stopReason: 'completed', output: [], structured: report({ delivered: ['built a'], files: ['src/a.js'], contracts: ['a() -> 1'] }) })
  await flush()
  const b = h.find('forge:b#1')
  for (const text of ['Upstream results', '### Title a (completed)', 'Child session: child-1', '- src/a.js', '- a() -> 1', 'built a']) {
    assert.ok(b.prompt.includes(text), text)
  }
  assert.deepEqual(h.state().runs.a.contracts, ['a() -> 1'])
})

test('without the gate a needs_attention stage is flagged and its dependents still run', async () => {
  const h = harness([stage('a'), stage('b', ['a'])])
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  h.resolve('forge:a#1', { stopReason: 'completed', output: [], structured: report({ checks: [{ text: 'lint', passed: false }] }) })
  await flush()
  assert.equal(h.state().runs.a.attention, 'failed_checks')
  assert.equal(statusOf(h.state().plan.confirmed, h.state().runs, 'a'), 'needs_attention')
  h.resolve('forge:b#1', { stopReason: 'completed', output: [], structured: report() })
  await flush()
  assert.equal(h.nudges(), 1)
})

test('with gateOnFailedChecks dependents and the summary wait until the user continues', async () => {
  const h = harness([stage('a'), stage('b', ['a']), stage('c')], { gateOnFailedChecks: true })
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  h.resolve('forge:c#1', { stopReason: 'completed', output: [], structured: report() })
  h.resolve('forge:a#1', { stopReason: 'completed', output: [], structured: report({ checks: [{ text: 'lint', passed: false }] }) })
  await flush()
  assert.equal(h.started.some(item => item.label === 'forge:b#1'), false, 'b pauses behind a')
  assert.equal(h.nudges(), 0, 'the round stays open')
  h.apply(RECORD.stageAction, { planId: 'plan-1', stageId: 'a', action: 'continue', at: 9 })
  h.scheduler.resume(h.agent, 'plan-1')
  await flush()
  assert.ok(h.find('forge:b#1').prompt.includes('### Title a (completed)'))
  h.resolve('forge:b#1', { stopReason: 'completed', output: [], structured: report() })
  await flush()
  assert.equal(h.nudges(), 1)
})

test('a missing structured report triggers exactly one report-only follow-up', async () => {
  const h = harness([stage('a'), stage('b', ['a'])])
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  h.resolve('forge:a#1', { stopReason: 'completed', output: [{ type: 'text', text: 'I changed src/a.js' }] })
  await flush()
  const followUp = h.find('forge:a#1-report')
  assert.ok(followUp.prompt.includes('Your only task is to produce that report'))
  assert.ok(followUp.prompt.includes('I changed src/a.js'))
  assert.ok(followUp.prompt.includes('Previous child session: child-1'))
  assert.equal(h.state().runs.a.status, 'running', 'the attempt stays open during the follow-up')
  assert.equal(h.started.some(item => item.label === 'forge:b#1'), false)
  h.resolve('forge:a#1-report', { stopReason: 'completed', output: [], structured: report({ delivered: ['reported'], files: ['src/a.js'] }) })
  await flush()
  const run = h.state().runs.a
  assert.equal(run.status, 'completed')
  assert.equal(run.attention, null)
  assert.deepEqual(run.delivered, ['reported'])
  assert.deepEqual(run.files, ['src/a.js'])
  assert.equal(run.childSessionId, 'child-1', 'the stage still links its working child')
  assert.ok(h.find('forge:b#1'))
})

test('a follow-up without a report, or one that cannot start, settles needs_attention without asking again', async () => {
  const h = harness([stage('a'), stage('b')])
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  const workingChild = h.find('forge:a#1').childId
  h.resolve('forge:a#1', { stopReason: 'completed', output: [{ type: 'text', text: 'prose only' }] })
  await flush()
  assert.ok(h.find('forge:a#1-report').prompt.includes('prose only'), 'the report follow-up still has the child output')
  h.resolve('forge:a#1-report', { stopReason: 'completed', output: [{ type: 'text', text: 'still prose' }] })
  await flush()
  const run = h.state().runs.a
  assert.equal(run.status, 'completed')
  assert.equal(run.reportMissing, true)
  assert.equal(run.attention, 'no_report')
  assert.deepEqual(run.delivered, [], 'child prose is not a verified delivery')
  assert.equal(run.childSessionId, workingChild, 'the stage still links the working child')
  assert.equal(h.started.filter(item => item.label.startsWith('forge:a#')).length, 2)

  const start = h.scheduler.deps.startActivation
  h.scheduler.deps.startActivation = async spec => {
    if (spec.label.endsWith('-report')) throw new Error('no capacity')
    return start(spec)
  }
  h.resolve('forge:b#1', { stopReason: 'completed', output: [] })
  await flush()
  assert.equal(h.state().runs.b.attention, 'no_report')
  assert.equal(h.nudges(), 1)
})

test('a stop during the follow-up interrupts the attempt', async () => {
  const h = harness([stage('a')])
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  h.resolve('forge:a#1', { stopReason: 'completed', output: [] })
  await flush()
  h.scheduler.stop(h.agent, 'plan-1')
  h.resolve('forge:a#1-report', { stopReason: 'aborted', output: [] })
  await flush()
  assert.equal(h.state().runs.a.status, 'interrupted')
})
test('a user retry carries feedback and the previous attempt until the stage settles', async () => {
  const h = harness([stage('a')])
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  h.resolve('forge:a#1', { stopReason: 'completed', output: [], structured: report({ delivered: ['first try'], checks: [{ text: 'lint', passed: false }], leftovers: ['todo'] }) })
  await flush()
  const prior = h.state().runs.a
  h.scheduler.retry(h.agent, 'plan-1', 'a', null, 2, { previous: prior, feedback: 'fix lint first' })
  await flush()
  const second = h.find('forge:a#2')
  for (const text of ['This is a retry', 'fix lint first', 'first try', 'Previous failed checks:\n- lint', '- todo']) assert.ok(second.prompt.includes(text), text)
  h.resolve('forge:a#2', { stopReason: 'completed', output: [], structured: report() })
  await flush()
  assert.equal(h.state().runs.a.attention, null)
  h.scheduler.retry(h.agent, 'plan-1', 'a', null, 3)
  await flush()
  assert.equal(h.find('forge:a#3').prompt.includes('This is a retry'), false, 'model retries carry no stale feedback')
})

test('a model-confirmation continuation keeps the user retry feedback', async () => {
  const h = harness([stage('a')])
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  h.resolve('forge:a#1', { stopReason: 'completed', output: [], structured: report({ checks: [{ index: 1, text: 'a ok', status: 'failed' }] }) })
  await flush()
  const prior = h.state().runs.a
  // decisions.stageAction records the feedback before retrying; that record is
  // what makes the context survive a new run (model confirmation or restart).
  h.apply(RECORD.stageAction, { planId: 'plan-1', stageId: 'a', action: 'retry', route: null, feedback: 'keep this feedback', at: 4 })
  h.scheduler.retry(h.agent, 'plan-1', 'a', null, 2, { previous: prior, feedback: 'keep this feedback' })
  await flush()
  assert.ok(h.find('forge:a#2').prompt.includes('keep this feedback'))
  // The attempt pauses on a model mismatch; accept-model retries the same
  // attempt without a context argument.
  h.resolve('forge:a#2', { stopReason: 'error', diagnostic: 'route changed', forgeModelMismatch: { expectedRoute: null, actualRoute: null } })
  await flush()
  assert.equal(h.state().runs.a.status, 'waiting_model')
  h.scheduler.retry(h.agent, 'plan-1', 'a', null, 2)
  await flush()
  assert.ok(h.find('forge:a#2').prompt.includes('keep this feedback'), 'the continuation still injects the feedback')
})

test('a retry feedback survives a restart through the projection', async () => {
  const h = harness([stage('a')])
  h.apply(RECORD.stageSettled, { planId: 'plan-1', stageId: 'a', status: 'failed', attempt: 1, stopReason: 'error', delivered: ['old work'], checks: [], leftovers: [], at: 3 })
  h.apply(RECORD.stageAction, { planId: 'plan-1', stageId: 'a', action: 'retry', route: null, feedback: 'fix the lint', at: 4 })
  // A fresh scheduler has no in-memory retry context: this is the restart path.
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  assert.ok(h.find('forge:a#2').prompt.includes('fix the lint'))
})

test('a stop while the follow-up activation is still starting disposes it and interrupts the attempt', async () => {
  const h = harness([stage('a')])
  let release
  let disposed = false
  const original = h.scheduler.deps.startActivation
  h.scheduler.deps.startActivation = spec => {
    if (!spec.label.endsWith('-report')) return original(spec)
    return new Promise(resolve => {
      release = () => resolve({ childId: 'report-child', result: new Promise(() => {}), dispose: async () => { disposed = true } })
    })
  }
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  h.resolve('forge:a#1', { stopReason: 'completed', output: [] })
  await flush()
  h.scheduler.stop(h.agent, 'plan-1')
  release()
  await flush()
  assert.equal(disposed, true)
  assert.equal(h.state().runs.a.status, 'interrupted')
})

test('a retest stage sees every delivered stage and the failed summary checks', async () => {
  const base = [stage('a'), stage('b', ['a'])]
  const h = harness(base)
  for (const id of ['a', 'b']) {
    h.apply(RECORD.stageSettled, { planId: 'plan-1', stageId: id, status: 'completed', attempt: 1, delivered: [`${id} work`], checks: [{ text: `${id} ok`, status: id === 'b' ? 'failed' : 'passed' }], leftovers: [], at: 3 })
  }
  h.apply(RECORD.summary, { planId: 'plan-1', callId: 'sum', delivered: [{ stageId: 'a', title: 'Title a', summary: 'a summarized' }], checks: { items: [{ stageId: 'b', text: 'b ok', status: 'failed' }] }, leftovers: [], at: 4 })
  const retest = { ...retestStage(base, ['offline works']), selected: true, route: null }
  h.apply(RECORD.planConfirmed, { planId: 'plan-1', acceptance: ['a'], stages: [...base, retest], at: 5 })
  h.apply(RECORD.summaryDecision, { planId: 'plan-1', decision: 'retest', extraChecks: ['offline works'], at: 6 })
  h.scheduler.launch(h.agent, 'plan-1')
  await flush()
  const run = h.find('forge:retest-1#1')
  for (const text of ['Plan results so far', '### Title a', 'a summarized', 'b work', 'Checks that failed in the last summary:\n- Title b: b ok', 'offline works']) {
    assert.ok(run.prompt.includes(text), text)
  }
})

test('gateOnFailedChecks is a boolean config key exposed to the Client', () => {
  assert.equal(DEFAULTS.gateOnFailedChecks, false)
  assert.equal(normalizeConfig({ gateOnFailedChecks: true }).gateOnFailedChecks, true)
  assert.equal(normalizeConfig({ gateOnFailedChecks: 'yes' }).gateOnFailedChecks, false)
  assert.equal(publicConfig(normalizeConfig({ gateOnFailedChecks: true })).gateOnFailedChecks, true)
  const config = forgeDescriptors.find(item => item.method === 'config').result.create()
  assert.equal(config.parse({ gateOnFailedChecks: true }).gateOnFailedChecks, true)
  assert.equal(config.parse({}).gateOnFailedChecks, false)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-gate-'))
  const store = openConfig({}, { home })
  try {
    assert.throws(() => store.update({ gateOnFailedChecks: 'true' }), /gateOnFailedChecks/)
    assert.equal(store.get().gateOnFailedChecks, false)
    assert.equal(store.update({ gateOnFailedChecks: true }).gateOnFailedChecks, true)
  } finally {
    store.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('typert carries retry feedback and an optional retest route', () => {
  const action = forgeDescriptors.find(item => item.method === 'stageAction')
  const feedback = action.parameters.find(item => item.name === 'feedback')
  assert.equal(feedback.acceptsUndefined, true)
  assert.equal(feedback.codec.create().parse('again'), 'again')
  assert.equal(feedback.codec.create().parse(undefined), undefined)
  assert.throws(() => feedback.codec.create().parse(3))
  const summary = forgeDescriptors.find(item => item.method === 'summaryDecision').parameters.find(item => item.name === 'decision').codec.create()
  assert.deepEqual(summary.parse({ kind: 'retest', extraChecks: ['x'], route: { provider: 'p', model: 'm' } }).route, { provider: 'p', model: 'm' })
  assert.equal('route' in summary.parse({ kind: 'retest', extraChecks: ['x'], route: null }), false)
  assert.throws(() => summary.parse({ kind: 'retest', extraChecks: ['x'], route: 'p/m' }))
})
