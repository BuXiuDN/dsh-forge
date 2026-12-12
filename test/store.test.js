import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULTS, normalizeConfig, openConfig, publicConfig, validArtifactDir } from '../lib/store.js'

function fixture(t, raw, extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-store-'))
  const dir = path.join(home, 'storages', 'dsh-forge')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'config.json')
  if (raw !== undefined) fs.writeFileSync(file, raw)
  const store = openConfig({ maxParallel: 3 }, { home, ...extra })
  t.after(() => { store.close(); fs.rmSync(home, { recursive: true, force: true }) })
  return { home, dir, file, store }
}

test('config defaults, bounds, legacy fields and public values are normalized', () => {
  assert.deepEqual(normalizeConfig(null), DEFAULTS)
  assert.equal(normalizeConfig({}).artifacts.enabled, false)
  assert.equal(normalizeConfig({ artifacts: {} }).artifacts.enabled, false)
  assert.equal(normalizeConfig({ artifacts: { enabled: true } }).artifacts.enabled, true)
  const config = normalizeConfig({ maxParallel: 50, maxRetries: -1, maxStages: '4', autoRetry: false, artifacts: { dir: '..\\outside', enabled: false } })
  assert.equal(config.maxParallel, 8)
  assert.equal(config.maxRetries, 0)
  assert.equal(config.maxStages, 4)
  assert.equal(config.autoRetry, false)
  assert.deepEqual(config.artifacts, { dir: 'docs/forge-runs', enabled: false })
  const view = publicConfig(config)
  view.artifacts.dir = 'changed'
  assert.equal(config.artifacts.dir, 'docs/forge-runs')
})

test('legacy artifacts are disabled on migration and explicit opt-in persists', t => {
  const legacy = fixture(t, '{"version":1,"artifacts":{"enabled":true,"dir":"notes/forge"}}')
  assert.equal(legacy.store.get().artifacts.enabled, false)
  assert.equal(legacy.store.get().artifacts.dir, 'notes/forge')
  const unversioned = fixture(t, '{"artifacts":{"enabled":true}}')
  assert.equal(unversioned.store.get().artifacts.enabled, false)
  const optedOut = fixture(t, '{"version":1,"artifacts":{"enabled":false}}')
  assert.equal(optedOut.store.get().artifacts.enabled, false)

  legacy.store.update({ artifacts: { enabled: true } })
  assert.equal(legacy.store.flush(), true)
  const saved = JSON.parse(fs.readFileSync(legacy.file, 'utf8'))
  assert.equal(saved.version, 2)
  assert.equal(saved.artifacts.enabled, true)
  const reopened = openConfig({}, { home: legacy.home })
  t.after(() => reopened.close())
  assert.equal(reopened.get().artifacts.enabled, true)
})
test('memory and preset routes normalize, persist and validate on update', t => {
  const { store, file } = fixture(t, undefined)
  const routeA = { provider: 'p', model: 'a' }
  assert.deepEqual(store.get().presets, { economy: null, balanced: null, quality: null })
  assert.deepEqual(store.get().memory, { stages: [], roles: {} })

  store.update({ presets: { economy: routeA } })
  store.update({ memory: { stages: [{ id: 'impl', title: '实现', route: routeA, acceptance: ['ok'], at: 5 }], roles: { implement: { route: routeA, at: 5 } } } })
  assert.deepEqual(store.get().presets.economy, routeA)
  assert.deepEqual(store.get().memory.stages[0].acceptance, ['ok'])
  assert.equal(store.flush(), true)
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(saved.presets.economy, routeA)
  assert.equal(saved.memory.roles.implement.route.model, 'a')

  const view = publicConfig(store.get())
  assert.deepEqual(view.presets, { economy: routeA, balanced: null, quality: null })
  assert.equal('memory' in view, false, 'memory is exposed per plan, not in the public config')
  assert.throws(() => store.update({ presets: { economy: 'cheap' } }), /route or null/)
  assert.throws(() => store.update({ presets: [] }), /object/)
  assert.deepEqual(normalizeConfig({ presets: { economy: { provider: 'p' }, quality: routeA } }).presets, {
    economy: null, balanced: null, quality: routeA,
  })
})

test('opening and closing an unchanged config preserves its exact bytes', t => {
  const raw = '{ "version": 1, "maxParallel": 7, "unknown": true }\n'
  const { file, store } = fixture(t, raw)
  assert.equal(store.get().maxParallel, 7)
  assert.equal(store.close(), true)
  assert.equal(fs.readFileSync(file, 'utf8'), raw)
  assert.throws(() => store.update({}), /closed/)
})

test('invalid JSON and non-object roots preserve original before replacing', t => {
  for (const raw of ['{"password":"DO_NOT_ECHO", broken', '[]', 'null']) {
    const h = fixture(t, raw)
    const backups = fs.readdirSync(h.dir).filter(name => name.includes('.corrupt-'))
    assert.equal(backups.length, 1)
    assert.equal(fs.readFileSync(path.join(h.dir, backups[0]), 'utf8'), raw)
    assert.ok(!h.store.getError().includes('DO_NOT_ECHO'))
    assert.match(h.store.getError(), /preserved/)
    h.store.update({ maxParallel: 6 })
    assert.equal(h.store.flush(), true)
    assert.equal(JSON.parse(fs.readFileSync(h.file, 'utf8')).maxParallel, 6)
    assert.match(h.store.getError(), /preserved/, 'recovery warning remains visible after a successful save')
  }
})

test('failed quarantine and read errors prevent any overwrite of the only copy', t => {
  for (const fault of ['renameSync', 'readFileSync']) {
    const io = { ...fs, [fault]() { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }) } }
    const h = fixture(t, '{broken', { fs: io })
    assert.match(h.store.getError(), /will not be overwritten/)
    assert.throws(() => h.store.update({ maxParallel: 6 }), /will not be overwritten/)
    h.store.close()
    assert.equal(fs.readFileSync(h.file, 'utf8'), '{broken')
  }
})

test('a newer config version is left intact and cannot be overwritten by a downgrade', t => {
  const raw = '{"version":999,"custom":"preserve"}'
  const h = fixture(t, raw)
  assert.match(h.store.getError(), /Unsupported config version/)
  assert.throws(() => h.store.reset(), /Unsupported config version/)
  h.store.close()
  assert.equal(fs.readFileSync(h.file, 'utf8'), raw)
  assert.deepEqual(fs.readdirSync(h.dir), ['config.json'])
})

test('atomic temp files are unique, exclusive, cleaned, and a failed write is retryable', t => {
  let fails = true
  const names = [], flags = []
  const io = { ...fs,
    writeFileSync(file, ...args) { names.push(file); flags.push(args[1]?.flag); return fs.writeFileSync(file, ...args) },
    renameSync(from, to) { if (fails) throw Object.assign(new Error('disk busy'), { code: 'EBUSY' }); return fs.renameSync(from, to) },
  }
  const h = fixture(t, '{"version":1,"maxParallel":4}', { fs: io })
  h.store.update({ maxParallel: 7 })
  assert.equal(h.store.flush(), false)
  assert.match(h.store.getError(), /not saved/)
  assert.equal(JSON.parse(fs.readFileSync(h.file, 'utf8')).maxParallel, 4)
  assert.deepEqual(fs.readdirSync(h.dir), ['config.json'])
  fails = false
  assert.equal(h.store.flush(), true)
  assert.equal(h.store.getError(), null)
  assert.equal(JSON.parse(fs.readFileSync(h.file, 'utf8')).maxParallel, 7)
  assert.equal(new Set(names).size, 2)
  assert.deepEqual(flags, ['wx', 'wx'])
})

test('debounced writes retry transient disk failures without additional user edits', async t => {
  let fails = 2
  const io = { ...fs, renameSync(from, to) { if (fails-- > 0) throw new Error('temporary busy'); return fs.renameSync(from, to) } }
  const h = fixture(t, undefined, { fs: io, debounceMs: 2 })
  h.store.update({ autoRetry: false })
  // Poll instead of one fixed sleep: under a loaded coverage run the three
  // debounced timers can take longer than 70ms. Only success ends early.
  for (let waited = 0; waited < 2000 && fails >= 0; waited += 10) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(fails, -1, 'two failures and one successful rename')
  assert.equal(h.store.getError(), null)
  assert.equal(JSON.parse(fs.readFileSync(h.file, 'utf8')).autoRetry, false)
})

test('artifact options merge independently and reject directory escapes', t => {
  const h = fixture(t)
  h.store.update({ artifacts: { dir: 'notes/forge' } })
  h.store.update({ artifacts: { enabled: false } })
  assert.deepEqual(h.store.get().artifacts, { dir: 'notes/forge', enabled: false })
  for (const dir of ['../oops', 'a/../b', '/tmp', 'C:\\tmp', '\\\\server\\share', 'a//b', './a', '.', 'a:*', 'a\u0000', 'a/NUL', 'con.txt', 'a/end.', 'a/end ']) {
    assert.equal(validArtifactDir(dir), false, dir)
    assert.throws(() => h.store.update({ artifacts: { dir } }), /relative path/)
  }
  h.store.reset()
  assert.deepEqual(h.store.get(), DEFAULTS)
})
