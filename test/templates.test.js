import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { planConfirmedData } from '../lib/events.js'
import { MAX_TEMPLATES, MAX_TEMPLATE_STORE_BYTES, openTemplateStore } from '../lib/store.js'
import { MAX_TEMPLATE_NAME, MAX_TEMPLATE_STAGES, normalizeTemplateName, templateFromConfirmedPlan } from '../lib/templates.js'

const secret = 'sk-' + 'synthetic0Never1Real2'
const owner = 'opaque-parent-session'
const child = 'opaque-worker-session'

function confirmed() {
  const value = planConfirmedData({
    planId: 'run-123', at: 9, acceptance: ['Run the regression checks'], stages: [
      { id: 'inspect', title: 'Inspect', description: 'Read affected modules', summary: 'Inspect modules', acceptance: ['List impacted modules'], dependencies: [], role: 'review', readOnly: true, selected: true },
      { id: 'change', title: 'Edited title', description: 'Edited implementation', acceptance: ['Edited criterion'], dependencies: ['inspect'], writeScope: 'lib/**', role: 'implement', selected: true, route: { provider: secret, model: 'route-only-model' }, expectedRoute: { provider: 'inherited-provider', model: 'inherited-model' } },
      { id: 'check', title: 'Check', description: 'Optional checks', acceptance: ['Count regressions'], dependencies: ['change'], selected: false },
    ],
  })
  Object.assign(value, { sessionId: owner, goal: 'original-requirement', logs: ['raw-event-log'], runs: { inspect: { delivered: 'stage-output' } } })
  Object.assign(value.stages[1], { sessionId: child, logs: ['raw-stage-log'], diagnostic: 'raw-stage-diagnostic' })
  return value
}

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-templates-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return { home, store: openTemplateStore({ home }) }
}

test('confirmed plan extraction preserves only the reusable stage graph and acceptance', () => {
  const source = confirmed()
  const copy = templateFromConfirmedPlan(source)
  assert.deepEqual(copy, {
    acceptance: ['Run the regression checks'],
    stages: [
      { id: 'inspect', title: 'Inspect', description: 'Read affected modules', summary: 'Inspect modules', acceptance: ['List impacted modules'], dependencies: [], role: 'review', readOnly: true, selected: true },
      { id: 'change', title: 'Edited title', description: 'Edited implementation', acceptance: ['Edited criterion'], dependencies: ['inspect'], writeScope: 'lib/**', role: 'implement', selected: true },
      { id: 'check', title: 'Check', description: 'Optional checks', acceptance: ['Count regressions'], dependencies: ['change'], selected: false },
    ],
  })
  copy.acceptance.push('other')
  copy.stages[1].dependencies.pop()
  assert.equal(source.acceptance.length, 1)
  assert.deepEqual(source.stages[1].dependencies, ['inspect'])
})

test('named template survives reopening without source-session, model or diagnostic data', t => {
  const { home, store } = fixture(t)
  assert.deepEqual(store.list(), [])
  assert.equal(fs.existsSync(store.file), false)
  const source = confirmed()
  source.acceptance[0] = `Retry after session ${owner}`
  source.stages[1].description = `Read worker ${child}\nAPI key: ${secret}`
  const saved = store.save('  回归 Café  ', source, { sessionIds: [owner, child] })
  assert.equal(saved.name, '回归 Café')
  assert.deepEqual(saved.acceptance, ['Retry after session [REDACTED]'])
  assert.match(saved.stages[1].description, /^Read worker \[REDACTED\]\nAPI key: \[REDACTED\]$/)
  const raw = fs.readFileSync(store.file, 'utf8')
  for (const value of [owner, child, secret, 'run-123', 'original-requirement', 'raw-event-log', 'raw-stage-log', 'stage-output', 'raw-stage-diagnostic', 'route-only-model', 'inherited-provider', 'inherited-model', 'expectedRoute', 'sessionId']) {
    assert.equal(raw.includes(value), false)
  }
  const reopened = openTemplateStore({ home })
  assert.deepEqual(reopened.list(), ['回归 Café'])
  assert.deepEqual(reopened.get('回归 Cafe\u0301'), saved)
  saved.stages[0].title = 'not persisted'
  assert.equal(reopened.get('回归 Café').stages[0].title, 'Inspect')
  assert.equal(fs.existsSync(path.join(path.dirname(store.file), 'config.json')), false)
})

test('names are bounded, safe to render as one line, and never used as filesystem paths', t => {
  const { store } = fixture(t)
  for (const name of ['', 'x'.repeat(MAX_TEMPLATE_NAME + 1), 'first\nsecond', '\u202econtrol', secret]) {
    assert.throws(() => normalizeTemplateName(name), /Template name/)
  }
  assert.throws(() => store.save(owner, confirmed(), { sessionIds: [owner] }), /sensitive/)
  const name = '../../__proto__'
  const record = store.save(name, confirmed())
  assert.deepEqual(store.get(name), record)
  assert.deepEqual(fs.readdirSync(path.dirname(store.file)), ['templates.json'])
  const before = fs.readFileSync(store.file, 'utf8')
  assert.throws(() => store.save(` ${name} `, confirmed()), /already exists/)
  assert.equal(fs.readFileSync(store.file, 'utf8'), before)
  assert.equal(store.remove(name), true)
  assert.equal(store.remove(name), false)
  assert.equal(store.get(name), null)
})

test('rejects proposals, invalid dependency graphs and oversized fields without repairing them', () => {
  assert.throws(() => templateFromConfirmedPlan(null), /confirmed plan/)
  const rejected = [
    [source => { delete source.stages[0].selected }, /confirmed stage selections/],
    [source => { source.stages[0].selected = false }, /dependencies are invalid/],
    [source => { source.stages[0].dependencies = ['change'] }, /cycle/],
    [source => { source.stages[1].dependencies = ['inspect', 'inspect'] }, /dependencies are invalid/],
    [source => { source.stages[1].dependencies = ['unknown'] }, /dependencies are invalid/],
    [source => { source.stages[0].id = 'UPPER' }, /stage id is invalid/],
    [source => { source.stages[1].id = 'inspect' }, /unique stage ids/],
    [source => { source.stages[0].writeScope = 'lib/**' }, /read-only/],
    [source => { source.stages[1].writeScope = child }, /sensitive/],
    [source => { source.stages[1].acceptance = ['x'.repeat(1001)] }, /stage acceptance/],
    [source => { source.stages[1].acceptance = Array(1) }, /stage acceptance/],
    [source => { source.stages = Array(MAX_TEMPLATE_STAGES + 1) }, /stages/],
    [source => { source.acceptance = [] }, /acceptance requires/],
  ]
  for (const [edit, error] of rejected) {
    const source = confirmed()
    edit(source)
    assert.throws(() => templateFromConfirmedPlan(source, { sessionIds: [child] }), error)
  }
})

test('record limit preserves existing entries and removal makes a slot available', t => {
  const { home, store } = fixture(t)
  const secondHandle = openTemplateStore({ home })
  for (let n = 0; n < MAX_TEMPLATES; n++) (n % 2 ? secondHandle : store).save(`Template ${n}`, confirmed())
  assert.equal(store.list().length, MAX_TEMPLATES)
  assert.throws(() => store.save('Extra', confirmed()), /store is full/)
  assert.equal(secondHandle.remove('Template 0'), true)
  assert.equal(store.save('Extra', confirmed()).name, 'Extra')
  assert.equal(secondHandle.list().at(-1), 'Extra')
})

test('file byte limit bounds writes and reads (UTF-8 bytes, not JS characters)', t => {
  const { store } = fixture(t)
  const source = {
    acceptance: ['check'],
    stages: Array.from({ length: MAX_TEMPLATE_STAGES }, (_, n) => ({
      id: `stage-${n}`, title: 'Change something', description: '文'.repeat(4000),
      acceptance: Array(30).fill('验'.repeat(1000)), dependencies: [], selected: true,
    })),
  }
  store.save('First', source)
  assert.throws(() => store.save('Second', source), /store byte limit/)
  assert.deepEqual(store.list(), ['First'])
  fs.truncateSync(store.file, MAX_TEMPLATE_STORE_BYTES + 1)
  assert.throws(() => store.list(), /exceeds the byte limit/)
})

test('malformed, unsupported, and structurally invalid stores are not overwritten', t => {
  const { store } = fixture(t)
  fs.mkdirSync(path.dirname(store.file), { recursive: true })
  for (const [contents, error] of [
    ['{"not valid"', /Invalid template store JSON/],
    ['{"version":2,"templates":[]}', /Unsupported template store version/],
    ['{"version":1,"templates":[{"name":"Not a plan"}]}', /confirmed plan/],
    [JSON.stringify({ version: 1, templates: [confirmed(), confirmed()].map(plan => ({ name: 'Duplicate', ...plan })) }), /Duplicate name/],
  ]) {
    fs.writeFileSync(store.file, contents)
    assert.throws(() => store.save('New name', confirmed()), error)
    assert.equal(fs.readFileSync(store.file, 'utf8'), contents)
  }
})

test('failed atomic replacement does not report success or leave a temporary file', t => {
  const { home, store } = fixture(t)
  store.save('Existing', confirmed())
  const broken = openTemplateStore({ home, fs: { ...fs, renameSync() { throw new Error('injected rename error') } } })
  assert.throws(() => broken.save('New', confirmed()), /injected rename error/)
  assert.deepEqual(store.list(), ['Existing'])
  assert.deepEqual(fs.readdirSync(path.dirname(store.file)), ['templates.json'])
})
