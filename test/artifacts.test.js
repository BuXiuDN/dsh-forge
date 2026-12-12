import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ForgeArtifactStore, buildPlanMarkdown, buildSummaryMarkdown, buildStageMarkdown } from '../lib/artifacts.js'

const stateFor = (planId = 'plan-one') => ({
  active: true,
  plan: { planId, goal: '需求 **Markdown**', acceptance: ['全局检查'], stages: [{ id: 'impl', title: '实现', description: '保留\n\n```js\nconst answer = 42\n```', acceptance: ['检查一'], dependencies: [], selected: true, route: { provider: 'provider', model: 'expected' } }] },
  runs: { impl: { stageId: 'impl', status: 'completed', attempt: 1, expectedRoute: { provider: 'provider', model: 'expected' }, actualRoute: { provider: 'provider', model: 'actual' }, delivered: ['## 完整报告\n\n' + '正文'.repeat(1000)], checks: [{ text: '检查一', status: 'passed' }], leftovers: [] } },
  summary: { planId, at: 123, delivered: [{ stageId: 'impl', title: '实现', summary: '## 小结报告\n\n完成' }], checks: { passed: 1, total: 1, items: [{ text: '检查一', status: 'passed', source: 'model', stageId: 'impl' }] }, leftovers: ['待人工复核'] },
})

async function temporary(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forge-artifacts-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

test('Markdown exporters preserve full rich text, checks and actual/expected models', () => {
  const state = stateFor()
  assert.match(buildPlanMarkdown(state), /```js\nconst answer = 42\n```/)
  const summary = buildSummaryMarkdown(state)
  assert.match(summary, /1\/1 通过/)
  assert.match(summary, /## 小结报告/)
  assert.match(summary, /待人工复核/)
  const stage = buildStageMarkdown(state.plan.stages[0], state.runs.impl)
  assert.match(stage, /期望模型：provider \/ expected/)
  assert.match(stage, /实际模型：provider \/ actual/)
  assert.ok(stage.includes('正文'.repeat(1000)))
})

test('exports the plan, process, summary, event history and each stage attempt in the workspace', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const state = stateFor()
  const first = await store.writeSnapshot({ workspace, sessionId: 's1', state, event: { type: 'plugin:dsh-forge-mode/stage-settled', seq: 1, data: { planId: 'plan-one', ...state.runs.impl } } })
  assert.equal(first.ok, true, first.error)
  state.runs.impl = { ...state.runs.impl, attempt: 2, status: 'failed', diagnostic: 'second attempt' }
  await store.writeSnapshot({ workspace, sessionId: 's1', state, event: { type: 'plugin:dsh-forge-mode/summary', seq: 2, data: state.summary } })
  await store.flush()
  const dir = path.join(workspace, 'docs', 'forge-runs', 'plan-one')
  for (const file of ['plan.md', 'process.md', 'summary.md', 'events.json', 'state.json', 'owner.json', 'stages/impl-attempt-1.md', 'stages/impl-attempt-2.md', 'summaries/2.md']) assert.ok((await fs.stat(path.join(dir, file))).isFile(), file)
  assert.match(await fs.readFile(path.join(dir, 'stages/impl-attempt-1.md'), 'utf8'), /状态：completed/)
  assert.match(await fs.readFile(path.join(dir, 'stages/impl-attempt-2.md'), 'utf8'), /second attempt/)
  assert.equal((await fs.readdir(dir)).some(name => name.endsWith('.tmp') || name === '.write-lock'), false)
})

test('concurrent snapshots across instances stay ordered and keep histories isolated by plan', async t => {
  const workspace = await temporary(t)
  const stores = [new ForgeArtifactStore(), new ForgeArtifactStore()]
  const writes = []
  for (let seq = 1; seq <= 12; seq++) writes.push(stores[seq % 2].writeSnapshot({ workspace, sessionId: 's1', state: stateFor(), event: { type: 'plugin:dsh-forge-mode/model-check', seq, data: { planId: 'plan-one', expectedRoute: { model: `model-${seq}` } } } }))
  writes.push(stores[0].writeSnapshot({ workspace, sessionId: 's2', state: stateFor('plan-two'), event: { type: 'other', seq: 99, data: { planId: 'plan-two' } } }))
  for (const result of await Promise.all(writes)) assert.equal(result.ok, true, result.error)
  await Promise.all(stores.map(store => store.flush()))
  const events = JSON.parse(await fs.readFile(path.join(workspace, 'docs/forge-runs/plan-one/events.json'), 'utf8'))
  assert.deepEqual(events.map(event => event.seq), Array.from({ length: 12 }, (_, i) => i + 1))
  assert.equal(events[11].data.expectedRoute.model, 'model-12')
  const repeat = await stores[0].writeSnapshot({ workspace, sessionId: 's1', state: stateFor(), event: events[0] })
  assert.equal(repeat.ok, true)
  assert.equal(JSON.parse(await fs.readFile(path.join(workspace, 'docs/forge-runs/plan-one/events.json'), 'utf8')).length, 12)
})

test('rejects path escape, absent workspace, foreign owners and event plan mismatch without throwing', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  for (const planId of ['../escape', 'plan/other', 'CON', 'C:\\escape', '.']) {
    assert.equal((await store.writeSnapshot({ workspace, sessionId: 's1', state: stateFor(planId) })).ok, false)
  }
  assert.equal((await store.writeSnapshot({ sessionId: 's1', state: stateFor() })).ok, false)
  assert.equal((await store.writeSnapshot({ workspace, sessionId: 's1', state: stateFor(), event: { data: { planId: 'another' } } })).ok, false)
  assert.equal((await store.writeSnapshot({ workspace, sessionId: 'owner', state: stateFor() })).ok, true)
  const foreign = await store.writeSnapshot({ workspace, sessionId: 'foreign', state: stateFor() })
  assert.equal(foreign.ok, false)
  assert.match(foreign.error, /different session/)
  assert.equal((await store.writeSnapshot(null)).ok, false)
  const owner = JSON.parse(await fs.readFile(path.join(workspace, 'docs/forge-runs/plan-one/owner.json'), 'utf8'))
  assert.equal(owner.sessionId, 'owner')
})

test('existing locks fail promptly and preserve the previous snapshot', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const first = await store.writeSnapshot({ workspace, sessionId: 's1', state: stateFor() })
  assert.equal(first.ok, true)
  const lock = path.join(first.directory, '.write-lock')
  await fs.mkdir(lock)
  const result = await store.writeSnapshot({ workspace, sessionId: 's1', state: stateFor() })
  assert.equal(result.ok, false)
  assert.match(result.error, /locked/)
  assert.ok((await fs.stat(lock)).isDirectory())
})

test('a settled event keeps the matching projected model audit and each summary revision', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const state = stateFor()
  const settled = { planId: 'plan-one', stageId: 'impl', attempt: 1, status: 'completed', delivered: ['# Settled report'] }
  const first = await store.writeSnapshot({ workspace, sessionId: 's1', state, event: { type: 'plugin:dsh-forge-mode/stage-settled', seq: 1, data: settled } })
  assert.equal(first.ok, true)
  assert.match(await fs.readFile(path.join(first.directory, 'stages/impl-attempt-1.md'), 'utf8'), /实际模型：provider \/ actual/)
  await store.writeSnapshot({ workspace, sessionId: 's1', state, event: { type: 'plugin:dsh-forge-mode/summary', seq: 2, data: state.summary } })
  state.summary.delivered[0].summary = 'Replacement summary'
  await store.writeSnapshot({ workspace, sessionId: 's1', state, event: { type: 'plugin:dsh-forge-mode/summary', seq: 3, data: state.summary } })
  assert.match(await fs.readFile(path.join(first.directory, 'summaries/2.md'), 'utf8'), /小结报告/)
  assert.match(await fs.readFile(path.join(first.directory, 'summaries/3.md'), 'utf8'), /Replacement summary/)
})

test('symlinked output directories are rejected before writing outside the workspace', async t => {
  const workspace = await temporary(t)
  const outside = await temporary(t)
  try { await fs.symlink(outside, path.join(workspace, 'docs'), process.platform === 'win32' ? 'junction' : 'dir') } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') { t.skip('Host cannot create test symlinks'); return }
    throw error
  }
  const result = await new ForgeArtifactStore().writeSnapshot({ workspace, sessionId: 's1', state: stateFor() })
  assert.equal(result.ok, false)
  assert.match(result.error, /symlink/)
  assert.deepEqual(await fs.readdir(outside), [])
})

test('unchanged plan, stage and summary reports keep their files while every event is archived', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const state = stateFor()
  const first = await store.writeSnapshot({ workspace, sessionId: 's1', state })
  assert.equal(first.ok, true, first.error)
  const files = ['plan.md', 'summary.md', 'stages/impl-attempt-1.md'].map(file => path.join(first.directory, file))
  // Set an old, exact timestamp so this does not depend on clock resolution or sleeps.
  const old = new Date('2001-01-01T00:00:00Z')
  for (const file of files) await fs.utimes(file, old, old)
  for (let seq = 1; seq <= 3; seq++) {
    const result = await store.writeSnapshot({ workspace, sessionId: 's1', state, event: { type: 'plugin:dsh-forge-mode/nudge-round', seq, data: { planId: 'plan-one', round: seq } } })
    assert.equal(result.ok, true, result.error)
  }
  for (const file of files) assert.equal((await fs.stat(file)).mtimeMs, old.getTime(), path.basename(file))
  await store.flush()
  const events = JSON.parse(await fs.readFile(path.join(first.directory, 'events.json'), 'utf8'))
  assert.deepEqual(events.map(item => item.seq), [1, 2, 3])
  assert.match(await fs.readFile(path.join(first.directory, 'process.md'), 'utf8'), /## 3 · plugin:dsh-forge-mode\/nudge-round/)
  // A real summary decision must still update its human-readable report.
  state.decided = { decision: 'accepted', note: '已验收' }
  const accepted = await store.writeSnapshot({ workspace, sessionId: 's1', state })
  assert.equal(accepted.ok, true, accepted.error)
  assert.match(await fs.readFile(files[1], 'utf8'), /决策：accepted/)
})

test('report write elision repairs deleted or externally edited files and retains file safety checks', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const state = stateFor()
  const first = await store.writeSnapshot({ workspace, sessionId: 's1', state })
  assert.equal(first.ok, true, first.error)
  const planFile = path.join(first.directory, 'plan.md')
  const stageFile = path.join(first.directory, 'stages/impl-attempt-1.md')
  await fs.writeFile(planFile, 'externally changed')
  await fs.unlink(stageFile)
  const repaired = await store.writeSnapshot({ workspace, sessionId: 's1', state })
  assert.equal(repaired.ok, true, repaired.error)
  assert.equal(await fs.readFile(planFile, 'utf8'), buildPlanMarkdown(state, { sessionId: 's1' }))
  assert.equal(await fs.readFile(stageFile, 'utf8'), buildStageMarkdown(state.plan.stages[0], state.runs.impl))
  await fs.unlink(planFile)
  await fs.mkdir(planFile)
  const rejected = await store.writeSnapshot({ workspace, sessionId: 's1', state })
  assert.equal(rejected.ok, false)
  assert.match(rejected.error, /regular file/)
})

test('dead-process owner locks recover without stealing old locks held by live processes', async t => {
  const { spawnSync } = await import('node:child_process')
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const first = await store.writeSnapshot({ workspace, sessionId: 's1', state: stateFor() })
  const lock = path.join(first.directory, '.write-lock')
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true })
  assert.equal(dead.status, 0)
  assert.throws(() => process.kill(dead.pid, 0), error => error.code === 'ESRCH')
  await fs.mkdir(lock)
  await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: dead.pid, hostname: os.hostname(), startedAt: 1, token: 'dead-test-owner' }))
  const recovered = await store.writeSnapshot({ workspace, sessionId: 's1', state: stateFor() })
  assert.equal(recovered.ok, true, recovered.error)
  assert.equal((await fs.readdir(first.directory)).filter(name => name.startsWith('.recovered-lock-')).length, 1)
  await fs.mkdir(lock)
  await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, hostname: os.hostname(), startedAt: 1, token: 'live-test-owner' }))
  const active = await store.writeSnapshot({ workspace, sessionId: 's1', state: stateFor() })
  assert.equal(active.ok, false)
  assert.match(active.error, /active process/)
  assert.equal(JSON.parse(await fs.readFile(path.join(lock, 'owner.json'), 'utf8')).token, 'live-test-owner')
})

test('foreign-host and unverifiable legacy locks are preserved rather than aged out', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const first = await store.writeSnapshot({ workspace, sessionId: 's1', state: stateFor() })
  const lock = path.join(first.directory, '.write-lock')
  await fs.mkdir(lock)
  await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: 99999999, hostname: os.hostname() + '-foreign', startedAt: 1, token: 'foreign' }))
  const result = await store.writeSnapshot({ workspace, sessionId: 's1', state: stateFor() })
  assert.equal(result.ok, false)
  assert.match(result.error, /owner cannot be verified/)
  assert.equal((await fs.stat(lock)).isDirectory(), true)
})

test('append-only journal migrates legacy JSON once and materializes compatibility snapshots on flush', async t => {
  const workspace = await temporary(t)
  const dir = path.join(workspace, 'docs/forge-runs/plan-one')
  await fs.mkdir(dir, { recursive: true })
  const old = { seq: 1, type: 'legacy', data: { planId: 'plan-one', note: 'preserved' } }
  await fs.writeFile(path.join(dir, 'events.json'), JSON.stringify([old]))
  const store = new ForgeArtifactStore({ debounceMs: 60_000 })
  const input = { workspace, sessionId: 's1', state: stateFor() }
  assert.equal((await store.writeSnapshot({ ...input, event: { seq: 2, type: 'nudge', data: { planId: 'plan-one' } } })).ok, true)
  const before = await fs.readFile(path.join(dir, 'events.ndjson'), 'utf8')
  assert.equal((await store.writeSnapshot({ ...input, event: { seq: 3, type: 'nudge', data: { planId: 'plan-one' } } })).ok, true)
  const after = await fs.readFile(path.join(dir, 'events.ndjson'), 'utf8')
  assert.ok(after.startsWith(before), 'committed journal prefix is never rewritten')
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'events.json'), 'utf8')).length, 2, 'compatibility JSON intentionally trails durable journal')
  assert.ok((await store.flush()).every(result => result.ok))
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'events.json'), 'utf8')).map(event => event.seq), [1, 2, 3])
  assert.equal((await new ForgeArtifactStore().writeSnapshot({ ...input, event: old })).ok, true)
  assert.equal((await fs.readFile(path.join(dir, 'events.ndjson'), 'utf8')).trim().split('\n').length, 3, 'restart replay deduplicates old sequence')
})

test('a torn final journal append is repaired and failed events retry in original order', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore({ debounceMs: 60_000 })
  const input = { workspace, sessionId: 's1', state: stateFor() }
  const initial = await store.writeSnapshot(input)
  const originalAppend = fs.appendFile
  let injected = false
  fs.appendFile = async function (file, data, ...args) {
    if (!injected && String(file).endsWith('events.ndjson')) {
      injected = true
      await originalAppend.call(this, file, data.slice(0, Math.floor(data.length / 2)), ...args)
      throw new Error('injected partial journal write')
    }
    return originalAppend.call(this, file, data, ...args)
  }
  try {
    const failed = await store.writeSnapshot({ ...input, event: { seq: 1, type: 'nudge', data: { planId: 'plan-one', note: 'first' } } })
    assert.equal(failed.ok, false)
    assert.match(failed.error, /partial journal/)
  } finally { fs.appendFile = originalAppend }
  const second = await store.writeSnapshot({ ...input, event: { seq: 2, type: 'nudge', data: { planId: 'plan-one', note: 'second' } } })
  assert.equal(second.ok, true, second.error)
  await store.flush()
  const events = (await fs.readFile(path.join(initial.directory, 'events.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(events.map(event => event.seq), [1, 2])
  const process = await fs.readFile(path.join(initial.directory, 'process.md'), 'utf8')
  assert.equal((process.match(/## 1 · nudge/g) ?? []).length, 1)
  assert.equal((process.match(/## 2 · nudge/g) ?? []).length, 1)
})

test('materialization failure preserves durable events and flush retries the pending snapshot', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const input = { workspace, sessionId: 's1', state: stateFor() }
  const initial = await store.writeSnapshot(input)
  const originalWrite = fs.writeFile
  fs.writeFile = async function (file, ...args) {
    if (String(file).includes('state.json.') && String(file).endsWith('.tmp')) throw new Error('injected state snapshot failure')
    return originalWrite.call(this, file, ...args)
  }
  const changed = { ...input.state, failure: 'new state' }
  try {
    const failed = await store.writeSnapshot({ ...input, state: changed, event: { seq: 7, type: 'plugin:dsh-forge-mode/summary-decision', data: { planId: 'plan-one', decision: 'accepted' } } })
    assert.equal(failed.ok, false)
    assert.match(failed.error, /snapshot failure/)
    assert.match(await fs.readFile(path.join(initial.directory, 'events.ndjson'), 'utf8'), /"seq":7/)
  } finally { fs.writeFile = originalWrite }
  const results = await store.flush()
  assert.ok(results.every(result => result.ok))
  assert.equal(JSON.parse(await fs.readFile(path.join(initial.directory, 'state.json'), 'utf8')).state.failure, 'new state')
  assert.equal(JSON.parse(await fs.readFile(path.join(initial.directory, 'events.json'), 'utf8')).length, 1)
})

test('process append failure rebuilds from committed events without duplicating a retried event', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const input = { workspace, sessionId: 's1', state: stateFor() }
  const initial = await store.writeSnapshot(input)
  const originalAppend = fs.appendFile
  fs.appendFile = async function (file, ...args) {
    if (String(file).endsWith('process.md')) throw new Error('injected process append failure')
    return originalAppend.call(this, file, ...args)
  }
  try { assert.equal((await store.writeSnapshot({ ...input, event: { seq: 9, type: 'nudge', data: { planId: 'plan-one' } } })).ok, false) }
  finally { fs.appendFile = originalAppend }
  assert.ok((await store.flush()).every(result => result.ok))
  const process = await fs.readFile(path.join(initial.directory, 'process.md'), 'utf8')
  assert.equal((process.match(/## 9 · nudge/g) ?? []).length, 1)
  assert.equal((await fs.readFile(path.join(initial.directory, 'events.ndjson'), 'utf8')).trim().split('\n').length, 1)
})

test('all exported representations redact common secrets, preserve source data and avoid duplicate raw JSON', async t => {
  const { fencedJSON } = await import('../lib/redaction.js')
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const state = stateFor()
  const secrets = ['sk-' + 'a'.repeat(30), 'AKIA' + 'A'.repeat(16), 'ghp_' + 'b'.repeat(30), 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123', 'Bearer abcdef0123456789']
  state.plan.goal = secrets.join('\n')
  state.runs.impl.delivered = ['## Original report\n\n' + secrets.join('\n') + '\n\n``````json\ncontent\n``````']
  state.runs.impl.apiKey = 'arbitrary-structured-secret'
  const original = JSON.stringify(state)
  const first = await store.writeSnapshot({ workspace, sessionId: 's1', state, event: { seq: 1, type: 'plugin:dsh-forge-mode/stage-settled', data: { planId: 'plan-one', ...state.runs.impl } } })
  assert.equal(first.ok, true, first.error)
  for (const file of ['plan.md', 'state.json', 'events.json', 'events.ndjson', 'stages/impl-attempt-1.md']) {
    const content = await fs.readFile(path.join(first.directory, file), 'utf8')
    for (const secret of secrets) assert.equal(content.includes(secret), false, `${file} leaked test secret`)
    assert.equal(content.includes('arbitrary-structured-secret'), false)
  }
  assert.equal(JSON.stringify(state), original, 'authoritative session projection remains unchanged')
  const report = await fs.readFile(path.join(first.directory, 'stages/impl-attempt-1.md'), 'utf8')
  assert.ok(report.includes('## Original report'))
  assert.ok(!report.includes('## 完整阶段数据'))
  const fenced = fencedJSON({ text: '``````\nlong fence', apiKey: 'secret' })
  assert.ok(fenced.startsWith('```````json\n'))
  assert.ok(fenced.endsWith('\n```````'))
  assert.ok(!fenced.includes('"secret"'))
})

test('snapshot exports omit transcript history and host maps while flush coalesces burst snapshots', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore({ debounceMs: 60_000 })
  const state = { ...stateFor(), history: [{ huge: 'x'.repeat(100000) }], callTurns: { old: 1 }, nudged: { old: true } }
  const input = { workspace, sessionId: 's1', state }
  const initial = await store.writeSnapshot(input)
  const originalWrite = fs.writeFile
  let snapshotWrites = 0
  fs.writeFile = async function (file, ...args) {
    if (String(file).includes('state.json.')) snapshotWrites++
    return originalWrite.call(this, file, ...args)
  }
  try {
    const writes = Array.from({ length: 100 }, (_, i) => store.writeSnapshot({ ...input, event: { seq: i + 1, type: 'nudge', data: { planId: 'plan-one' } } }))
    assert.ok((await Promise.all(writes)).every(result => result.ok))
    assert.equal(snapshotWrites, 0, 'event hot path never rewrites an unchanged state snapshot')
    assert.ok((await store.flush()).every(result => result.ok))
    assert.equal(snapshotWrites, 0, 'explicit flush compares the unchanged materialized state')
  } finally { fs.writeFile = originalWrite }
  const exported = JSON.parse(await fs.readFile(path.join(initial.directory, 'state.json'), 'utf8')).state
  assert.equal('history' in exported, false)
  assert.equal('callTurns' in exported, false)
  assert.equal('nudged' in exported, false)
  assert.equal(JSON.parse(await fs.readFile(path.join(initial.directory, 'events.json'), 'utf8')).length, 100)
})

test('complete malformed journal records fail visibly and do not truncate committed data', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const input = { workspace, sessionId: 's1', state: stateFor() }
  const initial = await store.writeSnapshot(input)
  const file = path.join(initial.directory, 'events.ndjson')
  const corrupt = '{complete-invalid}\n'
  await fs.writeFile(file, corrupt)
  const failed = await store.writeSnapshot({ ...input, event: { seq: 4, type: 'nudge', data: {} } })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /Invalid complete/)
  assert.equal(await fs.readFile(file, 'utf8'), corrupt)
})

test('export redaction covers custom DSH auth cookies and URL query secrets', async () => {
  const { redactText, redactValue } = await import('../lib/redaction.js')
  const cookies = ['v1.testCookieBody.testSignature', 'v2.anotherCookieBody.anotherSignature']
  for (const cookie of cookies) assert.ok(!redactText('copied cookie ' + cookie).includes(cookie))
  const value = redactValue({ 'dsh-auth-012345abcdef': 'arbitraryCookieValue', url: 'https://example.invalid/path?token=querySecret&view=1&api_key=anotherSecret#fragment' })
  assert.equal(value['dsh-auth-012345abcdef'], '[REDACTED]')
  assert.ok(!value.url.includes('querySecret'))
  assert.ok(!value.url.includes('anotherSecret'))
  assert.ok(value.url.includes('&view=1&'))
  assert.ok(!redactText('dsh-auth-012345abcdef=customCookieValue;').includes('customCookieValue'))
})

test('export redaction covers nested credential key variants case-insensitively', async () => {
  const { redactValue, redactText } = await import('../lib/redaction.js')
  const exported = redactValue({
    nested: {
      Cookie: 'cookie-sample',
      'Set-Cookie': 'set-cookie-sample',
      session_cookie: 'session-cookie-sample',
      authToken: 'auth-token-sample',
      AUTHORIZATION: ['Bea', 'rer authorization-sample'].join(''),
      'API-Key': 'api-key-sample',
      refresh_token: 'refresh-token-sample',
      credentials: 'credentials-sample',
      inner: { 'Private-Key': 'private-key-sample', Jwt: 'jwt-sample' },
    },
    safe: 'keep-this',
  })
  for (const value of Object.values(exported.nested)) {
    if (typeof value === 'string') assert.equal(value, '[REDACTED]')
  }
  assert.deepEqual(exported.nested.inner, { 'Private-Key': '[REDACTED]', Jwt: '[REDACTED]' })
  assert.equal(exported.safe, 'keep-this')
  assert.ok(!redactText('Cookie: name=cookie-header-sample; Path=/').includes('cookie-header-sample'))
  assert.ok(!redactText('Set-Cookie: name=set-cookie-header-sample; HttpOnly').includes('set-cookie-header-sample'))
  assert.ok(!redactText('auth_token=auth-value-sample').includes('auth-value-sample'))
  assert.ok(!redactText('cookie=cookie-value-sample').includes('cookie-value-sample'))
})
test('custom relative export directories are isolated and unsafe directories are rejected', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const input = { workspace, sessionId: 's1', state: stateFor() }
  const result = await store.writeSnapshot({ ...input, artifacts: { dir: '.forge\\runs' } })
  assert.equal(result.ok, true, result.error)
  // Windows may provide an 8.3 alias for the temporary workspace.
  assert.equal(result.directory, path.join(await fs.realpath(workspace), '.forge/runs/plan-one'))
  for (const dir of ['../outside', '/absolute', 'C:\\outside', 'docs/../other', 'docs//other', 'CON/export', 'docs/name.']) {
    const invalid = await store.writeSnapshot({ ...input, artifacts: { dir } })
    assert.equal(invalid.ok, false, dir)
  }
  assert.deepEqual(await store.writeSnapshot({ ...input, artifacts: { enabled: false } }), { ok: true, disabled: true })
})

test('lock release failure preserves the useful original write error and verifiable lock owner', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const input = { workspace, sessionId: 's1', state: stateFor() }
  const initial = await store.writeSnapshot(input)
  const originalWrite = fs.writeFile, originalRmdir = fs.rmdir
  fs.writeFile = async function (file, ...args) {
    if (String(file).includes('state.json.') && String(file).endsWith('.tmp')) throw new Error('original materialization error')
    return originalWrite.call(this, file, ...args)
  }
  fs.rmdir = async function (file, ...args) {
    if (String(file).endsWith('.write-lock')) throw new Error('secondary release error')
    return originalRmdir.call(this, file, ...args)
  }
  try {
    const result = await store.writeSnapshot({ ...input, state: { ...input.state, failure: 'new failure' } })
    assert.equal(result.ok, false)
    assert.match(result.error, /original materialization/)
    assert.ok(!result.error.includes('secondary release'))
    const owner = JSON.parse(await fs.readFile(path.join(initial.directory, '.write-lock/owner.json'), 'utf8'))
    assert.equal(owner.pid, process.pid)
    assert.equal(typeof owner.token, 'string')
  } finally { fs.writeFile = originalWrite; fs.rmdir = originalRmdir }
})

test('trailing snapshot failures are delivered to the optional deferred-result observer', async t => {
  const workspace = await temporary(t)
  let notify
  const notified = new Promise(resolve => { notify = resolve })
  const store = new ForgeArtifactStore({ debounceMs: 1, onDeferredResult: (result, meta) => notify({ result, meta }) })
  const input = { workspace, sessionId: 's1', state: stateFor() }
  await store.writeSnapshot(input)
  const originalWrite = fs.writeFile
  fs.writeFile = async function (file, ...args) {
    if (String(file).includes('state.json.') && String(file).endsWith('.tmp')) throw new Error('deferred snapshot error')
    return originalWrite.call(this, file, ...args)
  }
  try {
    const result = await store.writeSnapshot({ ...input, state: { ...input.state, failure: 'changed state' }, event: { seq: 1, type: 'nudge', data: {} } })
    assert.equal(result.ok, true, 'journal committed before delayed materialization')
    const timeout = setTimeout(() => notify({ timeout: true }), 2000)
    const completion = await notified
    clearTimeout(timeout)
    assert.ok(!completion.timeout, 'deferred observer is invoked')
    assert.equal(completion.result.ok, false)
    assert.match(completion.result.error, /deferred snapshot error/)
    assert.equal(completion.meta.sessionId, 's1')
    assert.equal(completion.meta.planId, 'plan-one')
  } finally { fs.writeFile = originalWrite; await store.flush() }
})

test('export redaction handles credential variants inside arrays and preserves ordinary fields', async () => {
  const { redactValue } = await import('../lib/redaction.js')
  const exported = redactValue({
    requests: [
      { headers: { 'X-API-Key': 'api-key-sample', 'x-auth-token': 'auth-token-sample' }, keep: 'visible' },
      { config: { secretKey: 'secret-key-sample', access_key: 'access-key-sample', sessionId: 'session-id-sample', bearer: 'bearer-sample' } },
    ],
    ordinary: 'visible-too',
  })
  assert.equal(exported.requests[0].headers['X-API-Key'], '[REDACTED]')
  assert.equal(exported.requests[0].headers['x-auth-token'], '[REDACTED]')
  assert.equal(exported.requests[0].keep, 'visible')
  assert.equal(exported.requests[1].config.secretKey, '[REDACTED]')
  assert.equal(exported.requests[1].config.access_key, '[REDACTED]')
  assert.equal(exported.requests[1].config.sessionId, '[REDACTED]')
  assert.equal(exported.requests[1].config.bearer, '[REDACTED]')
  assert.equal(exported.ordinary, 'visible-too')
})

test('plain text Auth and Authentication headers redact all segments on the line', async () => {
  const { redactText } = await import('../lib/redaction.js')
  const input = 'Auth: Bearer multi-auth-sample; realm=private; scope=all' + String.fromCharCode(10)
    + 'Authentication: scheme alpha; token=multi-auth-token-sample; metadata=private' + String.fromCharCode(10)
    + 'Context: keep-this'
  const expected = 'Auth: [REDACTED]' + String.fromCharCode(10)
    + 'Authentication: [REDACTED]' + String.fromCharCode(10)
    + 'Context: keep-this'
  assert.equal(redactText(input), expected)
})
test('client and auth credential collection key variants are redacted', async () => {
  const { redactValue } = await import('../lib/redaction.js')
  const result = redactValue({ items: [{ clientCredentials: 'client-credentials-sample', auth_credentials: 'auth-credentials-sample' }], safe: 'keep-this' })
  assert.deepEqual(result.items[0], { clientCredentials: '[REDACTED]', auth_credentials: '[REDACTED]' })
  assert.equal(result.safe, 'keep-this')
})

test('exported state and events keep child and parent session links', async t => {
  const workspace = await temporary(t)
  const store = new ForgeArtifactStore()
  const state = stateFor()
  state.runs.impl.childSessionId = 'child-session-1'
  state.runs.impl.parentSessionId = 'parent-session-1'
  const written = await store.writeSnapshot({ workspace, sessionId: 's1', state, event: { seq: 1, type: 'plugin:dsh-forge-mode/stage-settled', data: { planId: 'plan-one', stageId: 'impl', childSessionId: 'child-session-1' } } })
  assert.equal(written.ok, true, written.error)
  const exported = JSON.parse(await fs.readFile(path.join(written.directory, 'state.json'), 'utf8')).state
  assert.equal(exported.runs.impl.childSessionId, 'child-session-1')
  assert.equal(exported.runs.impl.parentSessionId, 'parent-session-1')
  const events = await fs.readFile(path.join(written.directory, 'events.ndjson'), 'utf8')
  assert.ok(events.includes('"childSessionId":"child-session-1"'), events)
})

test('stage Markdown carries structured reason, failure and timing codes next to the raw diagnostic', () => {
  const run = {
    stageId: 'impl', status: 'failed', attempt: 2, durationMs: 1250,
    reasonCode: 'error', failureCode: 'sandbox_readonly', diagnostic: 'read-only mode',
    delivered: [], checks: [], leftovers: [],
  }
  const markdown = buildStageMarkdown({ id: 'impl', title: '实现', description: 'x' }, run)
  assert.match(markdown, /原因码：error/)
  assert.match(markdown, /失败分类：sandbox_readonly/)
  assert.match(markdown, /耗时：1250 ms/)
  assert.match(markdown, /read-only mode/)
})
