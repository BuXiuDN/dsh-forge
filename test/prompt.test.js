import test from 'node:test'
import assert from 'node:assert/strict'
import { allSettledMessage, childPrompt, planDecisionMessage, POLICY, policyText, STAGE_REPORT_SCHEMA } from '../lib/prompt.js'

test('stage prompt preserves task and criteria while requiring scope escalation through leftovers', () => {
  const value = childPrompt({ goal: 'cart', acceptance: ['works'], stage: {
    title: 'Implement', description: 'keep existing behavior', acceptance: ['unit test'], writeScope: 'src/cart/**',
  } })
  for (const text of ['cart', 'works', 'keep existing behavior', 'unit test', 'src/cart/**',
    'not filesystem permission', 'Do not expand', 'leftovers', 'sandbox permissions']) assert.ok(value.includes(text), text)
  assert.ok(POLICY.includes('overlapping scopes are serialized'))
  assert.match(value, /Work visibly like a normal conversation/)
  assert.match(value, /visible in the child conversation/)
})

test('stage prompt numbers acceptance points and the report schema requires index and a status enum', () => {
  const value = childPrompt({ goal: 'cart', acceptance: [], stage: {
    title: 'Implement', description: 'd', acceptance: ['adds totals', 'keeps tests green'],
  } })
  assert.match(value, /A1\. adds totals\nA2\. keeps tests green/)
  assert.match(value, /index \(1 for A1/)
  assert.doesNotMatch(value, /checks\[\{text, passed\}\]/)
  assert.match(childPrompt({ goal: 'g', acceptance: [], stage: { title: 'Only title', description: 'd', acceptance: [] } }), /A1\. Only title/)
  const item = STAGE_REPORT_SCHEMA.properties.checks.items
  assert.deepEqual(item.required, ['index', 'text', 'status'])
  assert.deepEqual(item.properties.status.enum, ['passed', 'failed', 'skipped'])
  assert.equal(item.properties.evidence.type, 'string')
  assert.equal(item.properties.passed, undefined)
})

test('stage report uses only keywords accepted by the DSH structured-output subset', () => {
  // The desktop host rejects unsupported keywords before a child session can start.
  const supported = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description'])
  function check(schema, path = 'schema') {
    for (const [key, value] of Object.entries(schema)) {
      assert.ok(supported.has(key), `${path}.${key} is unsupported`)
      if (key === 'properties') {
        for (const [name, property] of Object.entries(value)) check(property, `${path}.properties.${name}`)
      } else if (key === 'items' || (key === 'additionalProperties' && typeof value === 'object')) {
        check(value, `${path}.${key}`)
      } else if (key === 'oneOf') {
        value.forEach((item, i) => check(item, `${path}.oneOf[${i}]`))
      }
    }
  }
  check(STAGE_REPORT_SCHEMA)
  assert.equal(STAGE_REPORT_SCHEMA.properties.checks.items.properties.index.type, 'integer')
})

test('POLICY describes the Host summary and the Lead enrichment rules instead of per-stage messages', () => {
  assert.doesNotMatch(POLICY, /Stage results arrive as messages/)
  assert.match(POLICY, /writes the task summary itself/)
  assert.match(POLICY, /cannot upgrade a point the stage reported failed or skipped/)
  assert.match(POLICY, /counted separately/)
})

test('the all-settled notice lists the acceptance text that did not pass and says the summary is optional', () => {
  const stages = [
    { id: 'a', title: 'A', acceptance: ['compiles', 'tests pass'] },
    { id: 'b', title: 'B', acceptance: ['docs'] },
  ]
  const runs = {
    a: { status: 'completed', delivered: ['done'], checks: [{ index: 1, text: 'compiles', status: 'passed' }, { index: 2, text: 'tests pass', status: 'failed', evidence: '1 failing' }], leftovers: [] },
    b: { status: 'skipped', delivered: [], checks: [], leftovers: [] },
  }
  const message = allSettledMessage({ planId: 'p1' }, stages, runs, { checks: { passed: 1, total: 3 } })
  assert.match(message, /1\/3/)
  const fence = /```json\n([\s\S]*?)\n```/.exec(message)
  assert.ok(fence, 'the machine data is one fenced json block')
  assert.ok(message.indexOf(fence[0]) > message.indexOf('阶段结果'), 'human text comes before the json block')
  assert.ok(message.trimEnd().endsWith('没有补充时直接结束本回合，等待用户决定。'), 'the instruction closes the message')
  const data = JSON.parse(fence[1])
  assert.equal(data.planId, 'p1')
  assert.deepEqual(data.stages.map(item => [item.id, item.acceptance, item.notPassed.map(point => [point.point, point.text, point.status])]), [
    ['a', { passed: 1, total: 2 }, [['A2', 'tests pass', 'failed']]],
    ['b', { passed: 0, total: 1 }, [['A1', 'docs', 'skipped']]],
  ])
  assert.equal(data.stages[0].notPassed[0].evidence, '1 failing')
  assert.match(message, /未通过 A2：tests pass（证据：1 failing）/)
  assert.match(message, /checks 可省略/)
  assert.doesNotMatch(allSettledMessage({ planId: 'p1' }, stages, runs), /Host 已按阶段报告生成/)
})

test('the all-settled notice accepts localized copy for the expanded body', () => {
  const stages = [{ id: 'a', title: 'Build', acceptance: ['builds'] }]
  const runs = { a: { status: 'failed', checks: [{ index: 1, text: 'builds', status: 'failed' }], leftovers: ['retry later'] } }
  const message = allSettledMessage({ planId: 'p1' }, stages, runs, { checks: { passed: 0, total: 1 } }, {
    head: 'All selected stages finished ({passed}/{total}).',
    noSummaryHead: 'All selected stages finished.',
    results: 'Stage results:',
    acceptance: 'Acceptance: {passed}/{total} passed',
    notPassed: 'Not passed {point}: {text}',
    evidence: ' (evidence: {evidence})',
    leftovers: 'Leftovers: {items}',
    diagnostic: 'Diagnostic: {text}',
    instruction: 'End the turn.',
  })
  for (const text of ['All selected stages finished (0/1).', 'Stage results:', 'Acceptance: 0/1 passed', 'Not passed A1: builds', 'Leftovers: retry later', 'End the turn.']) {
    assert.ok(message.includes(text), text)
  }
  assert.doesNotMatch(message, /阶段结果|验收/)
})

test('the plan-start wake message is human and carries no stage ids', () => {
  const message = planDecisionMessage('start', { count: 2, ids: ['impl-cart', 'api-v2'] })
  assert.match(message, /2 个阶段/)
  assert.doesNotMatch(message, /impl-cart|api-v2/)
})

test('read-only stage prompt forbids file changes instead of describing a write scope', () => {
  const value = childPrompt({ goal: 'cart', acceptance: [], stage: {
    title: 'Review', description: 'review the diff', acceptance: ['report'], readOnly: true,
  } })
  assert.ok(value.includes('declared read-only'))
  assert.ok(value.includes('do not create, modify, or delete any file'))
  assert.equal(value.includes('Declared write scope'), false)
  assert.equal(value.includes('Do not expand your declared write scope'), false)
})

test('policy follows maxStages and forbids internal identifiers in user replies', () => {
  assert.ok(policyText({ maxStages: 5 }).includes('with 2-5 stages'))
  assert.ok(policyText({ maxStages: 1 }).includes('with 2-12 stages'), 'invalid values fall back to the default')
  assert.equal(POLICY, policyText({ maxStages: 12 }))
  assert.equal(/2-12|2–12/.test(policyText({ maxStages: 8 })), false)
  for (const text of ['never mention tool names, the planId, or stage ids', 'by their titles', 'writeScope "none"', 'summary (at most 40 characters', 'with warnings']) {
    assert.ok(POLICY.includes(text), text)
  }
})
