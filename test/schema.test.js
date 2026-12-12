import test from 'node:test'
import assert from 'node:assert/strict'
import { schema, record, text, object, array, bool, int, number, route } from '../lib/schema.js'

test('structural primitives do not coerce strings booleans arrays or unsafe numbers', () => {
  assert.equal(text(42, 'fallback'), 'fallback')
  assert.deepEqual(object([]), {})
  assert.deepEqual(object(null), {})
  assert.deepEqual(array({ length: 1 }), [])
  assert.equal(bool('false', true), true)
  assert.equal(int(1.5, 9), 9)
  assert.equal(int(Number.MAX_SAFE_INTEGER + 1, 9), 9)
  for (const value of [Infinity, NaN, '1']) assert.equal(number(value, 9), 9)
  assert.equal(number(1.5), 1.5)
})

test('route inherits only when absent or incomplete and preserves explicit effort', () => {
  for (const value of [null, undefined, [], 'x', {}, { provider: 'p' }, { model: 'm' }]) assert.equal(route(value), null)
  assert.deepEqual(route({ provider: 'p', model: 'm', reasoningEffort: 'high', token: 'ignored' }), { provider: 'p', model: 'm', reasoningEffort: 'high' })
  assert.deepEqual(route({ provider: 'p', model: 'm', reasoningEffort: '' }), { provider: 'p', model: 'm' })
})

test('schema and record expose consistent parse errors and normalization failures', () => {
  const positive = schema(value => value > 0 ? { ok: true, value } : { ok: false, error: 'positive required' })
  assert.equal(positive.parse(1), 1)
  assert.equal(positive.safeParse(1).data, 1)
  assert.throws(() => positive.parse(0), /positive required/)
  assert.equal(positive.safeParse(0).success, false)
  const normalized = record(value => { if (!value.id) throw new Error('id required'); return { id: value.id } })
  for (const value of [null, [], 1, {}, { other: true }]) {
    assert.equal(normalized.safeParse(value).success, false)
    assert.throws(() => normalized.parse(value), TypeError)
  }
  assert.deepEqual(normalized.parse({ id: 'a', extra: 1 }), { id: 'a' })
})
