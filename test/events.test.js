import test from 'node:test'
import assert from 'node:assert/strict'
import { RECORD, RECORD_SCHEMAS, NS, recordName, jsonSafe, truncate, truncateList, stageSpec, stageSettledSchema, summarySchema, stageSettledData, nudgeKey } from '../lib/events.js'

test('every emitted record has a schema and foreign namespaces are rejected', () => {
  assert.deepEqual(Object.values(RECORD).map(type => recordName(type)).sort(), Object.keys(RECORD_SCHEMAS).sort())
  for (const value of [null, 1, 'plugin:other/mode', 'mode']) assert.equal(recordName(value), undefined)
  assert.equal(recordName(`${NS}mode`), 'mode')
})

test('bounded text normalizes line endings and JSON guards cycles and bigint', () => {
  assert.equal(truncate(' a\r\nb\rc ', 100), 'a\nb\nc')
  assert.equal(truncate('abcdef', 4), 'abc…')
  assert.equal(truncateList(Array(40).fill('x'), 5).length, 30)
  assert.deepEqual(truncateList(['', ' ', 'x'], 5), ['x'])
  const cycle = {}; cycle.self = cycle
  assert.equal(jsonSafe(cycle), null)
  assert.equal(jsonSafe({ value: 1n }), null)
  const source = { nested: { ok: true } }; const copy = jsonSafe(source)
  copy.nested.ok = false
  assert.equal(source.nested.ok, true)
})

test('stage specs require identities cap reports and deduplicate dependencies', () => {
  for (const stage of [{}, { id: 'a' }, { id: '', title: 'a' }]) assert.throws(() => stageSpec(stage))
  const stage = stageSpec({ id: ' a ', title: 'x'.repeat(250), description: 'd'.repeat(5000), acceptance: Array(50).fill('c'.repeat(2000)), dependencies: ['one', 'one', ' two '] })
  assert.equal(stage.id, 'a')
  assert.equal(stage.title.length, 200)
  assert.equal(stage.description.length, 4000)
  assert.equal(stage.acceptance.length, 30)
  assert.equal(stage.acceptance[0].length, 1000)
  assert.deepEqual(stage.dependencies, ['one', 'two'])
})

test('settled records fail closed and retain the expected route without mutating input', () => {
  const source = { planId: 'p', stageId: 's', status: 'invented', attempt: -1, route: { provider: 'p', model: 'm' }, delivered: Array(80).fill('d'.repeat(18000)), checks: Array(80).fill({ text: 'test', passed: true }), diagnostic: 'x'.repeat(2000) }
  const result = stageSettledSchema.parse(source)
  assert.equal(result.status, 'failed')
  assert.equal(result.attempt, 0)
  assert.equal(result.delivered.length, 50)
  assert.equal(result.delivered[0].length, 16000)
  assert.equal(result.checks.length, 60)
  assert.equal(result.checks[0].status, 'passed')
  assert.equal(result.diagnostic.length, 1000)
  assert.deepEqual(result.expectedRoute, source.route)
  assert.equal(source.delivered.length, 80)
  assert.equal(stageSettledData({ planId: 'p', stageId: 's', at: 123 }).at, 123)
})

test('summary counters derive from items and notice keys isolate revision and round', () => {
  const summary = summarySchema.parse({ planId: 'p', checks: { total: 999, passed: 999, items: [{ text: 'yes', status: 'passed' }, { text: 'no', status: 'unknown' }] }, stats: { completed: -1, totalStages: Infinity } })
  assert.equal(summary.checks.total, 2)
  assert.equal(summary.checks.passed, 1)
  assert.equal(summary.checks.items[1].status, 'failed')
  assert.equal(summary.stats.completed, 0)
  assert.equal(summary.stats.totalStages, 0)
  assert.equal(nudgeKey('p', 0, -2), 'p:1:0')
  assert.notEqual(nudgeKey('p', 1, 0), nudgeKey('p', 1, 1))
  assert.notEqual(nudgeKey('p', 1, 0), nudgeKey('p', 2, 0))
})
