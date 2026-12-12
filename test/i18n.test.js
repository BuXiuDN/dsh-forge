import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

// The Client half is a module-loader script; load it once with the same stubs
// the other Client tests use, then read the dictionary test hook.
const stubReact = {
  createElement: () => ({}),
  useEffect() {},
  useMemo: factory => factory(),
  useRef: value => ({ current: value }),
  useState: value => [value, () => {}],
}
const stubPrimitives = {}
const stubModule = specifier => {
  if (specifier === 'react') return stubReact
  if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return stubPrimitives
  throw new Error(`unexpected module ${specifier}`)
}
const loaded = []
globalThis.window = { __ModuleLoader__: { load(value) { loaded.push(value) } } }
await import('../lib/client.js')
const client = loaded[0].factory(stubModule)
const { zh, en } = client.__dictionary

const CJK = /[㐀-鿿豈-﫿]/
const keys = value => Object.keys(value).sort()

function flatKeys(value, prefix = '') {
  const result = []
  for (const [key, entry] of Object.entries(value)) {
    const name = prefix === '' ? key : `${prefix}.${key}`
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) result.push(...flatKeys(entry, name))
    else result.push(name)
  }
  return result.sort()
}

test('the Client dictionary has identical zh and en keys', () => {
  assert.deepEqual(keys(zh), keys(en))
  for (const key of keys(zh)) {
    assert.equal(typeof zh[key], 'string', `zh.${key}`)
    assert.equal(typeof en[key], 'string', `en.${key}`)
    assert.notEqual(zh[key].trim(), '', `zh.${key} must not be empty`)
    assert.notEqual(en[key].trim(), '', `en.${key} must not be empty`)
  }
})

test('the English Client dictionary snapshot contains no CJK', () => {
  for (const [key, value] of Object.entries(en)) assert.equal(CJK.test(value), false, `en.${key}: ${value}`)
  assert.equal(CJK.test(JSON.stringify(en)), false)
})

test('locale/zh.json and locale/en.json have identical keys', async () => {
  const root = path.resolve(import.meta.dirname, '..')
  const zhJson = JSON.parse(await fs.readFile(path.join(root, 'locale/zh.json'), 'utf8'))
  const enJson = JSON.parse(await fs.readFile(path.join(root, 'locale/en.json'), 'utf8'))
  assert.deepEqual(flatKeys(zhJson), flatKeys(enJson))
})

test('the English locale snapshot contains no CJK', async () => {
  const root = path.resolve(import.meta.dirname, '..')
  const enJson = JSON.parse(await fs.readFile(path.join(root, 'locale/en.json'), 'utf8'))
  for (const key of flatKeys(enJson)) {
    const value = key.split('.').reduce((current, part) => current?.[part], enJson)
    assert.equal(typeof value, 'string', key)
    assert.equal(CJK.test(value), false, `locale/en.json ${key}: ${value}`)
  }
})
