import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { forgeProjectionDefinition, emptyState, pluginRecordOf, historyEntryOf, HISTORY_LIMIT } from '../lib/projection.js'
// The DSH peers live in the profile; point them at the read-only asar copies
// so the registry-contract test below runs under plain `node --test`.
register('./resolve-hooks.mjs', import.meta.url)
import { MAX_RETRY_HISTORY, RECORD } from '../lib/events.js'

let seq = 0
const record = (type, data) => ({ type, data, seq: ++seq, time: seq, ignorable: true })
const other = (type, data) => ({ type, data, seq: ++seq, time: seq })

const fold = events => events.reduce((state, event) => forgeProjectionDefinition.apply(state, event), emptyState())

const stages = [
  { id: 'impl', title: '实现', description: '实现优惠券', acceptance: ['满减可用'], dependencies: [] },
  { id: 'test', title: '测试', description: '测试优惠券', acceptance: ['过期券报错'], dependencies: ['impl'] },
]

const planProposed = record(RECORD.planProposed, {
  planId: 'plan-1',
  callId: 'call-1',
  goal: '优惠券',
  acceptance: ['全部通过'],
  stages,
  proposedAt: 1,
})

test('pluginRecordOf only accepts ignorable plugin records', () => {
  assert.equal(pluginRecordOf(other('tool/call', {})), undefined)
  assert.deepEqual(pluginRecordOf(record('plugin:x/y', { a: 1 })).data, { a: 1 })
})

test('mode and proposal fold into the wire state', () => {
  const state = fold([
    record(RECORD.mode, { active: true }),
    planProposed,
  ])
  assert.equal(state.active, true)
  assert.equal(state.entered, true)
  assert.equal(state.plan.planId, 'plan-1')
  assert.equal(state.plan.callId, 'call-1')
  assert.equal(state.plan.confirmed, null)
  assert.equal(state.plan.stages.length, 2)
  const view = forgeProjectionDefinition.wire.view(state)
  assert.equal(view.plan.goal, '优惠券')
})

test('plan view carries stage summary, readOnly and the derived exclusive flag through restore', () => {
  const extended = [
    { ...stages[0], summary: '算出满减金额', writeScope: 'src/cart/**' },
    { ...stages[1], writeScope: 'none', readOnly: true },
    { id: 'docs', title: '文档', description: '写文档', acceptance: ['ok'], dependencies: [], writeScope: 'README.md, docs/**' },
    { id: 'misc', title: '杂项', description: '其它', acceptance: ['ok'], dependencies: [] },
    { id: 'lie', title: '矛盾', description: '矛盾声明', acceptance: ['ok'], dependencies: [], writeScope: 'src/**', readOnly: true },
  ]
  const state = fold([
    record(RECORD.planProposed, { planId: 'plan-x', callId: 'call-x', goal: 'g', acceptance: ['a'], stages: extended, proposedAt: 1 }),
    record(RECORD.planConfirmed, { planId: 'plan-x', acceptance: ['a'], stages: extended.map(item => ({ ...item, selected: true, route: null })), at: 2 }),
  ])
  const restored = forgeProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))
  for (const value of [state, restored]) {
    const view = forgeProjectionDefinition.wire.view(value)
    for (const list of [view.plan.stages, view.plan.confirmed.stages]) {
      assert.equal(list[0].summary, '算出满减金额')
      assert.equal('summary' in list[1], false)
      assert.deepEqual(list.map(item => item.readOnly === true), [false, false, false, false, false],
        'a record never turns a scoped stage read-only; "none" is a plan.js input only')
      assert.deepEqual(list.map(item => item.exclusive), [false, false, true, true, false])
    }
    assert.equal('exclusive' in value.plan.stages[0], false, 'exclusive is view-only, never stored')
  }
  const readOnly = fold([record(RECORD.planProposed, {
    planId: 'plan-r', callId: 'c', goal: 'g', acceptance: ['a'], proposedAt: 1,
    stages: [{ ...stages[0], readOnly: true }, stages[1]],
  })])
  const view = forgeProjectionDefinition.wire.view(forgeProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(readOnly))))
  assert.equal(view.plan.stages[0].readOnly, true)
  assert.deepEqual(view.plan.stages.map(item => item.exclusive), [false, true])
})

test('confirmation, progress, summary and acceptance fold in order', () => {
  const state = fold([
    record(RECORD.mode, { active: true }),
    planProposed,
    record(RECORD.planConfirmed, {
      planId: 'plan-1',
      acceptance: ['用户编辑后的验收'],
      stages: stages.map(item => ({ ...item, selected: true, route: null })),
      at: 2,
    }),
    record(RECORD.stageStarted, { planId: 'plan-1', stageId: 'impl', attempt: 1, route: null, at: 3 }),
    record(RECORD.stageSettled, {
      planId: 'plan-1', stageId: 'impl', status: 'completed', attempt: 1, route: null,
      delivered: ['优惠券已实现'], checks: [{ text: '满减可用', status: 'passed' }], leftovers: [], at: 4,
    }),
    record(RECORD.summary, {
      planId: 'plan-1', callId: 'call-2',
      delivered: [{ stageId: 'impl', title: '实现', summary: '优惠券已实现' }],
      checks: { passed: 1, total: 1, items: [{ stageId: 'impl', text: '满减可用', status: 'passed', source: 'model' }] },
      leftovers: [], at: 5,
    }),
    record(RECORD.summaryDecision, { planId: 'plan-1', decision: 'accepted', at: 6 }),
  ])
  assert.equal(state.plan.confirmed.acceptance[0], '用户编辑后的验收')
  assert.equal(state.runs.impl.status, 'completed')
  assert.equal(state.summary.checks.passed, 1)
  assert.equal(state.decided.decision, 'accepted')
  assert.equal(state.active, true, 'accepting the plan preserves the user mode choice')
  assert.equal(state.plan.closed, true, 'accepting completes this plan')
})

test('bad and foreign records are skipped without throwing', () => {
  const state = fold([
    record(RECORD.mode, { active: true }),
    planProposed,
    record(RECORD.stageSettled, { planId: 'plan-1' }), // missing stageId
    other('assistant/message', { text: 'hi' }),
  ])
  assert.equal(state.plan.planId, 'plan-1')
  assert.equal(Object.keys(state.runs).length, 0)
  assert.ok(state.failure === null || state.failure.includes('无法解析'))
})

test('a second proposal replaces the first plan and clears runs', () => {
  const state = fold([
    record(RECORD.mode, { active: true }),
    planProposed,
    record(RECORD.stageStarted, { planId: 'plan-1', stageId: 'impl', attempt: 1, route: null, at: 2 }),
    record(RECORD.planProposed, {
      planId: 'plan-2', callId: 'call-3', goal: '新目标', acceptance: ['新验收'], stages, proposedAt: 3,
    }),
  ])
  assert.equal(state.plan.planId, 'plan-2')
  assert.equal(Object.keys(state.runs).length, 0)
  assert.equal(state.plan.goal, '新目标')
})

test('state schema accepts a folded state', () => {
  const state = fold([record(RECORD.mode, { active: true }), planProposed])
  assert.doesNotThrow(() => forgeProjectionDefinition.stateSchema.parse(state))
})

test('model pauses and retry waits survive checkpoint round trips and ignore unrelated plans', () => {
  const expectedRoute = { provider: 'p', model: 'expected' }
  const actualRoute = { provider: 'p', model: 'actual' }
  const waiting = fold([record(RECORD.mode, { active: true }), planProposed,
    record(RECORD.stageModelCheck, { planId: 'plan-1', stageId: 'impl', attempt: 1, expectedRoute, actualRoute, childSessionId: 'child-a', at: 3 }),
    record(RECORD.artifacts, { planId: 'plan-1', directory: 'D:/project/docs/forge-runs/plan-1', error: '', at: 4 }),
  ])
  assert.equal(waiting.runs.impl.status, 'waiting_model')
  const restored = forgeProjectionDefinition.stateSchema.parse(waiting)
  assert.deepEqual(restored.runs.impl.actualRoute, actualRoute)
  assert.equal(restored.runs.impl.childSessionId, 'child-a')
  assert.equal(restored.artifacts.error, '')
  const retry = forgeProjectionDefinition.apply(restored, record(RECORD.stageRetryScheduled, {
    planId: 'plan-1', stageId: 'impl', attempt: 2, expectedRoute, actualRoute, autoRetries: 1, retryAt: 3000, at: 5,
  }))
  assert.equal(retry.runs.impl.status, 'retry_wait')
  assert.equal(forgeProjectionDefinition.stateSchema.parse(retry).runs.impl.retryAt, 3000)
  assert.equal(forgeProjectionDefinition.apply(retry, record(RECORD.stageModelCheck, {
    planId: 'foreign', stageId: 'impl', attempt: 1, at: 6,
  })), retry)
})

test('the plan and summary views name the turn their tool call ran in', () => {
  const state = fold([
    other('tool/call', { turn: 7, step: 2, callId: 'call-1', name: 'forge_propose_stages', arguments: '{}' }),
    other('tool/call', { turn: 9, step: 1, callId: 'call-9', name: 'read_file', arguments: '{}' }),
    planProposed,
    record(RECORD.summary, {
      planId: 'plan-1', callId: 'call-1', delivered: [],
      checks: { passed: 0, total: 0, items: [] }, leftovers: [], at: 3,
    }),
  ])
  const view = forgeProjectionDefinition.wire.view(state)
  assert.equal(view.plan.turn, 7, 'the plan view carries the proposing turn')
  assert.equal(view.summary.turn, 7)
  assert.equal('callTurns' in view, false, 'the host-only call table is not sent to the Client')
  // A round trip through the state schema (restored checkpoint) keeps the table.
  const restored = forgeProjectionDefinition.stateSchema.parse(state)
  assert.deepEqual(restored.callTurns, { 'call-1': 7 }, 'only Forge tool calls are remembered')
})

// ---------------------------------------------------------------------------
// Round 2, item 1: the unit state gained `callTurns` (folded from the known
// `tool/call` event). A persisted checkpoint written by the previous build has
// no such table, so its `ver` must no longer match: otherwise the restored
// state is reused as-is and old sessions lose `plan.turn` (and with it every
// tail card).

test('stateVersion is 9 so checkpoints without resolved incident notes are refolded', () => {
  assert.equal(forgeProjectionDefinition.stateVersion, 9)
})

test('retry history keeps a bounded replayable trail across checkpoints and later success', () => {
  const identifiers = { planId: 'plan-1', stageId: 'impl' }
  const events = [planProposed]
  for (let attempt = 1; attempt <= MAX_RETRY_HISTORY + 1; attempt += 1) {
    events.push(record(RECORD.stageSettled, { ...identifiers, attempt, status: 'failed', stopReason: 'error', diagnostic: 'synthetic connection reset', at: attempt * 3 }))
    events.push(attempt === 3
      ? record(RECORD.stageRetryScheduled, { ...identifiers, attempt: attempt + 1, autoRetries: 1, retryReason: 'network', retryAt: 12, at: attempt * 3 + 1 })
      : record(RECORD.stageAction, { ...identifiers, action: 'retry', feedback: 'synthetic feedback', at: attempt * 3 + 1 }))
    events.push(record(RECORD.stageStarted, { ...identifiers, attempt: attempt + 1, at: attempt * 3 + 2 }))
  }
  events.push(record(RECORD.stageSettled, { ...identifiers, attempt: MAX_RETRY_HISTORY + 2, status: 'completed', at: 30 }))
  const state = fold(events)
  const restored = forgeProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))
  const view = forgeProjectionDefinition.wire.view(restored)
  const history = view.runs.impl.retryHistory
  assert.deepEqual(history, state.runs.impl.retryHistory)
  assert.deepEqual(history, fold(events).runs.impl.retryHistory)
  assert.equal(history.length, MAX_RETRY_HISTORY)
  assert.equal(history[0].fromAttempt, 2)
  assert.deepEqual(history[1], { fromAttempt: 3, toAttempt: 4, trigger: 'automatic', reason: 'network', reasonCode: 'error', failureCode: 'network', at: 10 })
  assert.equal(history.at(-1).reason, 'user_requested')
  assert.equal(view.runs.impl.status, 'completed')
  assert.doesNotMatch(JSON.stringify(history), /synthetic/)
})

test('unit checkpoint adapter rejects ver=1 using plugin version and schema contracts', async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { SessionProjectionRegistry } = await import('@deepseek-ai/dsh-session-projection')
  const ctx = new Context()
  const registry = new SessionProjectionRegistry(ctx)
  const handle = await ctx.sessionProjections.register(forgeProjectionDefinition)
  const key = forgeProjectionDefinition.key
  // A checkpoint row as the previous build wrote it: ver 1, state without callTurns.
  const stale = { ver: 1, seq: 12, val: emptyState() }
  assert.equal(registry.viewCheckpoint({ [key]: stale })[key], undefined, 'a stale row is not served')
  assert.equal(registry.restoreFloor({ [key]: stale }), 0, 'a stale row refolds the whole log')
  // A row with the current version is served (through the state + view schemas).
  const fresh = { ver: forgeProjectionDefinition.stateVersion, seq: 12, val: emptyState() }
  const served = registry.viewCheckpoint({ [key]: fresh })[key]
  assert.equal(served.active, false)
  assert.ok(served.plan === null)
  await handle.dispose()
})


const summaryRecord = (callId, at = 5) => record(RECORD.summary, {
  planId: 'plan-1', callId,
  delivered: [{ stageId: 'impl', title: '实现', summary: '**完成**' }],
  checks: { passed: 1, total: 1, items: [{ stageId: 'impl', text: '满减可用', status: 'passed', source: 'model' }] },
  leftovers: [], at,
})
const confirmedRecord = (extra = []) => record(RECORD.planConfirmed, {
  planId: 'plan-1', acceptance: ['验收'],
  stages: [...stages, ...extra].map(item => ({ ...item, selected: true, route: null })), at: 2,
})
const settledRecord = (status = 'completed', at = 4) => record(RECORD.stageSettled, {
  planId: 'plan-1', stageId: 'impl', status, attempt: 1, route: null,
  delivered: ['实现结果'], checks: [{ text: '满减可用', status: 'passed' }], leftovers: [], at,
})
const secondPlan = () => record(RECORD.planProposed, {
  planId: 'plan-2', callId: 'call-next', goal: '下一任务', acceptance: [], stages, proposedAt: 20,
})
const toolCall = (callId, turn, name = 'forge_report_summary') => other('tool/call', { callId, turn, name })

test('accepted and disabled plans retain complete earlier transcript cards after the next proposal', () => {
  const state = fold([
    record(RECORD.mode, { active: true }),
    toolCall('call-1', 3, 'forge_propose_stages'), planProposed, confirmedRecord(), settledRecord(),
    record(RECORD.artifacts, { planId: 'plan-1', directory: 'D:/demo/docs/forge-runs/plan-1', error: '', at: 4 }),
    toolCall('sum-1', 5), summaryRecord('sum-1'),
    record(RECORD.summaryDecision, { planId: 'plan-1', decision: 'accepted', at: 6 }),
    record(RECORD.mode, { active: false }), secondPlan(),
  ])
  assert.equal(state.active, false)
  assert.equal(state.plan.planId, 'plan-2')
  const archivedPlan = state.history.find(item => item.kind === 'plan')
  const archivedSummary = state.history.find(item => item.kind === 'summary')
  assert.equal(archivedPlan.plan.callId, 'call-1')
  assert.equal(archivedPlan.plan.turn, 3)
  assert.equal(archivedPlan.plan.closed, true)
  assert.equal(archivedPlan.runs.impl.status, 'completed')
  assert.equal(archivedSummary.summary.turn, 5)
  assert.equal(archivedSummary.decided.decision, 'accepted')
  assert.equal(archivedSummary.artifacts.directory, 'D:/demo/docs/forge-runs/plan-1')
  assert.equal(archivedSummary.summary.delivered[0].summary, '**完成**')
  const restored = forgeProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))
  const view = forgeProjectionDefinition.wire.view(restored)
  // Archived cards are compact in the wire view: report text is fetched on
  // demand, counters and timing stay for the collapsed card.
  assert.equal(view.history.length, 2)
  assert.ok(view.history.every(item => item.compact === true))
  const archivedRun = view.history.find(item => item.kind === 'plan').runs.impl
  assert.equal(archivedRun.deliveredCount, 1)
  assert.equal('delivered' in archivedRun, false)
  assert.equal(archivedRun.leftoversCount, 0)
  assert.equal(archivedRun.status, 'completed')
  assert.equal(view.history.find(item => item.kind === 'plan').plan.stages[0].exclusive, true, 'archived cards carry the derived flags too')
  assert.equal(view.history.find(item => item.kind === 'plan').plan.turn, 3)
  assert.equal('history' in view.history[0], false, 'archives never recursively copy history')
  const full = historyEntryOf(restored, 'plan-1', 'call-1')
  assert.equal(full.kind, 'plan')
  assert.equal(historyEntryOf(restored, 'plan-1', 'sum-1').kind, 'summary')
  assert.deepEqual(full.runs.impl.delivered, ['实现结果'])
  assert.equal(full.plan.stages[0].exclusive, true)
  assert.equal(full.plan.stages[0].effectiveStatus, 'completed')
  assert.equal(full.summary.delivered[0].summary, '**完成**')
  assert.equal(historyEntryOf(restored, 'plan-1', 'missing'), null)
})

test('retest freezes the original summary with its original stages and results before changing them', () => {
  const events = [
    toolCall('call-1', 3, 'forge_propose_stages'), planProposed, confirmedRecord(), settledRecord(),
    toolCall('sum-original', 5), summaryRecord('sum-original'),
    record(RECORD.summaryDecision, { planId: 'plan-1', decision: 'retest', at: 6 }),
  ]
  const beforeRetest = fold(events)
  assert.equal(beforeRetest.history.length, 1)
  const frozen = beforeRetest.history[0]
  assert.equal(frozen.kind, 'summary')
  assert.equal(frozen.decided.decision, 'retest')
  assert.equal(frozen.plan.confirmed.stages.length, 2)
  const state = [
    confirmedRecord([{ id: 'retest-1', title: '补测', description: '补测', acceptance: ['ok'], dependencies: [] }]),
    settledRecord('failed', 8), toolCall('sum-retest', 9), summaryRecord('sum-retest', 9),
    record(RECORD.summaryDecision, { planId: 'plan-1', decision: 'accepted', at: 10 }), secondPlan(),
  ].reduce((current, event) => forgeProjectionDefinition.apply(current, event), beforeRetest)
  const summaries = state.history.filter(item => item.kind === 'summary')
  assert.equal(summaries.length, 2)
  assert.equal(summaries[0], frozen, 'the first snapshot is never replaced with post-retest state')
  assert.equal(summaries[0].plan.confirmed.stages.length, 2)
  assert.equal(summaries[0].runs.impl.status, 'completed')
  assert.equal(summaries[0].summary.turn, 5)
  assert.equal(summaries[0].decided.decision, 'retest')
  assert.equal(summaries[1].plan.confirmed.stages.length, 3)
  assert.equal(summaries[1].runs.impl.status, 'failed')
  assert.equal(summaries[1].summary.turn, 9)
  assert.equal(summaries[1].decided.decision, 'accepted')
  assert.equal(state.history.find(item => item.kind === 'plan').plan.confirmed.stages.length, 3)
  assert.equal(beforeRetest.runs.impl.status, 'completed', 'later folds preserve older immutable state')
})

test('replanning a cancelled proposal preserves the cancelled plan without requiring a summary', () => {
  const state = fold([
    toolCall('call-1', 2, 'forge_propose_stages'), planProposed,
    record(RECORD.planDecision, { planId: 'plan-1', kind: 'replan', feedback: '拆分阶段', at: 3 }),
    secondPlan(),
  ])
  assert.equal(state.history.length, 1)
  assert.equal(state.history[0].kind, 'plan')
  assert.equal(state.history[0].plan.closed, true)
  assert.equal(state.history[0].plan.lastDecision.feedback, '拆分阶段')
  assert.equal(state.history[0].summary, null)
  assert.equal(state.history[0].plan.turn, 2)
})

test('superseded summaries without decisions are retained and duplicate event replay does not duplicate cards', () => {
  const state = fold([
    toolCall('call-1', 2, 'forge_propose_stages'), planProposed,
    toolCall('sum-1', 3), summaryRecord('sum-1'),
    summaryRecord('sum-1'),
    toolCall('sum-2', 4), summaryRecord('sum-2'),
    record(RECORD.summaryDecision, { planId: 'plan-1', decision: 'rework', note: '调整实现', at: 7 }),
    secondPlan(), secondPlan(),
  ])
  assert.deepEqual(state.history.filter(item => item.kind === 'summary').map(item => item.summary.callId), ['sum-1', 'sum-2'])
  assert.equal(state.history.filter(item => item.kind === 'plan').length, 1)
  assert.equal(state.history[0].decided, null)
  assert.equal(state.history[1].decided.decision, 'rework')
  const parsed = forgeProjectionDefinition.stateSchema.parse({ ...state, history: [null, 'bad', ...state.history] })
  assert.equal(parsed.history.length, 3, 'malformed archive rows do not prevent checkpoint restoration')
})

test('unit checkpoint adapter rejects version 3 to request full log recovery', async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { SessionProjectionRegistry } = await import('@deepseek-ai/dsh-session-projection')
  const ctx = new Context()
  const registry = new SessionProjectionRegistry(ctx)
  const handle = await ctx.sessionProjections.register(forgeProjectionDefinition)
  try {
    const checkpoint = { forge: { ver: 3, seq: 100, val: { ...emptyState(), history: undefined } } }
    assert.equal(registry.restoreFloor(checkpoint), 0)
    assert.equal(registry.viewCheckpoint(checkpoint).forge, undefined)
  } finally { await handle.dispose() }
})


test('real retest order freezes before plan-confirmed and attaches its later decision without rewriting the snapshot', () => {
  const state = fold([
    toolCall('call-1', 2, 'forge_propose_stages'), planProposed, confirmedRecord(), settledRecord(),
    toolCall('sum-before-retest', 4), summaryRecord('sum-before-retest'),
    confirmedRecord([{ id: 'retest-1', title: '补测', description: '补测', acceptance: ['ok'], dependencies: [] }]),
    record(RECORD.summaryDecision, { planId: 'plan-1', decision: 'retest', at: 6 }),
    record(RECORD.stageStarted, { planId: 'plan-1', stageId: 'retest-1', attempt: 1, route: null, at: 7 }),
    toolCall('sum-after-retest', 8), summaryRecord('sum-after-retest', 8), secondPlan(),
  ])
  const old = state.history.find(item => item.kind === 'summary' && item.summary.callId === 'sum-before-retest')
  assert.equal(old.plan.confirmed.stages.length, 2)
  assert.equal(old.decided.decision, 'retest')
  assert.equal(old.runs['retest-1'], undefined)
  assert.equal(old.runs.impl.status, 'completed')
  const final = state.history.find(item => item.kind === 'plan')
  assert.equal(final.plan.confirmed.stages.length, 3)
  assert.equal(final.runs['retest-1'].status, 'running')
})


test('legacy empty leftovers and synthetic advisory are normalized on replay and checkpoint recovery', () => {
  const legacy = summaryRecord('sum-legacy')
  legacy.data.leftovers = ['无', 'NONE.', '多个阶段共享同一工作目录并行修改，请审查最终 diff。', '无法保存订单', '没有遗留问题，但仍需复核']
  legacy.data.stats = { delivered: 1, completed: 1, totalStages: 2, leftovers: 5 }
  const state = fold([planProposed, legacy])
  assert.deepEqual(state.summary.leftovers, ['无法保存订单', '没有遗留问题，但仍需复核'])
  assert.equal(state.summary.stats.leftovers, 2)
  assert.equal(legacy.data.leftovers.length, 5, 'raw log data stays untouched')
  const checkpoint = { ...state, summary: legacy.data, history: [{ kind: 'summary', ...state, summary: legacy.data }] }
  const restored = forgeProjectionDefinition.stateSchema.parse(checkpoint)
  assert.deepEqual(restored.summary.leftovers, state.summary.leftovers)
  assert.equal(restored.history[0].summary.stats.leftovers, 2)
  assert.equal(restored.summary.checks.total, legacy.data.checks.total)
})

test('legacy leftover overflow remains counted with matching origins in replayed and archived summaries', () => {
  const legacy = summaryRecord('sum-overflow')
  const rows = Array.from({ length: 32 }, (_, index) => ({
    code: 'stage_report', stageId: 'impl', text: `remaining ${index + 1}`,
  }))
  legacy.data.leftovers = rows.slice(0, 30).map(item => item.text)
  legacy.data.leftoverReasons = rows
  legacy.data.stats = { delivered: 1, completed: 1, totalStages: 2, leftovers: 32 }
  const state = fold([planProposed, legacy, record(RECORD.summaryDecision, { planId: 'plan-1', decision: 'accepted', at: 6 })])
  const restored = forgeProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))
  const view = forgeProjectionDefinition.wire.view(restored)
  for (const summary of [state.summary, view.summary, view.history[0].summary]) {
    assert.equal(summary.stats.leftovers, 32)
    assert.equal(summary.leftoversOmitted, 2)
    assert.deepEqual(summary.leftoverReasons, rows.slice(0, 30))
    assert.deepEqual(summary.leftovers, summary.leftoverReasons.map(item => item.text))
  }
  assert.equal(legacy.data.leftoverReasons.length, 32)
})


test('write-scope queue notices do not consume execution attempts and clear on stage start or settlement', () => {
  let state = fold([planProposed, record(RECORD.stageQueued, { planId: 'plan-1', stageId: 'impl', reason: 'write_scope_conflict', blockedBy: [{ planId: 'other', stageId: 'write' }], at: 2 })])
  assert.equal(state.runs.impl.status, 'pending')
  assert.equal(state.runs.impl.attempt, 0)
  assert.equal(state.runs.impl.queueReason, 'write_scope_conflict')
  const restored = forgeProjectionDefinition.stateSchema.parse(state)
  assert.deepEqual(restored.runs.impl.blockedBy, [{ planId: 'other', stageId: 'write' }])
  state = forgeProjectionDefinition.apply(state, record(RECORD.stageStarted, { planId: 'plan-1', stageId: 'impl', attempt: 1, route: null, at: 3 }))
  assert.equal(state.runs.impl.queueReason, null)
  assert.deepEqual(state.runs.impl.blockedBy, [])
  state = forgeProjectionDefinition.apply(state, record(RECORD.stageQueued, { planId: 'plan-1', stageId: 'impl', reason: null, blockedBy: [], at: 4 }))
  assert.equal(state.runs.impl.attempt, 1)
  assert.equal(state.runs.impl.status, 'running')
})

const confirmedStages = stages.map(stage => ({ ...stage, selected: true, route: null }))
const planConfirmed = record(RECORD.planConfirmed, { planId: 'plan-1', acceptance: ['全部通过'], stages: confirmedStages, at: 2 })
const failedImpl = record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'impl', status: 'failed', attempt: 1, autoRetries: 1, route: null, stopReason: 'error', diagnostic: 'boom', delivered: ['partial'], checks: [], leftovers: [], at: 3 })

test('an accepted manual retry folds the stage back to pending at once, keeping its attempt count', () => {
  const route = { provider: 'p', model: 'm' }
  const state = fold([planProposed, planConfirmed, failedImpl,
    record(RECORD.stageAction, { planId: 'plan-1', stageId: 'impl', action: 'retry', route, at: 4 })])
  const run = state.runs.impl
  assert.equal(run.status, 'pending')
  assert.equal(run.attempt, 1)
  assert.equal(run.autoRetries, 1)
  assert.deepEqual(run.expectedRoute, route)
  assert.equal(run.diagnostic, undefined)
  assert.deepEqual(run.delivered, [])
  // Records of another plan are ignored.
  assert.equal(forgeProjectionDefinition.apply(state, record(RECORD.stageAction, { planId: 'other', stageId: 'impl', action: 'stop', at: 5 })), state)
})

test('a manual stage retry freezes its undecided summary once with the original run', () => {
  const ids = { planId: 'plan-1', stageId: 'impl' }
  const oldSummary = hostSummary('host:plan-1:2:0')
  const retry = record(RECORD.stageAction, { ...ids, action: 'retry', at: 6 })
  const state = fold([
    planProposed, planConfirmed, failedImpl, oldSummary, retry, retry,
    record(RECORD.nudgeRound, { planId: ids.planId, round: 1, at: 7 }),
    record(RECORD.stageStarted, { ...ids, attempt: 2, at: 8 }),
    record(RECORD.stageSettled, { ...ids, attempt: 2, status: 'completed', delivered: ['fixed'], at: 9 }),
    hostSummary('host:plan-1:2:1'),
  ])
  assert.equal(state.summary.callId, 'host:plan-1:2:1')
  assert.equal(state.runs.impl.status, 'completed')
  assert.equal(state.history.filter(item => item.kind === 'summary').length, 1)
  const restored = forgeStateRoundTrip(state)
  const view = forgeProjectionDefinition.wire.view(restored)
  assert.equal(view.history[0].compact, true)
  assert.equal(view.history[0].summary.callId, oldSummary.data.callId)
  const full = historyEntryOf(restored, ids.planId, oldSummary.data.callId)
  assert.equal(full.decided, null)
  assert.equal(full.runs.impl.status, 'failed')
  assert.equal(full.runs.impl.attempt, 1)
  assert.deepEqual(full.runs.impl.delivered, ['partial'])
})

test('a stop marks the plan stopped until a retry, a skip or a new confirmation', () => {
  const stop = record(RECORD.stageAction, { planId: 'plan-1', stageId: '*', action: 'stop', at: 4 })
  const stopped = fold([planProposed, planConfirmed, failedImpl, stop])
  assert.equal(stopped.plan.stopped, true)
  assert.equal(forgeStateRoundTrip(stopped).plan.stopped, true)
  for (const action of ['retry', 'skip']) {
    const next = forgeProjectionDefinition.apply(stopped, record(RECORD.stageAction, { planId: 'plan-1', stageId: 'impl', action, at: 5 }))
    assert.equal(next.plan.stopped, undefined, action)
  }
  assert.equal(forgeProjectionDefinition.apply(stopped, planConfirmed).plan.stopped, undefined)
  const released = forgeProjectionDefinition.apply(stopped, record(RECORD.stageAction, { planId: 'plan-1', stageId: 'impl', action: 'release-lease', at: 5 }))
  assert.equal(released, stopped, 'a lease release is an audit record only')
  // "continue" past a needs_attention stage resumes the plan as well.
  const attention = record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'impl', status: 'completed', attempt: 1, route: null, stopReason: 'completed', delivered: ['x'], checks: [{ index: 1, text: '全部通过', status: 'failed' }], leftovers: [], at: 4 })
  const held = fold([planProposed, planConfirmed, attention, stop])
  const continued = forgeProjectionDefinition.apply(held, record(RECORD.stageAction, { planId: 'plan-1', stageId: 'impl', action: 'continue', at: 5 }))
  assert.equal(continued.plan.stopped, undefined)
  assert.equal(continued.runs.impl.attentionAcknowledged, true)
  const noop = forgeProjectionDefinition.apply(stopped, record(RECORD.stageAction, { planId: 'plan-1', stageId: 'impl', action: 'continue', at: 5 }))
  assert.equal(noop, stopped, 'continue on a stage without attention changes nothing')
})

test('queue reasons keep their first queuedSince and clear when the stage starts or settles', () => {
  const queued = (reason, at, extra = {}) => record(RECORD.stageQueued, { planId: 'plan-1', stageId: 'impl', reason, blockedBy: [], at, ...extra })
  let state = fold([planProposed, planConfirmed, queued('capacity', 10, { queuedSince: 7 })])
  assert.equal(state.runs.impl.queueReason, 'capacity')
  assert.equal(state.runs.impl.queuedSince, 7)
  state = forgeProjectionDefinition.apply(state, queued('capacity', 20))
  assert.equal(state.runs.impl.queuedSince, 7, 'the same wait keeps its start')
  state = forgeProjectionDefinition.apply(state, queued('route_unavailable', 30, { diagnostic: 'llm offline' }))
  assert.equal(state.runs.impl.queuedSince, 30, 'a new reason starts a new wait')
  assert.equal(state.runs.impl.queueDiagnostic, 'llm offline')
  assert.equal(forgeStateRoundTrip(state).runs.impl.queueDiagnostic, 'llm offline')
  const cleared = forgeProjectionDefinition.apply(state, queued(null, 40))
  assert.equal(cleared.runs.impl.queueReason, null)
  assert.equal(cleared.runs.impl.queuedSince, undefined)
  assert.equal(cleared.runs.impl.queueDiagnostic, undefined)
  assert.equal(forgeProjectionDefinition.apply(state, queued('bogus', 41)).runs.impl.queueReason, null)
  const settled = forgeProjectionDefinition.apply(state, record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'impl', status: 'failed', attempt: 1, stopReason: 'error', delivered: [], checks: [], leftovers: [], at: 50 }))
  assert.equal(settled.runs.impl.queueReason, null)
  assert.equal(settled.runs.impl.queuedSince, undefined)
})

test('a model pause records whether the route mismatched or could not be checked', () => {
  const check = extra => record(RECORD.stageModelCheck, { planId: 'plan-1', stageId: 'impl', attempt: 1, expectedRoute: { provider: 'p', model: 'm' }, actualRoute: null, diagnostic: 'x', at: 5, ...extra })
  const queuedFirst = record(RECORD.stageQueued, { planId: 'plan-1', stageId: 'impl', reason: 'route_unavailable', blockedBy: [], at: 4 })
  const unavailable = fold([planProposed, planConfirmed, queuedFirst, check({ check: 'unavailable' })])
  assert.equal(unavailable.runs.impl.status, 'waiting_model')
  assert.equal(unavailable.runs.impl.modelCheck, 'unavailable')
  assert.equal(unavailable.runs.impl.queueReason, null)
  assert.equal(forgeStateRoundTrip(unavailable).runs.impl.modelCheck, 'unavailable')
  assert.equal(fold([planProposed, planConfirmed, check({})]).runs.impl.modelCheck, 'mismatch')
  const started = forgeProjectionDefinition.apply(unavailable, record(RECORD.stageStarted, { planId: 'plan-1', stageId: 'impl', attempt: 1, at: 6 }))
  assert.equal(started.runs.impl.modelCheck, undefined)
})

function forgeStateRoundTrip(state) {
  return forgeProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))
}

const hostSummary = (callId, extra = {}) => record(RECORD.summary, {
  planId: 'plan-1', callId, source: 'host',
  delivered: [{ stageId: 'impl', title: '实现', summary: '实现结果' }],
  checks: { items: [{ stageId: 'impl', index: 1, text: '满减可用', status: 'passed', source: 'stage', evidence: 'npm test' }] },
  extraChecks: { items: [{ stageId: '', text: '全局', status: 'failed', source: 'lead', reason: '缺文档' }] },
  leftovers: [], at: 5, ...extra,
})

test('historical summary replay preserves resolved text outside the leftover count', () => {
  const recovered = '历史工具故障（无阻塞）'
  const open = '无阻塞，但仍需检查产物'
  const legacy = hostSummary('legacy', { leftovers: [recovered, open], stats: { leftovers: 2 } })
  const state = fold([planProposed, confirmedRecord(), settledRecord(), legacy])
  const summary = forgeProjectionDefinition.wire.view(forgeStateRoundTrip(state)).summary
  assert.deepEqual(summary.resolvedNotes, [recovered])
  assert.deepEqual(summary.leftovers, [open])
  assert.equal(summary.stats.leftovers, 1)
  assert.deepEqual(legacy.data.leftovers, [recovered, open])
})

test('Host summaries expose source, extra checks and commentary, and the Lead enrichment replaces them in place', () => {
  let state = fold([planProposed, confirmedRecord(), settledRecord(), hostSummary('host:plan-1:2:0')])
  assert.equal(state.summary.source, 'host')
  assert.equal(state.summary.turn, undefined, 'a Host summary has no tool-call turn')
  assert.deepEqual(state.summary.checks.items[0], { stageId: 'impl', index: 1, text: '满减可用', status: 'passed', source: 'stage', evidence: 'npm test' })
  assert.deepEqual([state.summary.extraChecks.passed, state.summary.extraChecks.total, state.summary.extraChecks.items[0].reason], [0, 1, '缺文档'])
  assert.equal(state.summary.commentary, '')
  state = [toolCall('sum-1', 6), record(RECORD.summary, { ...hostSummary('sum-1').data, source: 'lead', commentary: '整体评述' })]
    .reduce((value, event) => forgeProjectionDefinition.apply(value, event), state)
  assert.deepEqual([state.summary.source, state.summary.callId, state.summary.commentary], ['lead', 'sum-1', '整体评述'])
  assert.equal(state.history.filter(item => item.kind === 'summary').length, 0, 'the undecided Host summary is not archived as a second card')
  assert.equal(forgeProjectionDefinition.wire.view(state).summary.turn, 6)
  const restored = forgeProjectionDefinition.stateSchema.parse(state)
  assert.deepEqual(restored.summary.extraChecks, state.summary.extraChecks)
  // A legacy summary record without source reads as a Lead summary.
  assert.equal(fold([planProposed, confirmedRecord(), summaryRecord('old')]).summary.source, 'lead')
  assert.deepEqual(fold([planProposed, confirmedRecord(), summaryRecord('old')]).summary.extraChecks, { passed: 0, total: 0, items: [] })
})

test('a new execution round drops an undecided summary and keeps it for the Lead carry', () => {
  const round = record(RECORD.nudgeRound, { planId: 'plan-1', round: 1, at: 6 })
  const hostDropped = fold([planProposed, confirmedRecord(), hostSummary('host:plan-1:2:0'), round])
  assert.equal(hostDropped.summary, null)
  assert.equal(hostDropped.priorSummary.callId, 'host:plan-1:2:0')
  const leadDropped = fold([planProposed, confirmedRecord(), summaryRecord('sum-1'), round])
  assert.equal(leadDropped.summary, null, 'an undecided Lead enrichment is dropped too')
  assert.equal(leadDropped.priorSummary.callId, 'sum-1', 'its content is kept for the next Host summary')
  const decided = fold([planProposed, confirmedRecord(), hostSummary('host:plan-1:2:0'),
    record(RECORD.summaryDecision, { planId: 'plan-1', decision: 'retest', extraChecks: ['x'], at: 6 }),
    record(RECORD.nudgeRound, { planId: 'plan-1', round: 1, at: 7 })])
  assert.equal(decided.summary.source, 'host', 'a decided Host summary stays')
  const restored = forgeStateRoundTrip(leadDropped)
  assert.equal(restored.priorSummary.callId, 'sum-1', 'the carry survives a checkpoint')
})

test('plan warnings are stored and exposed to the Client; run diagnostics name stages by title', () => {
  const warned = record(RECORD.planProposed, {
    planId: 'plan-w', callId: 'call-w', goal: 'g', acceptance: ['a'],
    stages: [{ ...stages[0], writeScope: 'src/cart/**' }, stages[1]],
    warnings: ['stages[0].writeScope is missing, so the stage will run exclusively'],
    proposedAt: 2,
  })
  const state = fold([warned, record(RECORD.planConfirmed, {
    planId: 'plan-w', acceptance: ['a'],
    stages: [{ ...stages[0], selected: true, route: null }, { ...stages[1], selected: true, route: null }], at: 3,
  }), record(RECORD.stageSettled, {
    planId: 'plan-w', stageId: 'impl', status: 'failed', attempt: 1, stopReason: 'error',
    delivered: [], checks: [], leftovers: ['impl blocked the "test" stage'], diagnostic: 'stage test timed out', at: 4,
  })])
  assert.deepEqual(state.plan.warnings, ['stages[0].writeScope is missing, so the stage will run exclusively'])
  const view = forgeProjectionDefinition.wire.view(state)
  assert.deepEqual(view.plan.warnings, state.plan.warnings, 'the plan view carries the warnings')
  assert.equal(view.runs.impl.diagnostic, 'stage 「测试」 timed out', 'Host-owned diagnostics use titles')
  assert.deepEqual(view.runs.impl.leftovers, ['impl blocked the 「测试」 stage'])
  assert.equal(state.runs.impl.diagnostic, 'stage test timed out', 'the stored state is unchanged')
  assert.deepEqual(forgeStateRoundTrip(state).plan.warnings, state.plan.warnings)
})

test('stage checks keep index and evidence through the fold and checkpoints', () => {
  const state = fold([planProposed, confirmedRecord(), record(RECORD.stageSettled, {
    planId: 'plan-1', stageId: 'impl', status: 'completed', attempt: 1, route: null,
    delivered: [], checks: [{ index: 1, text: '满减可用', status: 'passed', evidence: 'cart.test.js' }, { text: 'legacy', passed: false }], leftovers: [], at: 4,
  })])
  assert.deepEqual(state.runs.impl.checks, [{ index: 1, text: '满减可用', status: 'passed', evidence: 'cart.test.js' }, { text: 'legacy', status: 'failed' }])
  assert.deepEqual(forgeProjectionDefinition.stateSchema.parse(state).runs.impl.checks, state.runs.impl.checks)
})

test('a queued request folds, survives a checkpoint and clears when delivered', () => {
  const queued = fold([
    planProposed,
    record(RECORD.queuedRequest, { planId: 'plan-1', message: '下一个需求', at: 9 }),
  ])
  assert.deepEqual(queued.queuedRequest, { planId: 'plan-1', message: '下一个需求', at: 9 })
  const restored = forgeProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(queued)))
  assert.deepEqual(restored.queuedRequest, queued.queuedRequest)
  const view = forgeProjectionDefinition.wire.view(queued)
  assert.deepEqual(view.queuedRequest, queued.queuedRequest)
  const cleared = fold([
    planProposed,
    record(RECORD.queuedRequest, { planId: 'plan-1', message: '下一个需求', at: 9 }),
    record(RECORD.queuedRequest, { planId: 'plan-1', message: '', at: 10 }),
  ])
  assert.equal(cleared.queuedRequest, null)
})

test('a proposed plan exposes remembered stage data and preset routes in the view', () => {
  const route = { provider: 'p', model: 'm' }
  const proposed = record(RECORD.planProposed, {
    ...planProposed.data,
    memory: {
      stages: {
        impl: { route, acceptance: ['用户改过的验收'], matchedBy: 'id' },
        test: { acceptance: ['旧验收'], matchedBy: 'title' },
      },
      roles: { implement: route },
      presets: { economy: route, balanced: null, quality: { provider: 'q', model: 'z' } },
    },
  })
  const state = forgeStateRoundTrip(fold([proposed]))
  const view = forgeProjectionDefinition.wire.view(state)
  assert.deepEqual(view.plan.memory.stages.impl, { route, acceptance: ['用户改过的验收'], matchedBy: 'id' })
  assert.deepEqual(view.plan.memory.stages.test, { acceptance: ['旧验收'], matchedBy: 'title' })
  assert.deepEqual(view.plan.memory.roles, { implement: route })
  assert.deepEqual(view.plan.memory.presets.quality, { provider: 'q', model: 'z' })
  assert.equal(view.plan.memory.presets.balanced, null)
})

test('in-plan rework resets only the chosen stages and their dependents and keeps the rest', () => {
  const docs = { id: 'docs', title: '文档', description: '写文档', acceptance: ['ok'], dependencies: [] }
  const confirmed = record(RECORD.planConfirmed, {
    planId: 'plan-1', acceptance: ['验收'],
    stages: [...stages, docs].map(item => ({ ...item, selected: true, route: null })), at: 2,
  })
  const settled = (stageId, at) => record(RECORD.stageSettled, {
    planId: 'plan-1', stageId, status: 'completed', attempt: 1, route: null,
    delivered: [`${stageId} done`], checks: [], leftovers: [], at,
  })
  const decision = record(RECORD.summaryDecision, {
    planId: 'plan-1', decision: 'rework', stageIds: ['impl', 'test'], feedback: '修实现', at: 7,
  })
  const state = fold([planProposed, confirmed, settled('impl', 3), settled('test', 4), settled('docs', 5), summaryRecord('sum-1', 6), decision])
  assert.equal(state.plan.planId, 'plan-1')
  assert.equal(state.plan.closed, false)
  assert.equal(state.plan.revision, 2, 'an in-plan rework does not confirm a new plan')
  assert.equal(state.summary, null, 'the old summary is archived, not kept open')
  assert.equal(state.decided, null, 'the new round can be decided again')
  assert.equal(state.runs.impl.status, 'pending')
  assert.equal(state.runs.impl.attempt, 1, 'prior attempts are kept')
  assert.equal(state.runs.test.status, 'pending', 'the dependent is reset too')
  assert.equal(state.runs.docs.status, 'completed', 'an unrelated stage keeps its result')
  const archived = state.history.find(item => item.kind === 'summary')
  assert.equal(archived.decided.decision, 'rework')
  assert.deepEqual(archived.decided.stageIds, ['impl', 'test'])
  assert.equal(archived.decided.feedback, '修实现')
  const restored = forgeStateRoundTrip(state)
  assert.equal(restored.runs.impl.status, 'pending')
  assert.deepEqual(restored.history.find(item => item.kind === 'summary').decided.stageIds, ['impl', 'test'])

  const onlyDocs = fold([planProposed, confirmed, settled('impl', 3), settled('test', 4), settled('docs', 5), summaryRecord('sum-1', 6),
    record(RECORD.summaryDecision, { planId: 'plan-1', decision: 'fix', stageIds: ['docs'], feedback: '修文档', at: 7 })])
  assert.equal(onlyDocs.runs.impl.status, 'completed')
  assert.equal(onlyDocs.runs.test.status, 'completed')
  assert.equal(onlyDocs.runs.docs.status, 'pending')
})

/* ------------------------------------------------------ W4-C Host-derived data */

test('the plan view carries effectiveStatus per stage and allTerminal', () => {
  let state = fold([
    record(RECORD.mode, { active: true }),
    planProposed,
    confirmedRecord(),
    record(RECORD.stageStarted, { planId: 'plan-1', stageId: 'impl', attempt: 1, route: null, at: 3 }),
    record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'impl', status: 'failed', stopReason: 'error', attempt: 1, delivered: [], checks: [], leftovers: [], at: 4 }),
  ])
  let view = forgeProjectionDefinition.wire.view(state)
  assert.equal(view.plan.confirmed.stages.find(item => item.id === 'impl').effectiveStatus, 'failed')
  assert.equal(view.plan.confirmed.stages.find(item => item.id === 'test').effectiveStatus, 'blocked')
  assert.equal(view.plan.allTerminal, true)
  assert.equal(view.allTerminal, true)
  state = fold([
    record(RECORD.mode, { active: true }), planProposed, confirmedRecord(),
    record(RECORD.stageStarted, { planId: 'plan-1', stageId: 'impl', attempt: 1, route: null, at: 3 }),
    record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'impl', status: 'completed', attempt: 1, delivered: [], checks: [{ index: 1, text: 'a', status: 'failed' }], leftovers: [], at: 4 }),
  ])
  view = forgeProjectionDefinition.wire.view(state)
  assert.equal(view.plan.confirmed.stages[0].effectiveStatus, 'needs_attention')
  assert.equal(view.plan.confirmed.stages[1].effectiveStatus, 'pending')
  assert.equal(view.plan.allTerminal, false)
})

test('stage and plan timing plus the critical path are derived from settled attempts', () => {
  const state = fold([
    record(RECORD.mode, { active: true }), planProposed, confirmedRecord(),
    record(RECORD.stageStarted, { planId: 'plan-1', stageId: 'impl', attempt: 1, route: null, at: 10 }),
    record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'impl', status: 'completed', attempt: 1, delivered: [], checks: [], leftovers: [], at: 40 }),
    record(RECORD.stageStarted, { planId: 'plan-1', stageId: 'test', attempt: 1, route: null, at: 41 }),
    record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'test', status: 'completed', attempt: 1, delivered: [], checks: [], leftovers: [], at: 51 }),
  ])
  assert.deepEqual([state.runs.impl.startedAt, state.runs.impl.endedAt, state.runs.impl.durationMs], [10, 40, 30])
  assert.deepEqual([state.runs.test.startedAt, state.runs.test.endedAt, state.runs.test.durationMs], [41, 51, 10])
  const view = forgeProjectionDefinition.wire.view(state)
  assert.deepEqual([view.plan.startedAt, view.plan.endedAt, view.plan.elapsedMs], [10, 51, 41])
  assert.deepEqual(view.plan.criticalPath, { durationMs: 40, stageIds: ['impl', 'test'] })
  assert.equal(view.plan.allTerminal, true)
  // A queued automatic retry is not a finished attempt: the previous
  // duration must not leak into the new wait state.
  const retry = fold([
    record(RECORD.mode, { active: true }), planProposed, confirmedRecord(),
    record(RECORD.stageStarted, { planId: 'plan-1', stageId: 'impl', attempt: 1, route: null, at: 10 }),
    record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'impl', status: 'failed', stopReason: 'error', attempt: 1, delivered: [], checks: [], leftovers: [], at: 40 }),
    record(RECORD.stageRetryScheduled, { planId: 'plan-1', stageId: 'impl', attempt: 2, autoRetries: 1, retryAt: 42, at: 40 }),
  ])
  assert.equal(retry.runs.impl.status, 'retry_wait')
  assert.equal(retry.runs.impl.endedAt, undefined)
  assert.equal(retry.runs.impl.durationMs, undefined)
  assert.equal(retry.runs.impl.startedAt, 10)
})

test('failure codes classify UX-4.1 buckets and reason codes survive explicit records', () => {
  const cases = [
    ['read-only mode: SetNamedSecurityInfoW failed', 'sandbox_readonly'],
    ['EACCES: permission denied', 'permission'],
    ['ECONNRESET while streaming', 'network'],
    ['MODEL_MISMATCH expected p/m', 'model'],
    ['ETIMEDOUT after 30s', 'timeout'],
    ['boom', 'unknown'],
  ]
  for (const [diagnostic, code] of cases) {
    const state = fold([
      record(RECORD.mode, { active: true }), planProposed, confirmedRecord(),
      record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'impl', status: 'failed', stopReason: 'error', attempt: 1, delivered: [], checks: [], leftovers: [], diagnostic, at: 4 }),
    ])
    assert.equal(state.runs.impl.failureCode, code, diagnostic)
    assert.equal(state.runs.impl.reasonCode, 'error')
  }
  const aborted = fold([
    record(RECORD.mode, { active: true }), planProposed, confirmedRecord(),
    record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'impl', status: 'interrupted', stopReason: 'aborted', attempt: 1, delivered: [], checks: [], leftovers: [], at: 4 }),
  ])
  assert.equal(aborted.runs.impl.reasonCode, 'user_stopped')
  assert.equal(aborted.runs.impl.failureCode, undefined)
  const explicit = fold([
    record(RECORD.mode, { active: true }), planProposed, confirmedRecord(),
    record(RECORD.stageSettled, { planId: 'plan-1', stageId: 'impl', status: 'interrupted', stopReason: 'aborted', reasonCode: 'lease_released', attempt: 1, delivered: [], checks: [], leftovers: [], at: 4 }),
  ])
  assert.equal(explicit.runs.impl.reasonCode, 'lease_released')
})

test('in-plan rework retains feedback across a Host restart', () => {
  const state = fold([
    record(RECORD.mode, { active: true }), planProposed, confirmedRecord(), settledRecord(),
    summaryRecord('sum-1'),
    record(RECORD.summaryDecision, { planId: 'plan-1', decision: 'rework', stageIds: ['impl'], feedback: 'use the updated contract', at: 7 }),
  ])
  const snapshot = forgeProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))
  assert.equal(snapshot.runs.impl.status, 'pending')
  assert.equal(snapshot.runs.impl.retryFeedback, 'use the updated contract')
  assert.equal(snapshot.runs.test?.retryFeedback, undefined)
})

test('history keeps only the newest rounds and exposes a compact wire snapshot', () => {
  const events = [record(RECORD.mode, { active: true })]
  for (let index = 0; index <= HISTORY_LIMIT + 2; index += 1) {
    events.push(record(RECORD.planProposed, {
      planId: `plan-${index}`, callId: `call-${index}`, goal: 'g', acceptance: ['a'], stages, proposedAt: index + 1,
    }))
  }
  const state = fold(events)
  assert.equal(state.history.length, HISTORY_LIMIT)
  const view = forgeProjectionDefinition.wire.view(state)
  assert.equal(view.history.length, HISTORY_LIMIT)
  assert.ok(view.history.every(item => item.compact === true))
  assert.equal(view.history.at(-1).plan.planId, `plan-${HISTORY_LIMIT + 1}`)
  assert.equal(historyEntryOf(state, `plan-${HISTORY_LIMIT + 1}`).plan.planId, `plan-${HISTORY_LIMIT + 1}`)
  assert.equal(historyEntryOf(state, 'plan-0'), null, 'trimmed rounds are not fetchable')
})
