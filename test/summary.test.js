import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSummary, summaryClosesRound } from '../lib/summary.js'

const stage = (id, acceptance, dependencies = []) => ({
  id,
  title: `阶段 ${id}`,
  description: `完成 ${id}`,
  acceptance,
  dependencies,
  selected: true,
  route: null,
})

const plan = { planId: 'p1', goal: '目标', acceptance: ['全局'] }

test('fresh evidence can resolve the same global failure without changing planned check counts', () => {
  const target = 'the catalog has twelve entries'
  const unrelated = 'all entries have prices'
  const initial = stage('a', ['catalog is present'])
  const retest = { ...stage('retest-1', [target, unrelated]), role: 'test' }
  const runs = {
    a: { status: 'completed', at: 1, checks: [{ index: 1, text: 'catalog is present', status: 'passed' }] },
    'retest-1': { status: 'completed', at: 11, checks: [
      { index: 1, text: target, status: 'passed', evidence: 'counted twelve entries in the catalog' },
      { index: 2, text: unrelated, status: 'passed' },
    ] },
  }
  const prior = { source: 'lead', at: 10, extraChecks: { items: [target, unrelated].map(text => ({
    stageId: '', text, status: 'failed', reason: 'earlier inspection', source: 'lead',
  })) } }
  const summary = buildSummary(plan, { stages: [initial, retest] }, runs, {}, 'after-retest', prior, { source: 'host' })
  assert.deepEqual([summary.checks.passed, summary.checks.total], [3, 3])
  assert.deepEqual(summary.extraChecks.items.map(item => item.text), [unrelated])
  assert.equal(prior.extraChecks.items.length, 2, 'the earlier summary keeps the original failed evidence')
})

test('summary statistics count completed deliveries separately from failed and skipped stages and preserve Markdown', () => {
  const markdown = '## 交付\n\n- **保留格式**\n\n```js\nconst ready = true\n```\n' + '说明'.repeat(400)
  const confirmed = { planId: 'p1', stages: [stage('a', ['a']), stage('b', ['b']), stage('c', ['c'])] }
  const runs = { a: { status: 'completed', delivered: [markdown], checks: [{ text: 'a', status: 'passed' }] }, b: { status: 'failed' }, c: { status: 'skipped' } }
  const summary = buildSummary(plan, confirmed, runs, { delivered: [], checks: [], leftovers: [] }, 'summary')
  assert.equal(summary.delivered[0].summary, markdown)
  assert.deepEqual(summary.stats, { delivered: 1, completed: 1, totalStages: 3, leftovers: 0 })
  assert.equal(summary.checks.passed, 1)
  assert.equal(summary.checks.total, 3)
})

const items = summary => summary.checks.items.map(item => [item.stageId, item.index, item.status, item.source])

test('a successful retry clears stale stage leftovers and keeps independent Lead notes across summaries', () => {
  const confirmed = { stages: [stage('a', ['a1']), stage('b', ['b1'])] }
  const prior = buildSummary(plan, confirmed, {
    a: { status: 'failed', diagnostic: 'old transport failure', leftovers: ['old stage issue'] },
    b: { status: 'completed', leftovers: ['current stage issue'] },
  }, { leftovers: ['independent manual review'] }, 'prior')
  const runs = {
    a: { status: 'completed', at: prior.at + 1, delivered: ['fixed'], checks: [{ index: 1, text: 'a1', status: 'passed' }] },
    b: { status: 'completed', leftovers: ['current stage issue'] },
  }
  const host = buildSummary(plan, confirmed, runs, {}, 'host-after-retry', prior, { source: 'host' })
  const lead = buildSummary(plan, confirmed, runs, {}, 'lead-after-retry', host)
  for (const summary of [host, lead]) {
    assert.equal(summary.stats.leftovers, 2)
    assert.deepEqual(summary.leftovers, ['independent manual review', 'current stage issue'])
    assert.deepEqual(summary.leftoverReasons, [
      { code: 'lead', text: 'independent manual review' },
      { code: 'stage_report', stageId: 'b', text: 'current stage issue' },
    ])
  }
})

test('leftover counts include items beyond the visible limit and retain matching origins for visible items', () => {
  const confirmed = { stages: [stage('a', ['a1']), stage('b', ['b1'])] }
  const notes = Array.from({ length: 31 }, (_, index) => `review ${index + 1}`)
  const summary = buildSummary(plan, confirmed, { a: { status: 'completed', leftovers: [notes[0], ...notes.slice(1)] } }, {
    leftovers: [notes[0], 'independent manual review', 'None.'],
  }, 'overflow', null, { source: 'lead' })
  assert.equal(summary.stats.leftovers, 32)
  assert.equal(summary.leftoversOmitted, 2)
  assert.equal(summary.leftovers.length, 30)
  assert.deepEqual(summary.leftovers, summary.leftoverReasons.map(item => item.text))
  assert.deepEqual(summary.leftoverReasons.slice(0, 3).map(item => item.code), ['lead', 'lead', 'stage_report'])
})

test('delivery metrics count each completed stage once and exclude fallbacks and missing reports', () => {
  const confirmed = { planId: 'p1', stages: ['a', 'b', 'c'].map(id => stage(id, [id])) }
  const runs = {
    a: { status: 'completed', delivered: ['structured'] },
    b: { status: 'completed', delivered: [] },
    c: { status: 'completed', reportMissing: true, delivered: ['legacy child-only final text'] },
  }
  const summary = buildSummary(plan, confirmed, runs, {
    delivered: [
      { stageId: 'a', summary: 'curated delivery' },
      { stageId: 'a', summary: 'curated delivery' },
      { stageId: 'a', summary: 'more detail' },
      { stageId: 'b', summary: '  ' },
    ],
  }, 'summary')
  assert.deepEqual(summary.delivered.map(item => [item.stageId, item.status]), [
    ['a', undefined], ['b', 'not_delivered'], ['c', 'no_report'],
  ])
  assert.equal(summary.delivered[0].summary, 'curated delivery\n\nmore detail')
  assert.equal(summary.stats.delivered, 1)
  assert.equal(summary.stats.completed, 3)
})

test('the total includes acceptance points from every stage of a full plan', () => {
  const points = Array.from({ length: 30 }, (_, index) => `check ${index + 1}`)
  const stages = Array.from({ length: 12 }, (_, index) => stage(`s${index + 1}`, points))
  const checks = points.map((text, index) => ({ text, index: index + 1, status: 'passed' }))
  const runs = Object.fromEntries(stages.map(item => [item.id, { status: 'completed', checks }]))
  const summary = buildSummary(plan, { stages }, runs, {}, 'full-plan', null, { source: 'host' })
  assert.equal(summary.checks.passed, 360)
  assert.equal(summary.checks.total, 360)
  assert.equal(summary.stats.leftovers, 0)
})

test('stage checks match acceptance points by index, then by text; unmatched points are Host-judged failed with the acceptance text', () => {
  const confirmed = { planId: 'p1', stages: [stage('a', ['a1', 'a2', 'a3', 'a4'])] }
  const runs = { a: { status: 'completed', delivered: ['ok'], leftovers: [], checks: [
    { index: 3, text: 'wording differs', status: 'passed', evidence: 'npm test' },
    { text: 'a1 (reworded)', status: 'failed' },
    { text: 'A2: a2', status: 'passed' },
    { index: 3, text: 'duplicate index', status: 'failed' },
    { text: 'not an acceptance point', status: 'passed' },
  ] } }
  const summary = buildSummary(plan, confirmed, runs, {}, 'host:p1:2:0', null, { source: 'host' })
  assert.deepEqual(items(summary), [
    ['a', 1, 'failed', 'host'],
    ['a', 2, 'passed', 'stage'],
    ['a', 3, 'passed', 'stage'],
    ['a', 4, 'failed', 'host'],
  ])
  assert.deepEqual(summary.checks.items.map(item => item.text), ['a1', 'a2', 'a3', 'a4'], 'points keep the acceptance text')
  assert.equal(summary.checks.items[2].evidence, 'npm test')
  assert.deepEqual([summary.checks.passed, summary.checks.total], [2, 4])
  assert.deepEqual(summary.extraChecks.items.map(item => [item.text, item.status, item.source]), [
    ['a1 (reworded)', 'failed', 'stage'],
    ['duplicate index', 'failed', 'stage'],
    ['not an acceptance point', 'passed', 'stage'],
  ], 'unmatched stage checks are kept as extras, outside the pass rate')
  assert.deepEqual([summary.source, summary.commentary], ['host', ''])
})

test('the Lead may fill a missed point of a completed stage or downgrade a passed point with a reason, never upgrade', () => {
  const confirmed = { planId: 'p1', stages: [stage('a', ['a1', 'a2', 'a3']), stage('b', ['b1']), stage('c', ['c1'])] }
  const runs = {
    a: { status: 'completed', delivered: ['ok'], leftovers: [], checks: [
      { index: 1, text: 'a1', status: 'failed' },
      { index: 2, text: 'a2', status: 'passed' },
    ] },
    b: { status: 'failed', delivered: [], leftovers: [], checks: [] },
    c: { status: 'completed', delivered: ['ok'], leftovers: [], checks: [{ index: 1, text: 'c1', status: 'passed' }] },
  }
  const ignored = []
  const summary = buildSummary(plan, confirmed, runs, {
    commentary: '整体可交付',
    checks: [
      { stageId: 'a', index: 1, text: 'a1', status: 'passed' },
      { stageId: 'a', index: 2, text: 'a2', status: 'failed', reason: '手工复现失败' },
      { stageId: 'a', text: 'a3', status: 'passed' },
      { stageId: 'b', index: 1, text: 'b1', status: 'passed' },
      { stageId: 'c', index: 1, text: 'c1', status: 'passed' },
      { stageId: 'a', text: '额外检查', status: 'passed' },
      { stageId: '', text: '全局检查', status: 'failed' },
    ],
  }, 'call-1', null, { ignored })
  assert.deepEqual(items(summary), [
    ['a', 1, 'failed', 'stage'],
    ['a', 2, 'failed', 'lead'],
    ['a', 3, 'passed', 'lead'],
    ['b', 1, 'failed', 'host'],
    ['c', 1, 'passed', 'stage'],
  ])
  assert.equal(summary.checks.items[1].reason, '手工复现失败')
  assert.deepEqual([summary.checks.passed, summary.checks.total], [2, 5])
  assert.deepEqual(ignored.map(item => [item.stageId, item.index, item.status]), [['a', 1, 'passed'], ['b', 1, 'passed']])
  assert.deepEqual([summary.extraChecks.passed, summary.extraChecks.total], [1, 2], 'extra and global checks are counted separately')
  assert.deepEqual([summary.source, summary.commentary], ['lead', '整体可交付'])
  assert.throws(() => buildSummary(plan, confirmed, runs, {
    checks: [{ stageId: 'a', index: 2, text: 'a2', status: 'failed' }],
  }, 'call-2'), /reason/)
})

test('a later summary carries Lead judgements, Lead extras and deliveries but rebuilds stage results', () => {
  const confirmed = {
    planId: 'p1',
    acceptance: ['全局'],
    stages: [stage('a', ['a1']), stage('retest-1', ['补充检查'])],
  }
  const runs = {
    a: { status: 'completed', attempt: 1, delivered: ['完成 a'], checks: [{ index: 1, text: 'a1', status: 'passed' }], leftovers: [] },
    'retest-1': { status: 'completed', attempt: 1, delivered: ['补测通过'], checks: [{ index: 1, text: '补充检查', status: 'passed' }], leftovers: [] },
  }
  const prior = {
    planId: 'p1',
    callId: 'old',
    source: 'lead',
    delivered: [{ stageId: 'a', title: '阶段 a', summary: '原始交付' }],
    checks: { passed: 0, total: 1, items: [{ stageId: 'a', index: 1, text: 'a1', status: 'failed', source: 'lead', reason: '回归' }] },
    extraChecks: { passed: 1, total: 2, items: [
      { stageId: '', text: '全局检查', status: 'passed', source: 'lead' },
      { stageId: 'a', text: '旧阶段额外', status: 'passed', source: 'stage' },
    ] },
    leftovers: ['旧遗留'],
    at: 1,
  }
  const summary = buildSummary(plan, confirmed, runs, {}, 'host:p1:3:0', prior, { source: 'host' })
  assert.deepEqual(items(summary), [['a', 1, 'failed', 'lead'], ['retest-1', 1, 'passed', 'stage']])
  assert.equal(summary.checks.items[0].reason, '回归')
  assert.deepEqual(summary.extraChecks.items.map(item => item.text), ['全局检查'], 'stage extras are rebuilt from runs, Lead extras stay')
  assert.equal(summary.delivered.find(item => item.stageId === 'a').summary, '原始交付')
  assert.ok(summary.leftovers.includes('旧遗留'))
})

test('a Host summary is not carried forward as Lead content after a retried stage', () => {
  const confirmed = { planId: 'p1', stages: [stage('a', ['a1']), stage('retest-1', ['补充检查'])] }
  const runs = {
    // The failed round-1 attempt was retried inside the retest round and now
    // completed with a real delivery.
    a: { status: 'completed', attempt: 2, delivered: ['真的完成了'], checks: [{ index: 1, text: 'a1', status: 'passed' }], leftovers: [], at: 20 },
    'retest-1': { status: 'completed', attempt: 1, delivered: ['补测通过'], checks: [{ index: 1, text: '补充检查', status: 'passed' }], leftovers: [], at: 21 },
  }
  const prior = {
    planId: 'p1',
    callId: 'host:p1:2:0',
    source: 'host',
    at: 10,
    delivered: [{ stageId: 'a', title: '阶段 a', summary: '执行失败' }],
    checks: { passed: 0, total: 1, items: [{ stageId: 'a', index: 1, text: 'a1', status: 'failed', source: 'host' }] },
    extraChecks: { passed: 0, total: 0, items: [] },
    leftovers: ['阶段 a：旧诊断'],
  }
  const summary = buildSummary(plan, confirmed, runs, {}, 'host:p1:3:1', prior, { source: 'host' })
  assert.equal(summary.delivered.find(item => item.stageId === 'a').summary, '真的完成了')
  assert.equal(summary.stats.delivered, 2, 'the retried stage counts as delivered once')
  assert.equal(summary.leftovers.includes('阶段 a：旧诊断'), false, 'the Host diagnostic of the old attempt is rebuilt from the runs')
  assert.deepEqual(items(summary), [['a', 1, 'passed', 'stage'], ['retest-1', 1, 'passed', 'stage']])
})

test('Lead judgements and curated deliveries of a re-run stage are not reapplied', () => {
  const confirmed = { planId: 'p1', stages: [stage('a', ['a1'])] }
  const runs = { a: { status: 'completed', attempt: 2, delivered: ['fresh delivery'], checks: [{ index: 1, text: 'a1', status: 'passed' }], leftovers: [], at: 20 } }
  const prior = {
    planId: 'p1',
    source: 'lead',
    at: 10,
    delivered: [{ stageId: 'a', title: '阶段 a', summary: 'curated old delivery' }],
    checks: { passed: 0, total: 1, items: [{ stageId: 'a', index: 1, text: 'a1', status: 'failed', source: 'lead', reason: '回归' }] },
    extraChecks: { passed: 0, total: 0, items: [] },
    leftovers: [],
  }
  const summary = buildSummary(plan, confirmed, runs, {}, 'host:p1:3:0', prior, { source: 'host' })
  assert.deepEqual(items(summary), [['a', 1, 'passed', 'stage']], 'the old Lead downgrade does not describe the new attempt')
  assert.equal(summary.delivered.find(item => item.stageId === 'a').summary, 'fresh delivery')
})

test('pre-index summaries: legacy model items without an index are not carried onto acceptance points', () => {
  const confirmed = { planId: 'p1', stages: [stage('a', ['a1'])] }
  const runs = { a: { status: 'completed', delivered: ['ok'], leftovers: [], checks: [{ text: 'a1 from child', status: 'passed' }] } }
  const prior = { checks: { items: [
    { stageId: 'a', text: 'a1', status: 'passed', source: 'model' },
    { stageId: '', text: '旧全局', status: 'passed', source: 'model' },
  ] } }
  const summary = buildSummary(plan, confirmed, runs, {}, 'c', prior)
  assert.deepEqual(items(summary), [['a', 1, 'failed', 'host']])
  assert.deepEqual(summary.extraChecks.items.map(item => [item.text, item.source]), [['a1 from child', 'stage'], ['旧全局', 'lead']])
})

test('summaryClosesRound treats any undecided summary and a retest as open', () => {
  assert.equal(summaryClosesRound({ summary: null, decided: null }), false)
  assert.equal(summaryClosesRound({ summary: { source: 'host' }, decided: null }), false)
  // Lead enrichment is optional too: it does not take stage actions away.
  assert.equal(summaryClosesRound({ summary: { source: 'lead' }, decided: null }), false)
  assert.equal(summaryClosesRound({ summary: { source: 'host' }, decided: { decision: 'accepted' } }), true)
  assert.equal(summaryClosesRound({ summary: { source: 'lead' }, decided: { decision: 'accepted' } }), true)
  assert.equal(summaryClosesRound({ summary: { source: 'lead' }, decided: { decision: 'retest' } }), false)
})

test('skipped stages contribute skipped host checks and a blocked stage is recorded', () => {
  const confirmed = {
    planId: 'p1',
    acceptance: ['全局'],
    stages: [stage('a', ['a1']), stage('b', ['b1'], ['a']), stage('c', ['c1'], ['a'])],
  }
  const runs = {
    a: { status: 'failed', attempt: 1, delivered: [], checks: [], leftovers: [], diagnostic: 'boom' },
    b: { status: 'skipped', attempt: 1, delivered: [], checks: [], leftovers: [] },
  }
  const summary = buildSummary(plan, confirmed, runs, {
    delivered: [],
    checks: [],
    leftovers: [],
  }, 'call-2')
  assert.deepEqual(summary.checks.items.map(item => [item.stageId, item.status, item.source]), [
    ['a', 'failed', 'host'],
    ['b', 'skipped', 'host'],
    ['c', 'failed', 'host'],
  ])
  assert.equal(summary.checks.passed, 0)
  // Host leftovers name stages by title, not by internal id (UX-4.3).
  assert.ok(summary.leftovers.includes('阶段「阶段 a」：boom'))
  assert.ok(summary.leftovers.includes('阶段「阶段 c」被依赖阻塞，未执行。'))
})

test('leftovers and diagnostics replace unambiguous stage ids with titles', () => {
  const stages = [
    { ...stage('impl-cart', ['ok']), title: 'Cart logic' },
    { ...stage('test', ['ok']), title: '测试' },
    { ...stage('api-v2', ['ok']), title: 'API v2' },
  ]
  const confirmed = { planId: 'p1', acceptance: [], stages }
  const runs = {
    'impl-cart': { status: 'failed', attempt: 1, delivered: [], checks: [], leftovers: ['impl-cart left src/impl-cart.js untouched; see forge:impl-cart'], diagnostic: 'timeout' },
    test: { status: 'completed', attempt: 1, delivered: ['ok'], checks: [], leftovers: ['add a test for coverage', 'the "test" stage lacks data', 'stage test needs a fixture'] },
    'api-v2': { status: 'completed', attempt: 1, delivered: ['ok'], checks: [], leftovers: ['api-v2 contract missing'] },
  }
  const summary = buildSummary(plan, confirmed, runs, { delivered: [], checks: [], leftovers: ['Waiting on `impl-cart`', 'api-v2 needs docs'] }, 'call-3')
  assert.deepEqual(summary.leftovers, [
    'Waiting on "Cart logic"',
    '"API v2" needs docs',
    // A bare id without a digit (`impl-cart`) is not rewritten; paths and
    // forge: labels are never touched.
    'impl-cart left src/impl-cart.js untouched; see forge:impl-cart',
    '阶段"Cart logic"：timeout',
    'add a test for coverage',
    'the 「测试」 stage lacks data',
    'stage 「测试」 needs a fixture',
    '"API v2" contract missing',
  ])
})

test('invalid model checks are rejected', () => {
  const confirmed = { planId: 'p1', acceptance: ['全局'], stages: [stage('a', ['a1'])] }
  const runs = { a: { status: 'completed', attempt: 1, delivered: [], checks: [], leftovers: [] } }
  assert.throws(() => buildSummary(plan, confirmed, runs, {
    delivered: [], checks: [{ stageId: 'a', text: 'a1', status: 'maybe' }], leftovers: [],
  }, 'c'), /status/)
  assert.throws(() => buildSummary(plan, confirmed, runs, {
    delivered: [], checks: [{ stageId: 'missing', text: 'x', status: 'passed' }], leftovers: [],
  }, 'c'), /未选中/)
})

test('two completed serial read-only stages with empty placeholders have zero leftovers', () => {
  const confirmed = { planId: 'p1', stages: [stage('a', ['a1']), stage('b', ['b1'], ['a'])] }
  const runs = {
    a: { status: 'completed', delivered: ['1 + 1 = 2'], checks: [{ text: 'a1', status: 'passed' }], leftovers: ['无', '无遗留问题。'] },
    b: { status: 'completed', delivered: ['2 + 2 = 4'], checks: [{ text: 'b1', status: 'passed' }], leftovers: ['无遗留', 'None.'] },
  }
  const summary = buildSummary(plan, confirmed, runs, { delivered: [], checks: [], leftovers: ['无', '没有遗留问题', 'N/A'] }, 'serial', {
    leftovers: ['无遗留事项！', '多个阶段共享同一工作目录并行修改，请审查最终 diff。'],
  })
  assert.deepEqual(summary.leftovers, [])
  assert.equal(summary.stats.leftovers, 0)
  assert.equal(summary.stats.completed, 2)
  assert.equal(summary.checks.passed, 2)
})

test('empty leftover filtering uses exact placeholders and retains real problems from every source', () => {
  const confirmed = { planId: 'p1', stages: [stage('a', ['a1'])] }
  const runs = { a: { status: 'completed', delivered: ['ok'], checks: [], leftovers: ['无', '无法连接数据库', '无遗留问题，但需要部署验证'] } }
  const summary = buildSummary(plan, confirmed, runs, {
    delivered: [], checks: [], leftovers: ['无待办事项', '无权限执行集成测试', 'none of the integration tests passed'],
  }, 'real', { leftovers: ['无遗留', '需要人工确认'] })
  assert.deepEqual(summary.leftovers, ['需要人工确认', '无权限执行集成测试', 'none of the integration tests passed', '无法连接数据库', '无遗留问题，但需要部署验证'])
  assert.equal(summary.stats.leftovers, 5)
})

test('leftovers and delivery fallbacks carry structured codes alongside their text', () => {
  const confirmed = { planId: 'p1', stages: [stage('a', ['a']), stage('b', ['b'], ['a']), stage('c', ['c'])] }
  const runs = {
    a: { status: 'failed', attempt: 1, delivered: [], checks: [], leftovers: ['a leftover'], diagnostic: 'boom' },
    b: { status: 'blocked', attempt: 0, delivered: [], checks: [], leftovers: [] },
    c: { status: 'skipped', attempt: 1, delivered: [], checks: [], leftovers: [] },
  }
  const summary = buildSummary(plan, confirmed, runs, { leftovers: ['lead note'] }, 'call-codes')
  assert.deepEqual(summary.leftoverReasons.map(item => [item.code, item.stageId ?? '']), [
    ['lead', ''],
    ['stage_report', 'a'],
    ['stage_diagnostic', 'a'],
    ['blocked', 'b'],
  ])
  assert.match(summary.leftoverReasons[2].text, /：boom$/)
  assert.deepEqual(summary.delivered.map(item => [item.stageId, item.status]), [
    ['a', 'failed'],
    ['b', 'blocked'],
    ['c', 'skipped'],
  ])
  assert.deepEqual(summary.delivered.map(item => item.summary), ['执行失败', '被阻塞', '已跳过'])
  const missing = buildSummary(plan, { planId: 'p1', stages: [stage('a', ['a'])] }, {
    a: { status: 'completed', reportMissing: true, delivered: [], checks: [], leftovers: ['阶段未返回结构化报告'] },
  }, {}, 'call-missing')
  assert.deepEqual(missing.leftoverReasons.map(item => [item.code, item.stageId]), [['report_missing', 'a']])
})

test('historical tool recovery is preserved without counting as outstanding work', () => {
  const confirmed = { stages: [stage('a', ['a1'])] }
  const recovered = ['此前工具调用失败，后续重试成功，无遗留阻塞', '无遗留阻塞：原先工具读取失败已恢复',
    '历史工具故障（无阻塞）', 'Earlier tool call failed (resolved)', '此前工具读取失败（已恢复，无阻塞）']
  const remaining = [
    '数据库验收未通过（无阻塞）', '此前工具读取失败（已恢复，无阻塞），仍待验证输出',
    '此前工具读取失败且结果待确认（无阻塞）', '工具读取失败（无阻塞）',
    '此前工具读取失败并且结果缺失（已恢复）', '此前工具读取失败导致工作区未完整写入（无遗留阻塞）',
  ]
  const runs = { a: { status: 'completed', checks: [{ index: 1, text: 'a1', status: 'passed' }],
    leftovers: [recovered[0], ...remaining], diagnostic: '仍然存在的宿主异常' } }
  const summary = buildSummary(plan, confirmed, runs, { leftovers: [...recovered.slice(1), '无未解决验收问题'] }, 'recovered')
  assert.deepEqual(summary.resolvedNotes, [...recovered.slice(1), recovered[0]])
  assert.deepEqual(summary.leftovers.slice(0, -1), remaining)
  assert.equal(summary.leftoverReasons.at(-1).code, 'stage_diagnostic')
  assert.equal(summary.stats.leftovers, remaining.length + 1)
  assert.deepEqual(buildSummary(plan, confirmed, runs, {}, 'repeat', summary).resolvedNotes, summary.resolvedNotes)
})

test('Lead corrections inherited by a Host summary survive subsequent enrichment', () => {
  const confirmed = { stages: [stage('a', ['criteria'])] }
  const runs = { a: { status: 'completed', at: 1, checks: [{ index: 1, status: 'passed', text: 'criteria' }] } }
  const lead = buildSummary(plan, confirmed, runs, { checks: [{
    stageId: 'a', index: 1, text: 'criteria', status: 'failed', reason: 'local evidence',
  }] }, 'lead')
  const host = buildSummary(plan, confirmed, runs, {}, 'host', { ...lead, at: 2 }, { source: 'host' })
  const enriched = buildSummary(plan, confirmed, runs, {}, 'enriched', { ...host, at: 3 })
  assert.deepEqual(host.checks, enriched.checks)
  assert.deepEqual([enriched.checks.passed, enriched.checks.total], [0, 1])
})
