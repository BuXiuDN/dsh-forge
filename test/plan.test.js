import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_ACCEPTANCE,
  MAX_DESCRIPTION,
  MAX_GOAL,
  MAX_ITEM,
  MAX_ROLE,
  MAX_SUMMARY,
  MAX_TITLE,
  MAX_WRITE_SCOPE,
  findCycle,
  normalizeChoices,
  normalizePlan,
  normalizeStageId,
  retestChecks,
  retestStage,
  stageRunsExclusive,
  transitiveDependents,
  validatePlan,
} from '../lib/plan.js'

const stage = (id, overrides = {}) => ({
  id,
  title: `阶段 ${id}`,
  description: `完成 ${id} 的自包含任务`,
  acceptance: [`${id} 通过`],
  ...overrides,
})

const valid = {
  goal: '给购物车加优惠券',
  acceptance: ['满减可用', '过期券报错'],
  stages: [
    stage('impl', { dependencies: [] }),
    stage('test', { dependencies: ['impl'] }),
  ],
}

test('valid plan passes', () => {
  assert.deepEqual(validatePlan(valid), [])
  const { plan } = normalizePlan(valid)
  assert.equal(plan.stages.length, 2)
  assert.deepEqual(plan.stages[1].dependencies, ['impl'])
})

test('rejects duplicate, malformed ids and unknown dependencies', () => {
  const problems = validatePlan({
    ...valid,
    stages: [
      stage('impl'),
      stage('impl'),
      stage('购物车', { dependencies: ['missing'] }),
    ],
  })
  assert.ok(problems.some(problem => problem.includes('重复')))
  assert.ok(problems.some(problem => problem.includes('必须匹配')))
  assert.ok(problems.some(problem => problem.includes('未声明')))
})

test('detects dependency cycles with a path', () => {
  const stages = [
    stage('a', { dependencies: ['b'] }),
    stage('b', { dependencies: ['c'] }),
    stage('c', { dependencies: ['a'] }),
  ]
  const cycle = findCycle(stages)
  assert.deepEqual(cycle, ['a', 'b', 'c', 'a'])
  const problems = validatePlan({ ...valid, stages })
  assert.ok(problems.some(problem => problem.includes('环')))
})

test('enforces stage count and acceptance', () => {
  assert.ok(validatePlan({ ...valid, stages: [stage('only')] }).some(problem => problem.includes('至少为 2')))
  assert.ok(validatePlan({ ...valid, acceptance: [] }).some(problem => problem.includes('acceptance')))
  assert.ok(validatePlan({ ...valid, stages: [stage('a'), stage('b', { acceptance: [] })] })
    .some(problem => problem.includes('acceptance 至少需要 1 条')))
})

test('caps stage count at the configured maximum', () => {
  const stages = Array.from({ length: 13 }, (_, index) => stage(`s${index}`))
  const problems = validatePlan({ ...valid, stages }, { maxStages: 12 })
  assert.ok(problems.some(problem => problem.includes('最多为 12')))
  assert.deepEqual(validatePlan({ ...valid, stages }, { maxStages: 20 }), [])
})

test('transitive dependents follow the graph', () => {
  const stages = [
    stage('a'),
    stage('b', { dependencies: ['a'] }),
    stage('c', { dependencies: ['b'] }),
    stage('d'),
  ]
  assert.deepEqual(transitiveDependents(stages, 'a').sort(), ['b', 'c'])
  assert.deepEqual(transitiveDependents(stages, 'd'), [])
})

test('choices require selected dependencies and complete routes', () => {
  const stages = valid.stages
  const ok = normalizeChoices(stages, [
    { id: 'impl', selected: true, route: null },
    { id: 'test', selected: true, route: { provider: 'p', model: 'm' } },
  ])
  assert.deepEqual(ok.problems, [])
  assert.deepEqual(ok.choices[1].route, { provider: 'p', model: 'm' })

  const missingDep = normalizeChoices(stages, [
    { id: 'impl', selected: false, route: null },
    { id: 'test', selected: true, route: null },
  ])
  assert.ok(missingDep.problems.some(problem => problem.includes('未勾选')))

  const halfRoute = normalizeChoices(stages, [
    { id: 'impl', selected: true, route: { provider: 'p' } },
  ])
  assert.ok(halfRoute.problems.some(problem => problem.includes('同时指定')))
})

test('retest stage gets a unique id and keeps the checks', () => {
  const retest = retestStage([stage('a'), stage('retest-1')], ['检查过期券', '检查满减'])
  assert.equal(retest.id, 'retest-2')
  assert.deepEqual(retest.acceptance, ['检查过期券', '检查满减'])
  assert.equal(retest.dependencies.length, 0)
})


test('rejects non-string declared write scopes instead of silently dropping them', () => {
  for (const writeScope of [null, 42, ['src/**'], { path: 'src' }]) {
    assert.ok(validatePlan({ ...valid, stages: [stage('a', { writeScope }), stage('b')] })
      .some(problem => problem.includes('writeScope 必须是字符串')))
  }
  assert.deepEqual(validatePlan({ ...valid, stages: [stage('a', { writeScope: 'src/**' }), stage('b')] }), [])
})

const codes = warnings => warnings.map(item => `${item.code}@${item.field}`)

test('malformed or missing write scopes warn that the stage will run exclusively', () => {
  const { plan, problems, warnings } = normalizePlan({
    ...valid,
    stages: [
      stage('a', { writeScope: 'src/a.js, src/b.js' }),
      stage('b', { writeScope: 'src/cart/**' }),
      stage('c'),
      stage('d', { writeScope: 'x'.repeat(MAX_WRITE_SCOPE + 1) }),
    ],
  })
  assert.deepEqual(problems, [], 'scope issues never reject the plan')
  assert.deepEqual(codes(warnings), [
    'warnScopeExclusive@stages[0].writeScope',
    'warnScopeMissing@stages[2].writeScope',
    'warnScopeExclusive@stages[3].writeScope',
  ])
  assert.equal(warnings[0].scope, 'src/a.js, src/b.js')
  assert.equal(plan.stages[0].writeScope, 'src/a.js, src/b.js', 'the hint text stays for the subagent')
  assert.equal('writeScope' in plan.stages[3], false, 'an over-long scope is dropped')
  assert.deepEqual(plan.stages.map(stageRunsExclusive), [true, false, true, true])
})

test('writeScope none or readOnly declares a read-only stage without a lease', () => {
  const { plan, problems, warnings } = normalizePlan({
    ...valid,
    stages: [
      stage('review', { writeScope: ' None ' }),
      stage('audit', { readOnly: true }),
      stage('mixed', { readOnly: true, writeScope: 'src/**' }),
    ],
  })
  assert.deepEqual(problems, [])
  assert.deepEqual(codes(warnings), ['warnReadOnlyConflict@stages[2].writeScope'])
  assert.equal(plan.stages[0].readOnly, true)
  assert.equal('writeScope' in plan.stages[0], false)
  assert.equal(plan.stages[1].readOnly, true)
  assert.equal('readOnly' in plan.stages[2], false, 'a declared scope wins over readOnly')
  assert.equal(plan.stages[2].writeScope, 'src/**')
  assert.deepEqual(plan.stages.map(stageRunsExclusive), [false, false, false])
})

test('fixable problems are auto-corrected and returned as warnings', () => {
  const { plan, problems, warnings } = normalizePlan({
    goal: 'g'.repeat(MAX_GOAL + 5),
    acceptance: ['a'.repeat(MAX_ITEM + 1)],
    stages: [
      stage('Impl Cart', { title: 't'.repeat(MAX_TITLE + 1), summary: '  实现购物车优惠券计算  ', writeScope: 'src/a.js', role: 'r'.repeat(MAX_ROLE + 1) }),
      stage('test_2', {
        dependencies: ['Impl Cart', '', 'impl-cart'],
        description: 'd'.repeat(MAX_DESCRIPTION + 1),
        acceptance: ['c'.repeat(MAX_ITEM + 1)],
        summary: 's'.repeat(MAX_SUMMARY + 1),
        writeScope: 'none',
      }),
      stage('ops', { summary: 42, writeScope: 'none' }),
    ],
  })
  assert.deepEqual(problems, [])
  assert.deepEqual(plan.stages.map(item => item.id), ['impl-cart', 'test-2', 'ops'])
  assert.deepEqual(plan.stages[1].dependencies, ['impl-cart'])
  assert.equal(plan.goal.length, MAX_GOAL)
  assert.equal(plan.acceptance[0].length, MAX_ITEM)
  assert.equal(plan.stages[0].title.length, MAX_TITLE)
  assert.equal(plan.stages[0].summary, '实现购物车优惠券计算')
  assert.equal(plan.stages[0].role.length, MAX_ROLE)
  assert.equal(plan.stages[1].description.length, MAX_DESCRIPTION)
  assert.equal(plan.stages[1].acceptance[0].length, MAX_ITEM)
  assert.equal(plan.stages[1].summary.length, MAX_SUMMARY)
  assert.equal('summary' in plan.stages[2], false)
  assert.deepEqual(codes(warnings), [
    'warnTruncated@acceptance[0]',
    'warnIdNormalized@stages[0].id',
    'warnTruncated@stages[0].title',
    'warnTruncated@stages[0].role',
    'warnIdNormalized@stages[1].id',
    'warnTruncated@stages[1].acceptance[0]',
    'warnIdNormalized@stages[1].dependencies[0]',
    'warnDependencyDropped@stages[1].dependencies[1]',
    'warnDependencyDuplicate@stages[1].dependencies[2]',
    'warnTruncated@stages[1].description',
    'warnTruncated@stages[1].summary',
    'warnIgnored@stages[2].summary',
    'warnTruncated@goal',
  ])
  assert.deepEqual(warnings[1], { code: 'warnIdNormalized', field: 'stages[0].id', from: 'Impl Cart', to: 'impl-cart' })
  assert.deepEqual(warnings[0], { code: 'warnTruncated', field: 'acceptance[0]', max: MAX_ITEM })
})

test('ids that cannot be repaired and repairs that collide stay fatal', () => {
  assert.equal(normalizeStageId('  Impl__Cart!! '), 'impl-cart')
  assert.equal(normalizeStageId('42-build'), 'build')
  assert.equal(normalizeStageId('购物车'), '')
  assert.equal(normalizeStageId(`a${'b'.repeat(40)}`).length, 32)
  const problems = validatePlan({ ...valid, stages: [stage('impl'), stage('Impl'), stage('123')] })
  assert.ok(problems.some(problem => problem.includes('"impl" 重复')))
  assert.ok(problems.some(problem => problem.includes('"123" 必须匹配')))
  assert.ok(validatePlan({ ...valid, stages: [stage('a', { dependencies: ['A'] }), stage('b')] })
    .some(problem => problem.includes('不能依赖自身')), 'a repaired self-dependency is still fatal')
})

test('retest checks are de-duplicated and capped at the acceptance limit', () => {
  const many = Array.from({ length: MAX_ACCEPTANCE + 3 }, (_, index) => `检查 ${index}`)
  assert.deepEqual(retestChecks([' a ', 'a', '', null, 'b']), { checks: ['a', 'b'], dropped: 0 })
  const capped = retestChecks(many)
  assert.equal(capped.checks.length, MAX_ACCEPTANCE)
  assert.equal(capped.dropped, 3)
  assert.equal(retestStage([], many).acceptance.length, MAX_ACCEPTANCE)
})
