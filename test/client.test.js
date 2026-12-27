import test from 'node:test'
import assert from 'node:assert/strict'

const stubReact = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  useEffect() {},
  useMemo: factory => factory(),
  useRef: value => ({ current: value }),
  useState: value => [value, () => {}],
}

// The menu row imports DSH's client primitives. Stub them as element types so
// assertions can read role/aria/disabled from the element tree (the text
// renderer only collects text).
const stubPrimitives = {
  MarkdownText: props => ({ type: 'markdown-el', props, children: [props.text] }),
  Switch: props => ({
    type: 'switch-el',
    props: {
      role: 'switch',
      'aria-checked': props.checked ? 'true' : 'false',
      'aria-label': props.label,
      disabled: props.disabled === true,
      className: props.className,
      onChange: props.onChange,
      'data-primitive': 'switch',
    },
    children: [],
  }),
  Button: props => ({ type: props.className === 'dsh-fm-menu-info' ? 'button-el' : 'button', props: { ...props, 'data-primitive': 'button' }, children: [props.children] }),
  Tooltip: props => ({ type: 'tooltip-el', props: { 'data-primitive': 'tooltip', 'data-label': props.label }, children: [props.children] }),
  IconInfoOutlineRegular: props => ({ type: 'icon-el', props: { 'data-primitive': 'icon', ...props }, children: [] }),
}

const PRIMITIVES = '@deepseek-ai/dsh-client-ui-primitives'

function stubModule(specifier) {
  if (specifier === 'react') return stubReact
  if (specifier === PRIMITIVES) return stubPrimitives
  throw new Error(`unexpected module ${specifier}`)
}

// First element carrying a CSS class.
function findByClass(node, className) {
  if (node === null || node === undefined) return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByClass(child, className)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof node !== 'object') return undefined
  if (typeof node.type === 'function') return findByClass(node.type({ ...node.props, children: node.children }), className)
  const classes = String(node.props?.className ?? '').split(/\s+/)
  if (classes.includes(className)) return node
  for (const child of node.children ?? []) {
    const found = findByClass(child, className)
    if (found !== undefined) return found
  }
  return undefined
}

// Expand function components depth-first and return the first element of a type.
function findElement(node, type) {
  if (node === null || node === undefined) return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof node !== 'object') return undefined
  if (typeof node.type === 'function') return findElement(node.type({ ...node.props, children: node.children }), type)
  if (node.type === type) return node
  for (const child of node.children ?? []) {
    const found = findElement(child, type)
    if (found !== undefined) return found
  }
  return undefined
}

// Depth-first search for the first element attribute in a stub element tree.
function findProp(node, name) {
  if (Array.isArray(node)) {
    for (const child of node) { const found = findProp(child, name); if (found !== undefined) return found }
    return undefined
  }
  if (node === null || node === undefined || typeof node !== 'object') return undefined
  // Expand function components the way the renderer does.
  if (typeof node.type === 'function') return findProp(node.type({ ...node.props, children: node.children }), name)
  if (node.props !== null && typeof node.props === 'object' && name in node.props) return node.props[name]
  for (const child of node.children ?? []) {
    const found = findProp(child, name)
    if (found !== undefined) return found
  }
  return undefined
}

// Props of one model-menu row for the given projection. The component is the
// registered one, called directly so its element tree is inspectable.
function menuProps(forge, extra = {}) {
  return {
    t: key => key, sessionId: 's1', locked: false,
    dismiss() {}, reportFailure() {}, toggle: async () => null,
    useProjection: () => forge,
    useSession: selector => selector({ subagent: null }),
    useSessions: selector => selector({ byId: { s1: { origin: 'root' } } }),
    ...extra,
  }
}

function render(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (typeof node.type === 'function') {
    return render(node.type({ ...node.props, children: node.children }))
  }
  return (node.children ?? []).map(render).join('')
}

// lib/client.js is a module-loader script: importing it hands its definition
// to `window.__ModuleLoader__.load` exactly once. All client state lives inside
// `factory(require)`, so every test calls the same factory again instead of
// re-importing the file under a fresh `?case=` URL (which split coverage).
const loadedClient = []
let clientEntry
async function clientModule() {
  if (clientEntry === undefined) {
    globalThis.window = { __ModuleLoader__: { load(value) { loadedClient.push(value) } } }
    await import('../lib/client.js')
    clientEntry = loadedClient[0]
  }
  return clientEntry
}

test('the client module loads once and its factory can be invoked again', async () => {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) })
  const entry = await clientModule()
  await clientModule()
  assert.equal(loadedClient.length, 1, 'the module-loader script registers itself once')
  const slotsOf = mod => {
    const registered = []
    mod.apply({
      locale: { bind: () => key => key, register: () => () => {} },
      effect: () => () => {},
      inject: () => undefined,
      slots: { inject: (_n, cb) => cb(), register: options => { registered.push(options); return () => {} } },
    })
    return registered
  }
  const first = entry.factory(stubModule)
  const second = entry.factory(stubModule)
  assert.notEqual(first.apply, second.apply, 'each invocation builds its own closure')
  assert.deepEqual(slotsOf(first).map(item => item.name), slotsOf(second).map(item => item.name))
})

const stage = (id, dependencies = []) => ({
  id,
  title: `阶段 ${id}`,
  description: `完成 ${id}`,
  acceptance: [`${id} 通过`],
  dependencies,
  selected: true,
  route: null,
})

test('client module registers its six slots and renders every branch', async () => {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) })
  const entry = await clientModule()
  assert.equal(entry.id, '@buxiudn/dsh-forge')
  const mod = entry.factory(stubModule)
  assert.deepEqual(mod.inject, ['slots', 'locale', 'remote', 'remote.commands'])
  const registered = []
  const ctx = {
    locale: {
      bind: () => key => key,
      register: () => () => {},
    },
    effect: callback => {
      const disposer = callback()
      if (typeof disposer === 'function') disposer()
    },
    inject: () => undefined,
    slots: {
      inject: (_name, callback) => { callback() },
      register: (options, component) => { registered.push({ options, component }); return () => {} },
    },
  }
  assert.doesNotThrow(() => mod.apply(ctx))
  assert.deepEqual(registered.map(({ options }) => `${options.name}:${options.key ?? options.id ?? ''}`), [
    'tool.call.toolview:forge_propose_stages',
    'tool.call.toolview:forge_report_summary',
    'conversation.chat.turnTail:forge-mode',
    'conversation.chat.commandview:forge',
    'conversation.input.model.options:forge-mode',
    'settings.section:forge-mode',
  ])

  const byKey = new Map(registered.map(item => [`${item.options.name}:${item.options.key ?? item.options.id}`, item.component]))
  const t = key => key
  const base = { t, sessionId: 's1' }
  const plan = {
    planId: 'p1',
    callId: 'c1',
    goal: '目标',
    acceptance: ['全局验收'],
    stages: [stage('a'), stage('b', ['a'])],
    proposedAt: 1,
    confirmed: null,
    closed: false,
    revision: 1,
    lastDecision: null,
  }
  const runs = {
    a: { status: 'completed', attempt: 1, delivered: ['完成 a'], checks: [{ text: 'a 通过', status: 'passed' }], leftovers: [] },
    b: { status: 'failed', attempt: 1, delivered: [], checks: [], leftovers: ['需要网络'], diagnostic: 'boom' },
  }
  const confirmed = {
    planId: 'p1',
    acceptance: ['全局验收'],
    stages: [
      { ...stage('a'), selected: true, route: null },
      { ...stage('b', ['a']), selected: true, route: { provider: 'p', model: 'm' } },
    ],
  }

  // Tool rows (one-line pointers) for the proposing call and the summary call.
  for (const forge of [
    { active: true, plan, runs: {}, summary: null, decided: null },
    { active: true, plan: { ...plan, confirmed }, runs, summary: null, decided: null },
    { active: true, plan: { ...plan, callId: 'other' }, runs: {}, summary: null, decided: null },
    undefined,
  ]) {
    const html = render(stubReact.createElement(byKey.get('tool.call.toolview:forge_propose_stages'), {
      ...base, callId: 'c1', toolName: 'forge_propose_stages',
      phase: forge === undefined ? 'preparing' : 'start',
      block: forge === undefined ? undefined : { args: { text: () => '目标', value: () => [stage('a')] }, content: [] },
      useProjection: () => forge,
    }))
    assert.equal(typeof html, 'string')
  }

  // The turn-tail card: confirmation card, progress card, closed plan, other turn.
  for (const forge of [
    { active: true, plan: { ...plan, turn: 3 }, runs: {}, summary: null, decided: null },
    { active: true, plan: { ...plan, turn: 3, confirmed }, runs, summary: null, decided: null },
    { active: true, plan: { ...plan, turn: 3, closed: true }, runs: {}, summary: null, decided: null },
    { active: true, plan: { ...plan, turn: 2 }, runs: {}, summary: null, decided: null },
    undefined,
  ]) {
    const html = render(stubReact.createElement(byKey.get('conversation.chat.turnTail:forge-mode'), {
      ...base, openFile() {},
      turn: { turn: 3, end: {} },
      phase: 'start',
      block: { args: { text: () => '目标', value: () => [stage('a')] }, content: [] },
      useProjection: () => forge,
    }))
    assert.equal(typeof html, 'string')
  }

  // Summary card: active, decided and history.
  const summary = {
    planId: 'p1',
    callId: 'c2',
    delivered: [{ stageId: 'a', title: '阶段 a', summary: '完成 a' }],
    checks: { passed: 1, total: 2, items: [{ stageId: 'a', text: 'a 通过', status: 'passed', source: 'model' }, { stageId: 'b', text: 'b 通过', status: 'failed', source: 'host' }] },
    leftovers: ['需要网络'],
  }
  for (const forge of [
    { active: true, plan: { ...plan, turn: 3 }, runs, summary: { ...summary, turn: 3 }, decided: null },
    { active: false, plan: { ...plan, turn: 3 }, runs, summary: { ...summary, turn: 3 }, decided: { planId: 'p1', decision: 'accepted', at: 3 } },
    { active: true, plan: { ...plan, turn: 3 }, runs, summary: { ...summary, callId: 'other', turn: 3 }, decided: null },
    undefined,
  ]) {
    render(stubReact.createElement(byKey.get('conversation.chat.turnTail:forge-mode'), {
      ...base, openFile() {}, callId: 'c2',
      turn: { turn: 3, end: {} },
      phase: 'result',
      block: { content: [{ type: 'text', text: '小结' }] },
      useProjection: () => forge,
    }))
  }

  // Command row.
  render(stubReact.createElement(byKey.get('conversation.chat.commandview:forge'), {
    ...base,
    node: { args: '需求', outcome: { kind: 'success', text: '已开启' } },
  }))

  // Mode toggle: root, child and missing projection.
  for (const forge of [
    { active: true, plan, runs, summary: null, decided: null },
    { active: false, plan: null, runs: {}, summary: null, decided: null },
    undefined,
  ]) {
    render(stubReact.createElement(byKey.get('conversation.input.model.options:forge-mode'), {
      ...base,
      locked: false,
      dismiss() {},
      reportFailure() {},
      toggle: async () => null,
      useProjection: () => forge,
      useSession: selector => selector({ subagent: null }),
      useSessions: selector => selector({ byId: { s1: { origin: 'root' } } }),
    }))
  }

  // Settings page renders its loading state without throwing.
  render(stubReact.createElement(byKey.get('settings.section:forge-mode'), {}))
})

// ---------------------------------------------------------------------------
// P0-1 regression: the menu toggle must reach the Host even when the plugin
// cannot read `remote` directly (cordis throws on non-injected access).

function makeClient(fetchImpl, injected = {}, react = stubReact) {
  globalThis.fetch = fetchImpl
  return clientModule().then(entry => {
    const mod = entry.factory(specifier => specifier === 'react' ? react : stubModule(specifier))
    const registered = []
    const injectCalls = []
    const disposers = []
    // A cordis-like scope: effect disposers run only on unload.
    // cordis-like: an async factory resolves to its disposer, which is
    // awaited before unload completes.
    const pending = new Set()
    const effect = callback => {
      const entry = { disposer: undefined }
      const value = callback()
      const settle = resolved => {
        entry.disposer = typeof resolved === 'function' ? resolved : undefined
        if (entry.disposer !== undefined) disposers.push(entry)
      }
      if (typeof value?.then === 'function') {
        pending.add(value)
        value.then(resolved => { settle(resolved); pending.delete(value) })
      } else settle(value)
      return () => {
        const index = disposers.indexOf(entry)
        if (index >= 0) disposers.splice(index, 1)
        return entry.disposer?.()
      }
    }
    const ctx = {
      locale: { bind: () => key => key, register: () => () => {} },
      effect,
      inject(names, callback) {
        injectCalls.push(names)
        const scope = resolveServices(injected, names, effect)
        if (scope === null) return Promise.resolve()
        return callback({ ...scope, inject: ctx.inject })
      },
      slots: {
        inject: (_name, callback) => { callback() },
        register: (options, component) => { registered.push({ options, component }); return () => {} },
      },
    }
    return {
      mod, ctx, registered, injectCalls, disposers,
      unload: async () => {
        for (const value of [...pending]) await value
        for (const entry of disposers.splice(0)) await entry.disposer()
      },
    }
  })
}

// Resolve dotted cordis service names (`remote.commands`) from a flat tree;
// null when any requested name is missing (the plugin then stays parked).
function resolveServices(tree, names, effect) {
  const scope = { ...tree, effect }
  for (const name of names) {
    let value = tree
    for (const part of name.split('.')) value = value?.[part]
    if (value === undefined) return null
    let target = scope
    const parts = name.split('.')
    for (const part of parts.slice(0, -1)) target = target[part] ??= {}
    target[parts.at(-1)] = value
  }
  return scope
}

test('client injects the command service and keeps HTTP as the fallback', async () => {
  const calls = []
  const execute = async (sessionId, line) => {
    calls.push(['rpc', sessionId, line])
    return { ok: true, value: { result: { kind: 'success', text: 'ok' } } }
  }
  const { mod, ctx, registered, injectCalls, unload } = await makeClient(
    async () => ({ ok: true, json: async () => ({ ok: true, value: { result: { kind: 'success' } } }) }),
    { remote: { commands: { execute } } },
  )
  assert.ok(mod.inject.includes('remote.commands'), 'remote.commands must be a declared inject')
  mod.apply(ctx)
  assert.ok(injectCalls.some(names => names.includes('remote.commands')), 'apply must capture remote.commands')
  const toggle = registered
    .find(item => item.options.name === 'conversation.input.model.options')
    .options.inject('s1').toggle
  assert.equal(await toggle(true), null)
  assert.deepEqual(calls, [['rpc', 's1', '/forge']])
  await unload()
})

test('menu toggle falls back to POST /dsh-forge/command when remote is unavailable', async () => {
  const http = []
  const { mod, ctx, registered, unload } = await makeClient(async (url, options) => {
    http.push([url, options?.method, options?.body])
    return { ok: true, json: async () => ({ ok: true, value: { result: { kind: 'success' } } }) }
  })
  mod.apply(ctx)
  const toggle = registered
    .find(item => item.options.name === 'conversation.input.model.options')
    .options.inject('s1').toggle
  assert.equal(await toggle(false), null)
  const command = http.find(([url, method]) => url.endsWith('/dsh-forge/command') && method === 'POST')
  assert.ok(command, 'HTTP /command fallback must be used')
  assert.deepEqual(JSON.parse(command[2]), { sessionId: 's1', line: '/forge off' })
  await unload()
})

test('menu toggle reports a failing command instead of throwing', async () => {
  const { mod, ctx, registered, unload } = await makeClient(
    async () => ({ ok: true, json: async () => ({ ok: false, error: { message: '会话不在线' } }) }),
  )
  mod.apply(ctx)
  const toggle = registered
    .find(item => item.options.name === 'conversation.input.model.options')
    .options.inject('s1').toggle
  assert.equal(await toggle(true), '会话不在线')
  await unload()
})

test('client mounts remote.forgeMode and keeps strict Typert arity during the heartbeat', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const namespace = {
    hello: async (...args) => {
      calls.push(['hello', ...args])
      assert.equal(args.length, 2)
      return { ok: true, value: { ok: true, version: '0.1.0' } }
    },
    transport: async mode => { calls.push(['transport', mode]); return { ok: true, value: { ok: true, rpc: 'typert' } } },
    health: async () => ({ ok: true, value: { ok: true, rpc: 'typert' } }),
  }
  const remote = {
    $mount: async contribution => {
      calls.push(['mount', contribution.descriptors.map(descriptor => descriptor.id).length])
      return () => { calls.push(['unmount']) }
    },
    commands: { execute: async () => ({ ok: true, value: { result: { kind: 'success' } } }) },
    forgeMode: namespace,
  }
  const { mod, ctx, unload } = await makeClient(async () => ({ ok: true, json: async () => ({ ok: true }) }), { remote })
  ctx.locale.getLocale = () => ({ active: 'en' })
  mod.apply(ctx)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(calls.some(call => call[0] === 'mount'), '$mount is called with the descriptor list')
  assert.deepEqual(calls.find(call => call[0] === 'transport'), ['transport', 'typert'])
  t.mock.timers.tick(45000)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls.filter(call => call[0] === 'hello'), [
    ['hello', 'en', undefined],
    ['hello', 'en', undefined],
  ], 'both mounting and the global heartbeat send the absent session slot')
  await unload()
  assert.ok(calls.some(call => call[0] === 'unmount'), 'unload disposes the mounted contribution')
})

// ---------------------------------------------------------------------------
// P2-1 regression: after a restart the card mounts directly onto a confirmed
// plan with a failed stage; the retry picker still needs the model catalog.

function renderWithEffects(node, hooks) {
  const effects = []
  const react = {
    ...stubReact,
    useEffect: callback => { effects.push(callback) },
  }
  const run = (current) => {
    if (current === null || current === undefined || typeof current === 'boolean') return
    if (Array.isArray(current)) return current.forEach(run)
    if (typeof current.type === 'function') return run(current.type({ ...current.props, children: current.children }))
    return (current.children ?? []).forEach(run)
  }
  const scoped = { ...hooks, useEffect: react.useEffect }
  const previous = globalThis.__forgeReact
  globalThis.__forgeReact = scoped
  try { run(node) } finally { delete globalThis.__forgeReact }
  return effects
}

test('the model catalog is requested for a confirmed plan with a retryable stage', async () => {
  const urls = []
  globalThis.fetch = async url => {
    urls.push(String(url))
    if (String(url).includes('/models')) {
      return { ok: true, json: async () => ({ ok: true, value: { current: { provider: 'p', model: 'm' }, groups: [{ provider: 'p', name: 'P', models: [{ id: 'm', name: 'M', efforts: [] }] }] } }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  }
  const entry = await clientModule()
  const mod = entry.factory(specifier => {
    if (specifier === 'react') return {
      ...stubReact,
      useState: value => [typeof value === 'function' ? value() : value, () => {}],
      useEffect: callback => { queueMicrotask(callback) },
    }
    return stubModule(specifier)
  })
  const registered = []
  mod.apply({
    locale: { bind: () => key => key, register: () => () => {} },
    effect: () => () => {},
    inject: () => undefined,
    slots: { inject: (_n, cb) => cb(), register: (options, component) => { registered.push({ options, component }); return () => {} } },
  })
  const PlanCard = registered.find(item => item.options.name === 'conversation.chat.turnTail').component
  const stage = (id, dependencies = []) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies, selected: true, route: null })
  const confirmed = { planId: 'p1', acceptance: ['a'], stages: [stage('a'), stage('b', ['a'])] }
  const plan = { planId: 'p1', callId: 'c1', goal: 'g', acceptance: ['a'], stages: confirmed.stages, proposedAt: 1, confirmed, closed: false, revision: 2, lastDecision: null, turn: 7 }
  const forge = {
    active: true, plan, summary: null, decided: null,
    runs: { a: { status: 'failed', attempt: 1, delivered: [], checks: [], leftovers: [], diagnostic: 'boom' }, b: { status: 'blocked' } },
  }
  const html = []
  const render = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return
    if (typeof node === 'string' || typeof node === 'number') { html.push(String(node)); return }
    if (Array.isArray(node)) return node.forEach(render)
    if (typeof node.type === 'function') return render(node.type({ ...node.props, children: node.children }))
    return (node.children ?? []).forEach(render)
  }
  render(stubReact.createElement(PlanCard, {
    t: key => key, sessionId: 's1', callId: 'c1', openFile() {}, useProjection: () => forge,
    turn: { turn: 7, end: {} },
    phase: 'start', block: { args: { text: () => 'g', value: () => [] }, content: [] },
  }))
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(urls.some(url => url.includes('/dsh-forge/models?sessionId=s1')), 'models are fetched for a retryable confirmed plan')
  assert.ok(html.join(' ').includes('boom') || html.join(' ').length > 0)
})

// ---------------------------------------------------------------------------
// P1-4 / P2-2: the menu switch is disabled while a plan awaits confirmation,
// and the progress row shows why a stage failed.

test('menu switch is disabled while a plan waits for confirmation', () => {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) })
  return clientModule().then(entry => {
    const mod = entry.factory(stubModule)
    const registered = []
    mod.apply({
      locale: { bind: () => key => key, register: () => () => {} },
      effect: () => () => {},
      inject: () => undefined,
      slots: { inject: (_n, cb) => cb(), register: (options, component) => { registered.push({ options, component }); return () => {} } },
    })
    const ModeToggle = registered.find(item => item.options.name === 'conversation.input.model.options').component
    const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: null }
    const plan = { planId: 'p1', callId: 'c1', goal: 'g', acceptance: ['a'], stages: [stage], proposedAt: 1, confirmed: null, closed: false, revision: 1, lastDecision: null }
    const waiting = ModeToggle(menuProps({ active: true, plan, runs: {}, summary: null, decided: null }))
    assert.equal(findElement(waiting, 'switch-el').props.disabled, true, 'the awaiting-confirmation plan disables the switch')
    assert.equal(findElement(waiting, 'tooltip-el').props['data-label'], 'busy', 'busy is explained in the tooltip')
    const closed = ModeToggle(menuProps({ active: true, plan: { ...plan, closed: true }, runs: {}, summary: null, decided: null }))
    assert.equal(findElement(closed, 'switch-el').props.disabled, false, 'a closed plan unlocks the switch')
    assert.equal(findElement(closed, 'tooltip-el').props['data-label'], 'modeHint')
  })
})

test('progress rows localize structured failure reasons and leave raw diagnostics in details', () => {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) })
  return clientModule().then(entry => {
    const mod = entry.factory(stubModule)
    const registered = []
    mod.apply({
      locale: { bind: () => key => key, register: () => () => {} },
      effect: () => () => {},
      inject: () => undefined,
      slots: { inject: (_n, cb) => cb(), register: (options, component) => { registered.push({ options, component }); return () => {} } },
    })
    const PlanCard = registered.find(item => item.options.name === 'conversation.chat.turnTail').component
    const stage = (id) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies: [], selected: true, route: null })
    const confirmed = { planId: 'p1', acceptance: ['a'], stages: [stage('a'), stage('b'), stage('c')] }
    const plan = { planId: 'p1', callId: 'c1', goal: 'g', acceptance: ['a'], stages: confirmed.stages, proposedAt: 1, confirmed, closed: false, revision: 2, lastDecision: null, turn: 7 }
    const diagnostic = 'synthetic transport error'
    const forge = {
      active: true, plan, summary: null, decided: null,
      runs: {
        a: { status: 'failed', attempt: 1, delivered: [], checks: [], leftovers: [], stopReason: 'error', failureCode: 'permission', diagnostic },
        b: { status: 'interrupted', attempt: 1, delivered: [], checks: [], leftovers: [], stopReason: 'error', reasonCode: 'restarted', diagnostic: 'synthetic restart log' },
        c: { status: 'failed', attempt: 1, stopReason: 'error', failureCode: 'unknown', reasonCode: 'child_error_without_report' },
      },
    }
    const html = render(stubReact.createElement(PlanCard, {
      t: key => key, sessionId: 's1', callId: 'c1', openFile() {}, useProjection: () => forge,
      turn: { turn: 7, end: {} },
      phase: 'start', block: { args: { text: () => 'g', value: () => [] }, content: [] },
    }))
    assert.ok(html.includes('failure_permission'))
    assert.ok(html.includes('reason_restarted'))
    assert.ok(html.includes('reason_child_error_without_report'))
    assert.ok(!html.includes('failure_unknown'), 'the structured outcome takes precedence over generic failure')
    assert.ok(!html.includes(diagnostic), 'raw diagnostics are collapsed by default')
    assert.ok(!html.includes('synthetic restart log'))
    assert.ok(!html.includes('noDelivered'), 'a failed stage no longer reads as "no delivery summary"')
  })
})

// ---------------------------------------------------------------------------
// P1-2 (acceptance): the full card lives at the tail of the proposing turn,
// outside the collapsed "tools called" group; the tool row is a one-line
// pointer so the same card never appears twice.

function loadComponents() {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) })
  return clientModule().then(entry => {
    const mod = entry.factory(stubModule)
    const registered = []
    mod.apply({
      locale: { bind: () => key => key, register: () => () => {} },
      effect: () => () => {},
      inject: () => undefined,
      slots: { inject: (_n, cb) => cb(), register: (options, component) => { registered.push({ options, component }); return () => {} } },
    })
    const byName = name => registered.filter(item => item.options.name === name)
    return { registered, byName }
  })
}

test('the plan card is registered at the turn tail and rendered only for its own turn', async () => {
  const { byName } = await loadComponents()
  const tails = byName('conversation.chat.turnTail')
  assert.equal(tails.length, 1, 'conversation.chat.turnTail is registered')
  const ForgeTail = tails[0].component
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: null }
  const plan = { planId: 'p1', callId: 'c1', goal: 'g', acceptance: ['a'], stages: [stage], proposedAt: 1, confirmed: null, closed: false, revision: 1, lastDecision: null, turn: 7 }
  const forge = { active: true, plan, runs: {}, summary: null, decided: null }
  const props = {
    t: key => key, sessionId: 's1', openFile() {}, useProjection: () => forge,
  }
  const own = render(stubReact.createElement(ForgeTail, { ...props, turn: { turn: 7, end: {} }, seq: 10 }))
  assert.ok(own.includes('start'), 'the confirmation card is rendered at the tail of turn 7')
  const otherTurn = render(stubReact.createElement(ForgeTail, { ...props, turn: { turn: 6, end: {} }, seq: 9 }))
  assert.equal(otherTurn, '', 'other turns render nothing')
  // A plan cancelled while Forge stays on keeps a closing card (round 2).
  const cancelled = render(stubReact.createElement(ForgeTail, {
    ...props, turn: { turn: 7, end: {} }, seq: 10, useProjection: () => ({ ...forge, plan: { ...plan, closed: true } }),
  }))
  assert.ok(cancelled.includes('replan'), 'the cancelled plan keeps its closing card')
  // With the mode switched off there is nothing left to decide.
  const off = render(stubReact.createElement(ForgeTail, {
    ...props, turn: { turn: 7, end: {} }, seq: 10, useProjection: () => ({ ...forge, active: false, plan: { ...plan, closed: true } }),
  }))
  assert.ok(off.includes('historyReadonly'), 'off retains a read-only plan')
})

test('a long plan has a keyboard-scrollable editor with sibling confirmation actions', async () => {
  const { byName } = await loadComponents()
  const Tail = byName('conversation.chat.turnTail')[0].component
  const plan = { planId: 'p1', callId: 'c1', turn: 7, goal: 'Review the cart', acceptance: ['Check edge cases'],
    stages: [stage('read'), stage('verify', ['read']), stage('report', ['verify'])], confirmed: null, closed: false }
  const view = Tail({ t: key => key, sessionId: 's1', turn: { turn: 7, end: {} },
    useProjection: () => ({ active: true, plan, runs: {}, summary: null, decided: null }) })
  const [card] = cardNodes(view)
  const editor = findByClass(card, 'dsh-fm-plan-scroll')
  const actions = findByClass(card, 'dsh-fm-plan-actions')
  assert.ok(editor && actions)
  assert.ok(card.children.includes(editor) && card.children.includes(actions), 'actions must not scroll with the editor')
  assert.ok(card.children.indexOf(editor) < card.children.indexOf(actions), 'the action buttons follow the editor in Tab order')
  assert.equal(editor.props.role, 'region')
  assert.equal(editor.props['aria-label'], 'planDetails')
  assert.equal(editor.props.tabIndex, 0)
  assert.equal(findAll(editor, node => node.type === 'input' && node.props.type === 'checkbox').length, 3)
  assert.equal(findAll(editor, node => node.type === 'textarea' && node.props['aria-label'] === 'acceptance').length, 1)
  assert.deepEqual(buttonLabels(actions), ['start', 'replanOpen', 'cancel', 'closeForge'])
})

test('the tool row is a one-line pointer instead of a second full card', async () => {
  const { byName } = await loadComponents()
  const ForgeRow = byName('tool.call.toolview').find(item => item.options.key === 'forge_propose_stages').component
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: null }
  const plan = { planId: 'p1', callId: 'c1', goal: 'g', acceptance: ['a'], stages: [stage], proposedAt: 1, confirmed: null, closed: false, revision: 1, lastDecision: null, turn: 7 }
  const html = render(stubReact.createElement(ForgeRow, {
    t: key => key, sessionId: 's1', callId: 'c1', toolName: 'forge_propose_stages',
    phase: 'start', block: { args: { text: () => 'g', value: () => [] }, content: [] },
    useProjection: () => ({ active: true, plan, runs: {}, summary: null, decided: null }),
  }))
  assert.ok(html.includes('rowWaiting'), 'the row states the plan is waiting for the user')
  assert.ok(!html.includes('start'), 'the row offers no start button; the card at the tail does')
})

// ---------------------------------------------------------------------------
// Round 2, item 2: a plan the user cancelled keeps a closing card at the turn
// tail with "replan" and "turn Forge off"; only the ways of closing that make
// the card pointless (mode switched off, rework decided) hide it.

test('a cancelled plan keeps a closing card with replan and turn-off actions', async () => {
  const { byName } = await loadComponents()
  const ForgeTail = byName('conversation.chat.turnTail')[0].component
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: null }
  const plan = { planId: 'p1', callId: 'c1', goal: 'g', acceptance: ['a'], stages: [stage], proposedAt: 1, confirmed: null, closed: true, revision: 1, lastDecision: { kind: 'cancel', at: 2 }, turn: 7 }
  const renderTail = forge => render(elementTree(ForgeTail, forge))
  // The stub renderer only collects text; keep the element tree to inspect props.
  const elementTree = (Component, forge) => Component({
    t: key => key, sessionId: 's1', openFile() {}, useProjection: () => forge, turn: { turn: 7, end: {} },
  })
  const renderText = node => render({ type: 'fragment', props: {}, children: [node] })
  // User pressed "cancel": Forge stays on, no summary decision -> closing card.
  const cancelledTree = elementTree(ForgeTail, { active: true, plan, runs: {}, summary: null, decided: null })
  const cancelled = renderText(cancelledTree)
  assert.ok(cancelled.includes('replan'), 'the closing card offers "replan"')
  assert.equal(findProp(cancelledTree, 'placeholder'), undefined, 'replan feedback is initially collapsed')
  assert.ok(cancelled.includes('turnOff'), 'the closing card offers to turn Forge off')
  assert.ok(cancelled.includes('closed'), 'the card says the plan is closed')
  // `/forge off` closed it: the mode is off, so nothing is left to decide.
  assert.ok(renderTail({ active: false, plan, runs: {}, summary: null, decided: null }).includes('historyReadonly'))
  // Rework closed it: the replan request is already on its way to the Lead.
  const rework = { ...plan, confirmed: { planId: 'p1', acceptance: ['a'], stages: [stage] } }
  assert.ok(renderTail({ active: true, plan: rework, runs: {}, summary: null, decided: { planId: 'p1', decision: 'rework', at: 3 } }).includes('historyReadonly'))
})

// ---------------------------------------------------------------------------
// Round 2, item 4: the summary card stays after a decision and shows the
// handled state (its "handled" branch used to be unreachable).

test('the plan card loads initial efforts, submits edited choices and keeps validation visible', async t => {
  const cells = [], effects = [], posts = [], modelRequests = []
  let i = 0
  const react = { ...stubReact,
    useState(initial) {
      const at = i++
      if (!(at in cells)) cells[at] = typeof initial === 'function' ? initial() : initial
      return [cells[at], next => { cells[at] = typeof next === 'function' ? next(cells[at]) : next }]
    },
    useRef(initial) {
      const at = i++
      return cells[at] ??= { current: initial }
    },
    useEffect(effect, deps) {
      const at = i++
      const last = cells[at]
      if (last && deps.every((value, idx) => Object.is(value, last.deps[idx]))) return
      const cell = cells[at] = { deps }
      effects.push(() => { last?.clean?.(); cell.clean = effect() })
    },
  }
  const route = { provider: 'local', model: 'base', reasoningEffort: 'low' }
  const current = { provider: route.provider, model: 'current', reasoningEffort: 'low' }
  const efforts = { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' }
  let resolveSlow
  let rejectStart = false
  const slow = new Promise(resolve => { resolveSlow = resolve })
  const first = { ...stage('impl-key'), title: 'Build the cart', description: 'Implement the cart.', summary: 'Build it', exclusive: true }
  const second = { ...stage('verify-key', ['impl-key']), title: 'Verify the cart', description: 'Run the cart tests.', acceptance: ['passes'] }
  const plan = { planId: 'p1', callId: 'c1', turn: 7, confirmed: null, stages: [first, second], goal: 'g', closed: false,
    memory: { stages: { 'impl-key': { route, acceptance: ['remembered criterion'] } }, presets: { economy: route } } }
  const client = await makeClient(async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null
    const key = String(url).split('?')[0].split('/').at(-1)
    if (key === 'decide') posts.push(body)
    const model = new URL(url, 'http://localhost').searchParams.get('model')
    if (key === 'model-info') modelRequests.push(model)
    const value = key === 'preflight' ? { results: body.routes.map(() => ({ ok: true })) }
      : key === 'models' ? { current, providers: [{ id: route.provider, models: [route.model, current.model, 'slow', 'plain'].map(id => ({ id })) }] }
        : key === 'model-info' ? model === 'slow' ? await slow : model === 'plain' ? { efforts: [] } : efforts
          : rejectStart && body?.decision?.kind === 'start'
            ? { status: 'rejected', reason: 'Review the plan', fields: [{ field: 'stages[1].acceptance', message: 'Complete the criterion' }] }
            : { status: 'accepted' }
    return { ok: true, json: async () => ({ ok: true, value }) }
  }, {}, react)
  client.mod.apply(client.ctx)
  t.after(async () => { for (const cell of cells) cell?.clean?.(); await client.unload() })
  const Tail = client.registered.find(item => item.options.name === 'conversation.chat.turnTail').component
  const tree = () => {
    i = 0
    const value = Tail({ t: key => key, sessionId: 's1', turn: { turn: 7, end: {} },
      useProjection: () => ({ active: true, plan, runs: {}, summary: null, decided: null }) })
    // Expand once so stateful children are not rerendered during assertions.
    const expand = node => Array.isArray(node) ? node.map(expand)
      : node?.type instanceof Function ? expand(node.type({ ...node.props, children: node.children }))
        : node && typeof node === 'object' ? { ...node, children: (node.children ?? []).map(expand) } : node
    const resolved = expand(value)
    for (const effect of effects.splice(0)) effect()
    return resolved
  }
  const buttons = (node, label) => findAll(node, element => element.type === 'button' && render(element) === label)
  const labeled = (node, label) => findAll(node, element => element.props['aria-label'] === label)[0]
  const changed = value => ({ target: { value } })
  const tick = () => new Promise(resolve => setImmediate(resolve))
  tree()
  await tick()
  tree()
  await tick()
  let view = tree()
  assert.deepEqual(modelRequests.sort(), ['base', 'current'], 'remembered and inherited routes load their capabilities on mount')
  assert.equal(labeled(view, 'Build the cart effort').props.value, 'low')
  assert.equal(labeled(view, 'Verify the cart effort').props.value, 'low')
  labeled(view, 'Verify the cart modelLabel').props.onChange(changed('local\u0000slow'))
  view = tree()
  assert.equal(labeled(view, 'Verify the cart effort'), undefined)
  labeled(view, 'Verify the cart modelLabel').props.onChange(changed('local\u0000plain'))
  tree()
  await tick()
  resolveSlow(efforts)
  await tick()
  view = tree()
  assert.equal(labeled(view, 'Verify the cart effort'), undefined, 'late capability responses cannot replace the current unsupported model')
  labeled(view, 'Verify the cart modelLabel').props.onChange(changed(''))
  view = tree()
  labeled(view, 'Verify the cart effort').props.onChange(changed('high'))
  view = tree()
  assert.equal(labeled(view, 'Verify the cart modelLabel').props.value, 'local\u0000current')
  labeled(view, 'Verify the cart effort').props.onChange(changed(''))
  view = tree()
  assert.equal(labeled(view, 'Verify the cart modelLabel').props.value, '', 'clearing the inherited effort restores inheritance')
  labeled(view, 'Verify the cart effort').props.onChange(changed('high'))
  view = tree()
  labeled(view, 'presetLabel').props.onChange(changed('economy'))
  view = tree()
  assert.equal(labeled(view, 'Verify the cart modelLabel').props.value, 'local\u0000base')
  assert.equal(labeled(view, 'Verify the cart effort').props.value, 'low')
  assert.match(render(view), /rememberedChecks/)
  assert.doesNotMatch(render(view), /rememberedRoute/)
  labeled(view, 'presetLabel').props.onChange(changed('custom'))
  view = tree()
  assert.equal(labeled(view, 'Verify the cart modelLabel').props.value, 'local\u0000current')
  assert.equal(labeled(view, 'Verify the cart effort').props.value, 'high')
  assert.match(render(view), /rememberedRoute/)
  assert.equal(buttons(view, 'start')[0].props.disabled, true)
  assert.match(render(view), /remembered criterion/)
  assert.match(render(view), /stageExclusive/)
  assert.match(render(view), /dependency: Build the cart/)
  assert.doesNotMatch(render(view), /impl-key/)
  assert.equal(labeled(view, 'feedback'), undefined)
  buttons(view, 'replanOpen')[0].props.onClick()
  view = tree()
  assert.equal(buttons(view, 'replan')[0].props.disabled, true)
  const editor = findByClass(view, 'dsh-fm-plan-scroll')
  assert.equal(labeled(editor, 'feedback').props.autoFocus, true, 'opening the form reveals and focuses feedback inside the editor')
  buttons(view, 'replanSplit')[0].props.onClick()
  view = tree()
  assert.equal(labeled(view, 'feedback').props.value, 'replanSplit')
  buttons(view, 'editStage')[0].props.onClick()
  view = tree()
  labeled(view, 'stageTitle').props.onChange({ target: { value: 'Edited title' } })
  await new Promise(resolve => setTimeout(resolve, 350))
  view = tree()
  assert.equal(buttons(view, 'start')[0].props.disabled, false)
  const start = buttons(view, 'start')[0].props.onClick
  await Promise.all([start(), start()])
  assert.equal(posts.length, 1, 'double clicks in one render submit once')
  assert.deepEqual(posts[0].decision.stages[0], { id: 'impl-key', selected: true, route, title: 'Edited title', acceptance: ['remembered criterion'] })
  assert.deepEqual(posts[0].decision.stages[1].route, { ...current, reasoningEffort: 'high' })
  const onFeedbackKey = labeled(view, 'feedback').props.onKeyDown
  const shortcut = { key: 'Enter', ctrlKey: true, preventDefault() { assert.fail('IME composition must not submit') } }
  onFeedbackKey({ ...shortcut, nativeEvent: { isComposing: true } })
  assert.equal(posts.length, 1)
  let prevented = false
  onFeedbackKey({ ...shortcut, preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(posts[1].decision, { kind: 'replan', feedback: 'replanSplit' })
  rejectStart = true
  await buttons(tree(), 'start')[0].props.onClick()
  view = tree()
  const error = findByClass(view, 'dsh-fm-error')
  assert.match(render(error), /Review the plan.*Verify the cart.*Complete the criterion/)
  assert.equal(findByClass(findByClass(view, 'dsh-fm-plan-scroll'), 'dsh-fm-error'), undefined)
})

test('the summary card stays after accept, retest and rework with a handled state', async () => {
  const { byName } = await loadComponents()
  const ForgeTail = byName('conversation.chat.turnTail')[0].component
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: null }
  const plan = { planId: 'p1', callId: 'c1', goal: 'g', acceptance: ['a'], stages: [stage], proposedAt: 1, confirmed: null, closed: false, revision: 1, lastDecision: null, turn: 3 }
  const summary = {
    planId: 'p1', callId: 'c2', turn: 5,
    delivered: [{ stageId: 'a', title: 'a', summary: '完成' }],
    checks: { passed: 1, total: 1, items: [{ stageId: 'a', text: 'ok', status: 'passed', source: 'model' }] },
    leftovers: [],
  }
  const renderTail = (decided, active = true) => render(stubReact.createElement(ForgeTail, {
    t: key => key, sessionId: 's1', openFile() {}, turn: { turn: 5, end: {} },
    useProjection: () => ({ active, plan, runs: {}, summary, decided }),
  }))
  const pending = renderTail(null)
  assert.ok(pending.includes('accept'), 'before a decision the card offers the actions')
  const accepted = renderTail({ planId: 'p1', decision: 'accepted', at: 6 }, false)
  assert.ok(accepted.includes('accepted'), 'accepted: the card stays and says so')
  assert.ok(accepted.includes('decided'), 'accepted: the handled note is shown')
  assert.doesNotMatch(accepted, /(^|[^a-z])retest([^a-z]|$)/, 'accepted: the action row is gone')
  const retested = renderTail({ planId: 'p1', decision: 'retest', at: 6 })
  assert.ok(retested.includes('retested'), 'retest: the card stays and says so')
  const reworked = renderTail({ planId: 'p1', decision: 'rework', at: 6 })
  assert.ok(reworked.includes('reworked'), 'rework: the card stays and says so')
})

// ---------------------------------------------------------------------------
// Round 2, item 5: while the retest stage runs the switch stays locked, and
// once the mode is off it unlocks so the user can turn Forge back on.

test('the menu switch stays disabled while a retest is running', async () => {
  const { byName } = await loadComponents()
  const ModeToggle = byName('conversation.input.model.options')[0].component
  const stage = (id, dependencies = []) => ({ id, title: id, description: id, acceptance: ['ok'], dependencies, selected: true, route: null })
  const base = stage('a')
  const retest = { ...stage('retest-1'), dependencies: [] }
  const confirmed = { planId: 'p1', acceptance: ['a'], stages: [base, retest] }
  const plan = { planId: 'p1', callId: 'c1', goal: 'g', acceptance: ['a'], stages: [base, retest], proposedAt: 1, confirmed, closed: false, revision: 2, lastDecision: null }
  const summary = { planId: 'p1', callId: 'c2', turn: 5, delivered: [], checks: { passed: 1, total: 1, items: [] }, leftovers: [] }
  const renderToggle = forge => ModeToggle(menuProps(forge))
  const retesting = renderToggle({
    active: true, plan, summary, decided: { planId: 'p1', decision: 'retest', at: 6 },
    runs: { a: { status: 'completed', attempt: 1 }, 'retest-1': { status: 'running', attempt: 1 } },
  })
  assert.equal(findElement(retesting, 'switch-el').props.disabled, true, 'a running retest locks the switch')
  assert.equal(findElement(retesting, 'tooltip-el').props['data-label'], 'busy')
  const retestDone = renderToggle({
    active: true, plan, summary, decided: { planId: 'p1', decision: 'retest', at: 6 },
    runs: { a: { status: 'completed', attempt: 1 }, 'retest-1': { status: 'completed', attempt: 1 } },
  })
  assert.equal(findElement(retestDone, 'switch-el').props.disabled, false, 'a finished retest unlocks the switch')
  assert.equal(findElement(retestDone, 'tooltip-el').props['data-label'], 'modeHint')
  // Mode off: always switchable again, even if a stale record still says retest.
  const off = renderToggle({
    active: false, plan, summary, decided: { planId: 'p1', decision: 'retest', at: 6 },
    runs: { a: { status: 'completed', attempt: 1 }, 'retest-1': { status: 'running', attempt: 1 } },
  })
  assert.equal(findElement(off, 'switch-el').props.disabled, false, 'after /forge off the switch can be turned on again')
  assert.equal(findElement(off, 'tooltip-el').props['data-label'], 'modeHint')
})

test('the switch unlocks as soon as the mode is off, even with an unfinished plan', async () => {
  const { byName } = await loadComponents()
  const ModeToggle = byName('conversation.input.model.options')[0].component
  const stage = { id: 'a', title: 'a', description: 'a', acceptance: ['ok'], dependencies: [], selected: true, route: null }
  const confirmed = { planId: 'p1', acceptance: ['a'], stages: [stage] }
  const plan = { planId: 'p1', callId: 'c1', goal: 'g', acceptance: ['a'], stages: [stage], proposedAt: 1, confirmed, closed: false, revision: 2, lastDecision: null, turn: 3 }
  const renderToggle = forge => ModeToggle(menuProps(forge))
  const on = renderToggle({ active: true, plan, runs: { a: { status: 'running', attempt: 1 } }, summary: null, decided: null })
  assert.equal(findElement(on, 'switch-el').props.disabled, true, 'while the mode is on and a stage runs, the switch is locked')
  const off = renderToggle({ active: false, plan, runs: { a: { status: 'running', attempt: 1 } }, summary: null, decided: null })
  assert.equal(findElement(off, 'switch-el').props.disabled, false, 'with the mode off the switch can be turned on again')
})

// ---------------------------------------------------------------------------
// Round 3: the menu row must render DSH's Switch and carry its own CSS; the
// explanation belongs in a tooltip, never as a second line of body text.

test('the menu row renders the DSH switch with its CSS and a tooltip-only hint', async () => {
  const { byName } = await loadComponents()
  const ModeToggle = byName('conversation.input.model.options')[0].component
  const tree = ModeToggle(menuProps({ active: true, plan: null, runs: {}, summary: null, decided: null }))
  const row = findElement(tree, 'div')
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /styleNode.textContent = CSS \+ MENU_CSS \+ POINTER_CSS/, 'one shared stylesheet includes portal menu rules')
  const label = findByClass(tree, 'dsh-fm-menu-label')
  assert.ok(label, 'the label seat exists')
  assert.ok(render(label).includes('modeLabel'), 'the label reads "Forge 模式" (modeLabel)')
  const switchEl = findElement(tree, 'switch-el')
  assert.ok(switchEl, 'the DSH Switch is rendered')
  assert.equal(switchEl.props.role, 'switch')
  assert.equal(switchEl.props['aria-checked'], 'true')
  assert.equal(switchEl.props['aria-label'], 'modeLabel')
  assert.equal(switchEl.props.disabled, false)
  assert.equal(switchEl.props['data-primitive'], 'switch')
  assert.equal(findElement(tree, 'tooltip-el').props['data-label'], 'modeHint', 'the hint lives in the tooltip')
  assert.ok(findElement(tree, 'button-el'), 'the info button is rendered next to the label')
  const text = render(tree)
  assert.ok(!text.includes('modeHint'), 'the long hint is not rendered as body text')
  assert.ok(!text.includes('busy'), 'busy copy is not rendered as body text')
})

// ---------------------------------------------------------------------------
// Round 4: the command row's "close" button is one-shot.

async function loadCommandRow(fetchImpl) {
  globalThis.fetch = fetchImpl
  const entry = await clientModule()
  // A stateful React stub: a component can be rendered again after a click.
  const states = []
  let index = 0
  const statefulReact = {
    ...stubReact,
    useState: initial => {
      const slot = index++
      if (states.length <= slot) states[slot] = typeof initial === 'function' ? initial() : initial
      return [states[slot], next => { states[slot] = typeof next === 'function' ? next(states[slot]) : next }]
    },
  }
  const mod = entry.factory(specifier => {
    if (specifier === 'react') return statefulReact
    return stubModule(specifier)
  })
  const registered = []
  mod.apply({
    locale: { bind: () => key => key, register: () => () => {} },
    effect: () => () => {},
    inject: () => undefined,
    slots: { inject: (_n, cb) => cb(), register: (options, component) => { registered.push({ options, component }); return () => {} } },
  })
  const CommandRow = registered.find(item => item.options.name === 'conversation.chat.commandview'
    && item.options.key === 'forge').component
  const renderRow = props => {
    index = 0
    return CommandRow(props)
  }
  return { CommandRow, renderRow }
}

test('the command row close button disappears after one click and sends one command', async () => {
  const posts = []
  const { renderRow } = await loadCommandRow(async (url, options) => {
    if (String(url).endsWith('/dsh-forge/command')) posts.push(options?.body)
    return { ok: true, json: async () => ({ ok: true, value: { result: { kind: 'success' } } }) }
  })
  const props = {
    t: key => key, sessionId: 's1',
    node: { args: '给购物车加优惠券', outcome: { kind: 'success', text: '已开启' } },
    useProjection: () => ({ active: true, plan: null, runs: {}, summary: null, decided: null }),
  }
  const before = renderRow(props)
  const button = findElement(before, 'button')
  assert.ok(button, 'the close button is shown while the mode is on')
  await button.props.onClick()
  const after = renderRow(props)
  assert.equal(findElement(after, 'button'), undefined, 'the button is gone right after the click')
  assert.deepEqual(posts.map(body => JSON.parse(body)), [{ sessionId: 's1', line: '/forge off' }], 'exactly one /forge off was sent')
  // A second invocation of the captured handler must not send again.
  await button.props.onClick()
  assert.equal(posts.length, 1, 'no second /forge off')
})

test('the close button is hidden on a historical row once the mode is off', async () => {
  const { renderRow } = await loadCommandRow(async () => ({ ok: true, json: async () => ({ ok: true }) }))
  const node = { args: '给购物车加优惠券', outcome: { kind: 'success', text: '已开启' } }
  const off = renderRow({ t: key => key, sessionId: 's1', node, useProjection: () => ({ active: false, plan: null, runs: {}, summary: null, decided: null }) })
  assert.equal(findElement(off, 'button'), undefined, 'no close button when the projection says the mode is off')
  // Without the projection hook the row falls back to showing the button.
  const noHook = renderRow({ t: key => key, sessionId: 's1', node })
  assert.ok(findElement(noHook, 'button'), 'the button is shown when the projection is unavailable')
  // The /forge off row never shows it either.
  const offRow = renderRow({ t: key => key, sessionId: 's1', node: { args: 'off', outcome: { kind: 'success', text: '已关闭' } } })
  assert.equal(findElement(offRow, 'button'), undefined)
})

test('a failed close restores the button', async () => {
  const { renderRow } = await loadCommandRow(async () => ({ ok: true, json: async () => ({ ok: false, error: { message: '会话不在线' } }) }))
  const props = {
    t: key => key, sessionId: 's1',
    node: { args: '需求', outcome: { kind: 'success', text: '已开启' } },
    useProjection: () => ({ active: true, plan: null, runs: {}, summary: null, decided: null }),
  }
  const button = findElement(renderRow(props), 'button')
  await button.props.onClick()
  assert.ok(findElement(renderRow(props), 'button'), 'a failed close brings the button back')
})

function findAll(node, predicate) {
  if (node === null || node === undefined) return []
  if (Array.isArray(node)) return node.flatMap(child => findAll(child, predicate))
  if (typeof node !== 'object') return []
  if (typeof node.type === 'function') return findAll(node.type({ ...node.props, children: node.children }), predicate)
  return [...(predicate(node) ? [node] : []), ...(node.children ?? []).flatMap(child => findAll(child, predicate))]
}

async function progressHarness(runs, injected = {}, react = stubReact, respond = () => ({ status: 'accepted' })) {
  const posts = []
  const client = await makeClient(async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : undefined
    if (body) posts.push({ url, body })
    return { ok: true, json: async () => respond(url, body) }
  }, injected, react)
  client.mod.apply(client.ctx)
  const ForgeTail = client.registered.find(item => item.options.name === 'conversation.chat.turnTail').component
  const stages = Object.keys(runs).map(id => stage(id))
  const confirmed = { planId: 'p1', acceptance: [], stages }
  const plan = { planId: 'p1', callId: 'c1', turn: 7, confirmed, stages, goal: 'g', closed: false }
  const forge = { active: true, plan, runs, summary: null, decided: null }
  const ForgeRow = client.registered.find(item => item.options.name === 'tool.call.toolview').component
  const tree = (t = key => key) => ForgeTail({ t, sessionId: 's1', turn: { turn: 7, end: {} }, useProjection: () => forge })
  const row = () => ForgeRow({ t: key => key, callId: 'c1', toolName: 'forge_propose_stages', useProjection: () => forge })
  return { ...client, posts, forge, tree, row }
}

function progressButton(tree, label) {
  return findAll(tree, node => node.type === 'button').find(node => render(node) === label || node.props['aria-label'] === label)
}

// Render exactly one progress card through its normal slot; keep hook state
// across renders without mounting the real desktop Host or its timers.
function progressHooks() {
  const slots = []
  let cursor = 0
  const react = {
    ...stubReact,
    useState(initial) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
    },
    useRef(initial) {
      const i = cursor++
      return slots[i] ??= { current: initial }
    },
  }
  return { react, draw(client, t) { cursor = 0; return findByClass(client.tree(t), 'dsh-fm-card') } }
}

const progressRow = (tree, title) => findAll(tree, node => node.props?.className === 'dsh-fm-progress-row')
  .find(row => render(findByClass(row, 'dsh-fm-stage-title')) === title)

const stageActions = client => client.posts.filter(post => post.url.endsWith('/stage-action')).map(post => post.body)

const progressText = key => ({ pendingDeps: 'WAIT {stages}', blockedDeps: 'BLOCKED {stages}', progressCount: '{done}/{total}',
  durationSecond: '{n}s', durationMinute: '{n}m', progressDuration: 'elapsed {time}', criticalPath: 'path {stages} {time}',
  stopConfirm: 'stop {n} again', modelMismatchCount: '{n} mismatches' })[key] ?? key

test('the progress card and tool pointer use Host effective status and boolean allTerminal, falling back for old snapshots', async () => {
  const cases = [
    { status: 'waiting_model', actualRoute: { provider: 'fake', model: 'different' }, row: 'rowModelAttention' },
    { status: 'waiting_model', modelCheck: 'unavailable', row: 'rowRouteAttention' },
    { status: 'running', row: 'rowRunning' },
    { status: 'retry_wait', row: 'rowRunning' },
    { status: 'pending', queueReason: 'capacity', row: 'rowRunning' },
    { status: 'pending', row: 'rowRunning' },
    { status: 'pending', retest: true, row: 'rowRunning' },
    { status: 'pending', stopped: true, row: 'rowStopped' },
    { status: 'completed', reportMissing: true, row: 'rowStageAttention', rendered: 'attentionReport' },
    { status: 'completed', reportMissing: true, attentionAcknowledged: true, row: 'rowDone' },
    { status: 'completed', effectiveStatus: 'running', row: 'rowRunning', rendered: 'statusRunning' },
    { status: 'failed', proposedStatus: 'completed', row: 'rowDone', rendered: 'statusCompleted' },
    { status: 'completed', allTerminal: false, row: 'rowRunning' },
    { status: 'completed', topLevelTerminal: false, row: 'rowRunning' },
    { status: 'completed', retest: true, row: 'rowDone', rendered: 'waitingSummary' },
  ]
  for (const { row, rendered, effectiveStatus, proposedStatus, stopped, retest, allTerminal, topLevelTerminal, ...run } of cases) {
    const client = await progressHarness({ a: run })
    try {
      if (effectiveStatus) client.forge.plan.confirmed.stages = [{ ...stage('a'), effectiveStatus }]
      if (proposedStatus) client.forge.plan.stages = [{ ...stage('a'), effectiveStatus: proposedStatus }]
      if (typeof allTerminal === 'boolean') client.forge.plan.allTerminal = allTerminal
      if (typeof topLevelTerminal === 'boolean') client.forge.allTerminal = topLevelTerminal
      if (stopped) client.forge.plan.stopped = true
      if (retest) {
        client.forge.summary = { planId: 'p1' }
        client.forge.decided = { decision: 'retest' }
      }
      assert.equal(findProp(client.row(), 'data-forge-row'), row, JSON.stringify(run))
      const text = render(client.tree())
      if (rendered) assert.ok(text.includes(rendered), rendered)
      if (row !== 'rowDone') assert.ok(!text.includes('waitingSummary'), row)
      if (retest) assert.ok(!text.includes('summaryReady'))
    } finally { await client.unload() }
  }
})

test('dependency waits, blocked stages and Host queues show different next steps without exposing blocker addresses', async () => {
  const client = await progressHarness({ upstream: { status: 'running' }, broken: { status: 'failed' }, wait: { status: 'pending' },
    blocked: { status: 'pending' }, capacity: { status: 'pending', queueReason: 'capacity' },
    route: { status: 'pending', queueReason: 'route_unavailable', queueDiagnostic: '**temporary route lookup**' },
    conflict: { status: 'pending', queueReason: 'write_scope_conflict', blockedBy: [{ planId: 'synthetic-other-plan', stageId: 'synthetic-other-stage' }] },
  })
  try {
    const stages = client.forge.plan.confirmed.stages
    stages.find(item => item.id === 'wait').dependencies = ['upstream']
    stages.find(item => item.id === 'blocked').dependencies = ['broken']
    const tree = client.tree(progressText)
    assert.match(render(progressRow(tree, '阶段 wait')), /WAIT 阶段 upstream/)
    assert.match(render(progressRow(tree, '阶段 blocked')), /statusBlocked.*BLOCKED 阶段 broken/)
    assert.match(render(progressRow(tree, '阶段 upstream')), /statusRunning/)
    assert.match(render(progressRow(tree, '阶段 capacity')), /queueCapacity/)
    assert.match(render(progressRow(tree, '阶段 route')), /queueRoute/)
    assert.doesNotMatch(render(progressRow(tree, '阶段 route')), /modelMismatch|temporary route lookup/)
    assert.match(render(progressRow(tree, '阶段 conflict')), /queueConflict.*leaseDiagnostic/)
    assert.doesNotMatch(render(tree), /synthetic-other|releaseLease|noDelivered/)
  } finally { await client.unload() }
})

test('batch model confirmation acts only on genuine mismatches; exhausted verification can only be retried', async () => {
  const expectedRoute = { provider: 'fake', model: 'expected' }
  const actualRoute = { provider: 'fake', model: 'different' }
  const mismatch = { status: 'waiting_model', modelCheck: 'mismatch', expectedRoute, actualRoute }
  const client = await progressHarness({ a: mismatch, b: mismatch, unavailable: { ...mismatch, modelCheck: 'unavailable' } })
  try {
    const tree = client.tree(progressText)
    const unavailable = progressRow(tree, '阶段 unavailable')
    assert.match(render(tree), /2 mismatches/)
    assert.match(render(unavailable), /routeCheckPaused/)
    assert.doesNotMatch(render(unavailable), /modelMismatch|actualModel|different|acceptModel/)
    await progressButton(tree, 'acceptAllModels').props.onClick()
    await progressButton(tree, 'retryAllModels').props.onClick()
    await progressButton(unavailable, 'retryModel').props.onClick()
    assert.deepEqual(stageActions(client).map(({ stageId, action, route }) => [stageId, action, route]), [
      ['a', 'accept-model', actualRoute], ['b', 'accept-model', actualRoute], ['a', 'retry-model', expectedRoute],
      ['b', 'retry-model', expectedRoute], ['unavailable', 'retry-model', expectedRoute],
    ])
  } finally { await client.unload() }
})

test('child navigation never links a retained prior attempt while a new retry waits or is pending', async () => {
  const opened = []
  const client = await progressHarness({ a: { status: 'failed', attempt: 1, childSessionId: 'mock-old-child' } }, {
    uiWorkspace: { openSession: address => opened.push(address.childSessionId) },
  })
  try {
    const child = () => findByClass(client.tree(), 'dsh-fm-child')
    assert.equal(render(child()), 'openChild ↗')
    assert.match(render(findByClass(client.tree(), 'dsh-fm-pill')), /statusFailed/)
    assert.doesNotMatch(render(client.tree()), /mock-old-child/)
    await child().props.onClick()
    client.forge.runs.a.status = 'retry_wait'
    assert.equal(child(), undefined)
    client.forge.runs.a.status = 'pending'
    assert.equal(child(), undefined)
    client.forge.runs.a = { status: 'running', attempt: 2, childSessionId: 'mock-latest-child' }
    const latest = findAll(client.tree(), node => node.props?.className?.includes('dsh-fm-child'))
    assert.equal(latest.length, 1)
    await latest[0].props.onClick()
    assert.deepEqual(opened, ['mock-old-child', 'mock-latest-child'])
  } finally { await client.unload() }
})

test('pending retry and needs_attention use last/session modes, feedback and distinct Host actions', async () => {
  const state = progressHooks()
  const prior = { provider: 'fake', model: 'prior' }
  const client = await progressHarness({ pending: { status: 'pending' },
    checks: { status: 'completed', attention: 'failed_checks', expectedRoute: prior },
    report: { status: 'completed', reportMissing: true },
  }, {}, state.react)
  const row = id => progressRow(state.draw(client), '阶段 ' + id)
  try {
    const select = () => findElement(row('checks'), 'select')
    assert.equal(select().props.value, 'last')
    assert.match(render(select()), /retryLast · prior/)
    assert.match(render(row('checks')), /attentionChecks/)
    assert.match(render(row('report')), /attentionReport/)
    assert.ok(!render(state.draw(client)).includes('waitingSummary'))
    const retryForm = findAll(row('checks'), node => node.type === 'details' && render(node.children[0]) === 'rerunStage')[0]
    assert.ok(retryForm && !retryForm.props.open, 'the first-screen retry disclosure starts closed')
    assert.ok(findElement(retryForm, 'select'))
    assert.ok(findElement(retryForm, 'textarea'))
    assert.ok(progressButton(retryForm, 'rerunStage'))
    assert.match(render(retryForm), /retryScope/)
    await progressButton(row('pending'), 'retry').props.onClick()
    select().props.onChange({ target: { value: 'session' } })
    assert.equal(select().props.value, 'session')
    findElement(row('checks'), 'textarea').props.onChange({ target: { value: '  Fix failing check  ' } })
    await progressButton(row('checks'), 'rerunStage').props.onClick()
    assert.equal(findElement(row('checks'), 'textarea').props.value, '')
    await progressButton(row('report'), 'continueStage').props.onClick()
    assert.ok(progressButton(row('report'), 'continueStage'), 'the UI waits for Host acknowledgement')
    await progressButton(row('checks'), 'skip').props.onClick()
    client.forge.runs.report.attentionAcknowledged = true
    assert.ok(!progressButton(row('report'), 'continueStage'))
    assert.deepEqual(stageActions(client), [
      { sessionId: 's1', planId: 'p1', stageId: 'pending', action: 'retry', route: 'last' },
      { sessionId: 's1', planId: 'p1', stageId: 'checks', action: 'retry', route: 'session', feedback: 'Fix failing check' },
      { sessionId: 's1', planId: 'p1', stageId: 'report', action: 'continue', route: null },
      { sessionId: 's1', planId: 'p1', stageId: 'checks', action: 'skip', route: null },
    ])
  } finally { await client.unload() }
})

test('a pending stage action locks only its own row and preserves feedback after Host refusal', async () => {
  const state = progressHooks()
  let resolveFirst
  const waiting = new Promise(resolve => { resolveFirst = resolve })
  const client = await progressHarness({ a: { status: 'failed' }, b: { status: 'failed' } }, {}, state.react,
    (_url, body) => body?.stageId === 'a' ? waiting : { status: 'accepted' })
  const row = id => progressRow(state.draw(client), '阶段 ' + id)
  try {
    findElement(row('a'), 'textarea').props.onChange({ target: { value: 'Keep on refusal' } })
    const button = progressButton(row('a'), 'retry')
    const first = button.props.onClick()
    await button.props.onClick()
    assert.equal(progressButton(row('a'), 'retry').props.disabled, true)
    assert.equal(progressButton(row('b'), 'retry').props.disabled, false)
    await progressButton(row('b'), 'retry').props.onClick()
    resolveFirst({ status: 'refused', reason: 'Synthetic refusal' })
    await first
    assert.deepEqual(stageActions(client).map(action => action.stageId), ['a', 'b'])
    assert.match(render(row('a')), /Synthetic refusal/)
    assert.doesNotMatch(render(row('b')), /Synthetic refusal/)
    assert.equal(findElement(row('a'), 'textarea').props.value, 'Keep on refusal')
  } finally { await client.unload() }
})

test('stop and close each require their own second click within the confirmation window', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const state = progressHooks()
  const client = await progressHarness({ a: { status: 'running' }, b: { status: 'pending' } }, {}, state.react)
  const button = key => progressButton(state.draw(client, progressText), key)
  try {
    assert.ok(findAll(state.draw(client), node => node.type === 'summary').some(node => render(node) === 'moreActions'))
    await button('stop').props.onClick()
    assert.ok(button('stop 2 again'))
    await button('closeForge').props.onClick()
    assert.equal(stageActions(client).length, 0)
    assert.equal(client.posts.some(post => post.url.endsWith('/decide')), false)
    t.mock.timers.tick(3100)
    await button('closeConfirm').props.onClick()
    assert.equal(client.posts.some(post => post.url.endsWith('/decide')), false, 'expired confirmation only rearms')
    await button('closeConfirm').props.onClick()
    assert.deepEqual(client.posts.find(post => post.url.endsWith('/decide')).body.decision, { kind: 'off' })
    await button('stop').props.onClick()
    assert.equal(stageActions(client).length, 0)
    await button('stop 2 again').props.onClick()
    assert.deepEqual(stageActions(client), [{ sessionId: 's1', planId: 'p1', stageId: '*', action: 'stop', route: null }])
  } finally { await client.unload() }
})

test('stop supplies the optional feedback position to a strict Typert Host', async () => {
  const state = progressHooks()
  const calls = []
  const forgeMode = {
    hello: async () => ({ ok: true, value: { ok: true } }),
    transport: async () => ({ ok: true, value: {} }),
    stageAction: async (...args) => {
      calls.push(args)
      assert.equal(args.length, 6)
      return { ok: true, value: { status: 'accepted' } }
    },
  }
  const client = await progressHarness({ a: { status: 'running' } },
    { remote: { $mount: async () => () => {}, forgeMode } }, state.react)
  try {
    await new Promise(resolve => setImmediate(resolve))
    await progressButton(state.draw(client, progressText), 'stop').props.onClick()
    await progressButton(state.draw(client, progressText), 'stop 1 again').props.onClick()
    assert.deepEqual(calls, [['s1', 'p1', '*', 'stop', null, undefined]])
    assert.equal(stageActions(client).length, 0)
  } finally { await client.unload() }
})

test('uses Host timings and stage titles, collapses after a summary, and does not hide unresolved attention', async () => {
  const state = progressHooks()
  const client = await progressHarness({ a: { status: 'completed', durationMs: 1550, startedAt: 100, endedAt: 5000 }, b: { status: 'completed' } }, {}, state.react)
  const tree = () => state.draw(client, progressText)
  try {
    Object.assign(client.forge.plan, { startedAt: 2000, endedAt: 80000, elapsedMs: 66000, allTerminal: true,
      criticalPath: { durationMs: 1500, stageIds: ['a', 'b'] } })
    assert.match(render(tree()), /2\/2 · elapsed 1m 6s/)
    assert.match(render(tree()), /path 阶段 a → 阶段 b 1s/)
    assert.doesNotMatch(render(progressRow(tree(), '阶段 a')), /1s/)
    progressButton(progressRow(tree(), '阶段 a'), 'expand').props.onClick()
    assert.match(render(progressRow(tree(), '阶段 a')), /1s/)
    assert.doesNotMatch(render(progressRow(tree(), '阶段 a')), /4s/)
    client.forge.summary = { planId: 'p1' }
    assert.equal(progressRow(tree(), '阶段 a'), undefined)
    progressButton(tree(), 'expand').props.onClick()
    assert.ok(progressRow(tree(), '阶段 a'))
    progressButton(tree(), 'collapse').props.onClick()
    assert.equal(progressRow(tree(), '阶段 a'), undefined)
    client.forge.runs.a = { status: 'completed', reportMissing: true }
    assert.ok(progressButton(progressRow(tree(), '阶段 a'), 'continueStage'))
  } finally { await client.unload() }
})

test('the separate child button opens the durable address, with optional navigation support', async () => {
  const opened = []
  const client = await progressHarness({ a: { status: 'completed', childSessionId: 'child-1' } }, {
    uiWorkspace: { openSession: address => opened.push(address) },
  })
  try {
    const chip = findByClass(client.tree(), 'dsh-fm-child')
    assert.equal(chip.props.disabled, false)
    chip.props.onClick()
    assert.deepEqual(opened, [{ parentSessionId: 's1', childSessionId: 'child-1', mode: 'unknown' }])
  } finally { await client.unload() }
  const noNavigation = await progressHarness({ a: { status: 'completed', childSessionId: 'child-2' } })
  try { assert.equal(findByClass(noNavigation.tree(), 'dsh-fm-child').props.disabled, true) }
  finally { await noNavigation.unload() }
})

test('model mismatch actions carry the displayed routes and cannot accept an unknown route', async () => {
  const expectedRoute = { provider: 'p', model: 'expected' }
  const actualRoute = { provider: 'p', model: 'actual', reasoningEffort: 'high' }
  const client = await progressHarness({ a: { status: 'waiting_model', attempt: 1, expectedRoute, actualRoute } })
  try {
    const buttons = findAll(client.tree(), node => node.type === 'button')
    await buttons.find(button => render(button).includes('acceptModel')).props.onClick()
    await buttons.find(button => render(button).includes('retryModel')).props.onClick()
    assert.deepEqual(client.posts.filter(post => post.body.action).map(post => post.body), [
      { sessionId: 's1', planId: 'p1', stageId: 'a', action: 'accept-model', route: actualRoute },
      { sessionId: 's1', planId: 'p1', stageId: 'a', action: 'retry-model', route: expectedRoute },
    ])
    client.forge.runs.a.modelCheck = 'mismatch'
    client.forge.runs.a.actualRoute = null
    const accept = findAll(client.tree(), node => node.type === 'button').find(button => render(button).includes('acceptModel'))
    assert.equal(accept.props.disabled, true)
    assert.ok(render(client.tree()).includes('modelMismatch'))
    assert.ok(!render(client.tree()).includes('waitingSummary'))
  } finally { await client.unload() }
})

test('retry waiting displays the scheduled attempt, count and diagnostic instead of a completed state', async () => {
  const state = progressHooks()
  const client = await progressHarness({ a: { status: 'retry_wait', retryAt: Date.now() + 10000, autoRetries: 2, attempt: 3, diagnostic: '**network failure**' } }, {}, state.react)
  const tree = () => state.draw(client)
  try {
    const text = render(tree())
    assert.ok(text.includes('statusRetry_wait'))
    assert.ok(text.includes('retryWaiting'))
    assert.ok(!text.includes('waitingSummary'))
    assert.equal(findElement(tree(), 'markdown-el'), undefined)
    progressButton(tree(), 'expand').props.onClick()
    const markdown = findElement(tree(), 'markdown-el')
    assert.equal(markdown.props.text, '**network failure**')
    assert.equal(markdown.props.streaming, false)
  } finally { await client.unload() }
})

test('a completed stage retains retry reasons in the collapsed stage details', async () => {
  const state = progressHooks()
  const client = await progressHarness({ a: { status: 'completed', attempt: 3, retryHistory: [
    { fromAttempt: 1, toAttempt: 2, trigger: 'automatic', reason: 'network' },
    { fromAttempt: 2, toAttempt: 3, trigger: 'manual', reason: 'user_requested' },
  ] } }, {}, state.react)
  const t = key => ({ retryHistory: 'Recent retries ({n})', retryHistoryEntry: '{from} to {to} {reason}' })[key] ?? key
  const tree = () => state.draw(client, t)
  try {
    assert.doesNotMatch(render(tree()), /Recent retries|retryReason/)
    progressButton(tree(), 'expand').props.onClick()
    assert.match(render(tree()), /Recent retries \(2\)/)
    assert.deepEqual(findAll(tree(), node => node.type === 'markdown-el').map(node => node.props.text), [
      '1 to 2 retryReason_network', '2 to 3 retryReason_user_requested',
    ])
  } finally { await client.unload() }
})

test('expanded progress uses the host Markdown renderer with unchanged source', async () => {
  const react = { ...stubReact, useState: initial => [typeof initial === 'object' && initial !== null && !Array.isArray(initial) && Object.keys(initial).length === 0 ? { a: true } : initial, () => {}] }
  const markdown = '## Delivered\n\n- **cart**\n\n```js\nconst total = 1\n```'
  const client = await progressHarness({ a: { status: 'completed', delivered: [markdown], checks: [], leftovers: [] } }, {}, react)
  try {
    const rendered = findAll(client.tree(), node => node.type === 'markdown-el')
    assert.ok(rendered.some(node => node.props.text === markdown))
    assert.ok(rendered.every(node => node.props.variant === 'compact'))
    assert.ok(rendered.every(node => node.props.labels.code.toolbarLabels.wrapLabel === 'wrapCode'))
  } finally { await client.unload() }
})

test('summary uses four expandable factual statistics and distinguishes accepting from turning Forge off', async () => {
  const { byName } = await loadComponents()
  const ForgeTail = byName('conversation.chat.turnTail')[0].component
  const stages = [stage('a'), stage('b')]
  const plan = { planId: 'p1', callId: 'c1', turn: 3, confirmed: { stages }, closed: false }
  const summary = { planId: 'p1', callId: 'c2', turn: 5,
    delivered: [{ stageId: 'a', title: 'Cart', summary: '**created**' }],
    checks: { passed: 1, total: 2, items: [{ text: '`total`', status: 'passed' }] }, leftovers: ['**edge case**'] }
  const forge = { active: true, plan, runs: { a: { status: 'completed' }, b: { status: 'failed' } }, summary, decided: null,
    artifacts: { directory: '/work/.forge/task-1', error: null } }
  const tree = () => ForgeTail({ t: key => key, sessionId: 's1', turn: { turn: 5, end: {} }, useProjection: () => forge })
  let cards = findAll(tree(), node => node.type === 'details' && node.props['data-stat'])
  assert.equal(cards.length, 4)
  assert.deepEqual(cards.map(node => node.props['data-stat']), ['deliveredCount', 'checksCount', 'completedCount', 'leftoversCount'])
  assert.deepEqual(cards.map(node => node.props.open), [false, false, false, false])
  assert.ok(render(cards[2]).includes('1/2'))
  for (const hint of ['acceptHint', 'retestHint', 'reworkHint']) {
    assert.ok(findAll(tree(), node => node.type === 'button' && node.props.title === hint).length)
  }
  assert.doesNotMatch(render(tree()), /retestAfterError/)
  forge.runs.b.reasonCode = 'child_error_without_report'
  assert.match(render(tree()), /retestAfterError/)
  assert.ok(render(tree()).includes('/work/.forge/task-1'))
  assert.deepEqual(findAll(tree(), node => node.type === 'markdown-el').map(render), [])
  summary.stats = { delivered: 4, completed: 3, totalStages: 5, leftovers: 2 }
  cards = findAll(tree(), node => node.type === 'details' && node.props['data-stat'])
  assert.ok(render(cards[2]).includes('3/5'), 'persisted summary statistics take precedence over current runs')
  forge.decided = { planId: 'p1', decision: 'accepted' }
  assert.ok(render(tree()).includes('acceptedActive'))
  assert.doesNotMatch(render(tree()), /retestAfterError/)
  forge.active = false
  assert.ok(!render(tree()).includes('acceptedActive'), 'manually disabled Forge is not described as active')
})

test('a Host-authored summary with no turn is actionable at the plan turn without waiting for Lead', async () => {
  const posts = []
  const client = await makeClient(async (url, options) => {
    if (String(url).endsWith('/summary-decision')) posts.push(JSON.parse(options.body))
    return { ok: true, json: async () => ({ ok: true, value: { status: 'accepted' } }) }
  })
  client.mod.apply(client.ctx)
  const Tail = client.registered.find(item => item.options.name === 'conversation.chat.turnTail').component
  const stages = [stage('a')]
  const plan = { planId: 'p1', callId: 'c1', turn: 3, confirmed: { stages }, closed: false, stages }
  const summary = { planId: 'p1', callId: 'host:p1:2:0', source: 'host', checks: { passed: 0, total: 1,
    items: [{ stageId: 'a', status: 'failed', text: 'cart check fails' }] }, leftovers: [] }
  const forge = { active: true, plan, runs: { a: { status: 'needs_attention' } }, summary, decided: null }
  const tree = Tail({ t: key => key, sessionId: 's1', turn: { turn: 3, end: {} }, useProjection: () => forge })
  assert.match(render(tree), /summaryHost/)
  const fix = findAll(tree, node => node.type === 'button' && render(node) === 'fixFromChecks')
  assert.equal(fix.length, 1)
  assert.match(fix[0].props.className, /primary/)
  await fix[0].props.onClick()
  assert.deepEqual(posts, [{ sessionId: 's1', planId: 'p1', decision: { kind: 'fix' } }])
  await client.unload()
})

test('summary details mount Markdown only while open and preserve exact source', async () => {
  let slots = [], cursor = 0
  const react = { ...stubReact, useState(initial) {
    const index = cursor++
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
    return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value }]
  } }
  const client = await makeClient(async () => ({ ok: true, json: async () => ({ ok: true }) }), {}, react)
  client.mod.apply(client.ctx)
  try {
    const Tail = client.registered.find(item => item.options.name === 'conversation.chat.turnTail').component
    const markdown = '## Full report\n\n```js\nconst total = 2\n```\n\n' + 'details '.repeat(2000)
    const plan = { planId: 'lazy', callId: 'plan', turn: 1, confirmed: { stages: [stage('a')] }, closed: false }
    const commentary = 'Built and checked the cart.\n\nA second paragraph with context.'
    const forge = { active: true, plan, runs: { a: { status: 'completed' } }, decided: null,
      summary: { planId: 'lazy', callId: 'summary', turn: 2, commentary, resolvedNotes: ['Transient error resolved before verification.'],
        delivered: [{ title: 'Result', summary: markdown }, { stageId: 'b', title: 'Checks', status: 'no_report', summary: 'old Host text' }],
        checks: { passed: 1, total: 1, items: [] }, extraChecks: { items: [{ text: 'additional check', status: 'failed' }] }, leftovers: [] } }
    const labels = { summaryExtraFailed: '{n} additional checks failed', summaryRisk: '{stages} unverified',
      summaryLeftoverRisk: '{n} items to review', summaryLeftoversOmitted: '{shown} shown, {omitted} omitted' }
    const tail = Tail({ t: key => labels[key] ?? key, sessionId: 's1', turn: { turn: 2, end: {} }, useProjection: () => forge })
    const summaryNode = tail.children.flat().find(node => typeof node?.type === 'function' && node.props.callId === 'summary')
    const tree = () => { cursor = 0; return summaryNode.type(summaryNode.props) }
    assert.equal(findAll(tree(), node => node.type === 'markdown-el').length, 0)
    assert.match(render(tree()), /Built and checked the cart.*1 additional checks failed.*1 unverified/)
    assert.doesNotMatch(render(tree()), /summaryReview/)
    assert.equal(render(findAll(tree(), node => node.props?.['data-stat'] === 'checksCount')[0]), 'checksCount1/1')
    assert.doesNotMatch(render(tree()), /second paragraph|summaryAllPassed/)
    const delivered = findAll(tree(), node => node.props?.['data-stat'] === 'deliveredCount')[0]
    assert.equal(render(delivered), 'deliveredCount1', 'missing reports do not increase the delivery count')
    findAll(tree(), node => node.props?.['data-stat'] === 'deliveredCount')[0].props.onToggle({ currentTarget: { open: true } })
    const markdownNodes = findAll(tree(), node => node.type === 'markdown-el')
    assert.equal(markdownNodes.length, 2)
    assert.equal(markdownNodes[0].props.text, `### Result\n\n${markdown}`)
    assert.equal(markdownNodes[1].props.text, '### Checks\n\ndeliveryUnverified')
    findAll(tree(), node => node.props?.['data-stat'] === 'deliveredCount')[0].props.onToggle({ currentTarget: { open: false } })
    assert.equal(findAll(tree(), node => node.type === 'markdown-el').length, 0)
    const notes = findAll(tree(), node => node.type === 'details' && render(node.children[0]) === 'summaryDetails')[0]
    notes.props.onToggle({ currentTarget: { open: true } })
    assert.equal(findAll(tree(), node => node.type === 'markdown-el')[0].props.text, commentary)
    assert.match(render(tree()), /resolvedNotes.*Transient error resolved before verification/)
    assert.equal(render(findAll(tree(), node => node.props?.['data-stat'] === 'leftoversCount')[0]), 'leftoversCount0')
    forge.summary.extraChecks.items = []
    forge.summary.delivered.pop()
    forge.summary.leftovers = ['Check the remaining fixture']
    assert.match(render(tree()), /1 items to review/)
    assert.doesNotMatch(render(tree()), /summaryAllPassed/)
    forge.summary.leftoversOmitted = 2
    assert.match(render(tree()), /3 items to review/)
    findAll(tree(), item => item.props?.['data-stat'] === 'leftoversCount')[0].props.onToggle({ currentTarget: { open: true } })
    assert.match(render(tree()), /1 shown, 2 omitted/)
  } finally { await client.unload() }
})

test('the summary offers replanning directly and preserves a stage rework draft when switching to it', async () => {
  const slots = []
  let cursor = 0
  const react = { ...stubReact, useState(initial) {
    const index = cursor++
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
    return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value }]
  } }
  const decisions = []
  const client = await makeClient(async (_url, options) => {
    const body = JSON.parse(options.body)
    if (body.decision) decisions.push(body.decision)
    return { ok: true, json: async () => ({ ok: true, value: { status: 'accepted' } }) }
  }, {}, react)
  client.mod.apply(client.ctx)
  try {
    const Tail = client.registered.find(item => item.options.name === 'conversation.chat.turnTail').component
    const plan = { planId: 'test-plan', callId: 'plan', turn: 1, confirmed: { stages: [stage('a'), stage('b', ['a'])] }, closed: false }
    const forge = { active: true, plan, runs: { a: { status: 'failed' }, b: { status: 'completed' } }, decided: null,
      summary: { planId: plan.planId, callId: 'summary', turn: 2, checks: { passed: 0, total: 1, items: [] },
        leftovers: ['Review this item'], resolvedNotes: ['An earlier error was resolved'] } }
    const tail = Tail({ t: key => key === 'reworkAlso' ? 'Also reruns: {stages}' : key, sessionId: 's1', turn: { turn: 2, end: {} }, useProjection: () => forge })
    const node = tail.children.flat().find(item => typeof item?.type === 'function' && item.props.callId === 'summary')
    const tree = () => { cursor = 0; return node.type(node.props) }
    const note = 'Change the criterion.\nPresent a new plan for approval first.'
    assert.ok(progressButton(tree(), 'redoAll'))
    progressButton(tree(), 'rework').props.onClick()
    assert.equal(findElement(tree(), 'textarea').props.value, '', 'summary notes are not auto-submitted as instructions')
    assert.match(render(tree()), /Also reruns: 阶段 b/)
    const firstCheckbox = () => findAll(tree(), item => item.type === 'input' && item.props.type === 'checkbox')[0]
    firstCheckbox().props.onChange({ target: { checked: false } })
    findElement(tree(), 'textarea').props.onChange({ target: { value: note } })
    assert.ok(progressButton(tree(), 'startRework').props.disabled)
    progressButton(tree(), 'redoAll').props.onClick()
    assert.equal(findElement(tree(), 'textarea').props.value, note)
    assert.equal(findElement(tree(), 'textarea').props.maxLength, 2000)
    assert.equal(findElement(tree(), 'fieldset'), undefined)
    const replan = progressButton(tree(), 'requestReplan').props.onClick
    await Promise.all([replan(), replan()])
    progressButton(tree(), 'rework').props.onClick()
    assert.equal(firstCheckbox().props.checked, false, 'explicit deselection is preserved when returning to the form')
    assert.equal(findElement(tree(), 'textarea').props.value, note)
    firstCheckbox().props.onChange({ target: { checked: true } })
    await progressButton(tree(), 'startRework').props.onClick()
    assert.deepEqual(decisions, [{ kind: 'rework', note }, { kind: 'rework', feedback: note, stageIds: ['a'] }])
  } finally { await client.unload() }
})

test('command-only history and menu share one stylesheet until the last owner unmounts', async () => {
  const effects = [], attached = []
  const react = { ...stubReact, useEffect: callback => effects.push(callback) }
  const originalDocument = globalThis.document
  globalThis.document = {
    head: { appendChild(node) { node.isConnected = true; attached.push(node) } },
    createElement() { return { isConnected: false, setAttribute() {}, textContent: '', remove() { this.isConnected = false } } },
  }
  const client = await makeClient(async () => ({ ok: true, json: async () => ({ ok: true }) }), {}, react)
  client.mod.apply(client.ctx)
  try {
    const Command = client.registered.find(item => item.options.name === 'conversation.chat.commandview').component
    const Menu = client.registered.find(item => item.options.name === 'conversation.input.model.options').component
    render(Command({ t: key => key, sessionId: 's1', node: { args: 'off' }, useProjection: () => ({ active: false }) }))
    render(Menu(menuProps({ active: false, plan: null })))
    const cleanup = effects.map(callback => callback()).filter(value => typeof value === 'function')
    assert.equal(attached.length, 1)
    assert.match(attached[0].textContent, /\.dsh-fm-command/)
    assert.match(attached[0].textContent, /\.dsh-fm-menu-row/)
    assert.match(attached[0].textContent, /@container dsh-forge/)
    const styles = attached[0].textContent
    assert.match(styles, /\.dsh-fm-plan-scroll \{[^}]*max-height:[^;]*vh[^;]*;[^}]*overflow-y: auto;/)
    assert.match(styles, /\.dsh-fm-plan-scroll:focus-visible \{[^}]*outline:/)
    const planActions = /\.dsh-fm-plan-actions \{([^}]*)\}/.exec(styles)
    assert.ok(planActions)
    assert.doesNotMatch(planActions[1], /position:\s*(?:sticky|fixed)\b/)
    cleanup[0]()
    assert.equal(attached[0].isConnected, true, 'remaining history/menu keeps its stylesheet')
    for (const dispose of cleanup.slice(1)) dispose()
    assert.equal(attached[0].isConnected, false)
  } finally { globalThis.document = originalDocument; await client.unload() }
})


// Transcript regression: archive payloads must remain independent of the live plan.
function transcriptFixture({ confirmed = true, closed = true, decision = 'accepted', planTurn = 2, summaryTurn = 4 } = {}) {
  const stages = [stage('old-a'), stage('old-b', ['old-a'])]
  const plan = { planId: 'old-plan', callId: 'old-plan-call', goal: '历史购物车目标', acceptance: ['历史全局验收'], stages,
    proposedAt: 1, confirmed: confirmed ? { planId: 'old-plan', acceptance: ['历史全局验收'], stages, at: 2 } : null,
    closed, revision: 1, lastDecision: null, turn: planTurn }
  const summary = { planId: 'old-plan', callId: 'old-summary-call', turn: summaryTurn,
    delivered: [{ stageId: 'old-a', title: '历史交付', summary: '**历史交付正文**' }],
    checks: { passed: 1, total: 2, items: [{ stageId: 'old-a', text: '历史检查', status: 'passed', source: 'model' }] },
    leftovers: ['历史遗留'], stats: { delivered: 1, completed: 1, totalStages: 2, leftovers: 1 }, at: 4 }
  const decided = decision ? { planId: 'old-plan', decision, at: 5 } : null
  return { plan, summary, decided, runs: {
    'old-a': { status: 'completed', attempt: 1, childSessionId: 'durable-child', delivered: ['**历史阶段正文**'], checks: [], leftovers: [] },
    'old-b': { status: 'failed', attempt: 1, diagnostic: '原始失败原因', delivered: [], checks: [], leftovers: [] },
  }, artifacts: { directory: '/demo/docs/forge-runs/old-plan', error: null }, failure: null }
}

async function transcriptHarness(forge, injected = {}, react = stubReact) {
  const requests = []
  const client = await makeClient(async (url, options) => {
    requests.push({ url: String(url), body: options?.body })
    return { ok: true, json: async () => ({ status: 'accepted' }) }
  }, injected, react)
  client.mod.apply(client.ctx)
  const tail = client.registered.find(item => item.options.name === 'conversation.chat.turnTail').component
  const row = client.registered.find(item => item.options.name === 'tool.call.toolview').component
  const base = { t: key => key, sessionId: 'parent-chat', useProjection: () => forge }
  return { ...client, requests,
    tail: turn => tail({ ...base, turn: { turn, end: {} }, openFile() {} }),
    row: (callId, toolName) => row({ ...base, callId, toolName }),
  }
}

function cardNodes(tree) {
  return findAll(tree, node => String(node.props?.className ?? '').split(/\s+/).includes('dsh-fm-card'))
}
function buttonLabels(tree) {
  return findAll(tree, node => node.type === 'button').map(button => render(button))
}

test('a new plan preserves archived plan and summary at their own turns and tool call ids after checkpoint JSON roundtrip', async () => {
  const { forgeProjectionDefinition } = await import('../lib/projection.js')
  const old = transcriptFixture()
  const next = transcriptFixture({ confirmed: false, closed: false, decision: null })
  const raw = { active: true, entered: true, ...next,
    plan: { ...next.plan, planId: 'new-plan', callId: 'new-plan-call', turn: 8, goal: '当前全新目标' }, summary: null,
    history: [{ kind: 'summary', ...old }, { kind: 'plan', ...old }] }
  const forge = forgeProjectionDefinition.wire.view(forgeProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(raw))))
  const client = await transcriptHarness(forge)
  try {
    assert.equal(cardNodes(client.tail(2)).length, 1)
    assert.ok(render(client.tail(2)).includes('历史购物车目标'))
    assert.ok(render(client.tail(2)).includes('historyReadonly'))
    assert.equal(cardNodes(client.tail(4)).length, 1)
    assert.ok(render(client.tail(4)).includes('summaryTitle'))
    assert.ok(render(client.tail(4)).includes('accepted'))
    assert.ok(render(client.tail(4)).includes('/demo/docs/forge-runs/old-plan'))
    assert.ok(render(client.tail(8)).includes('当前全新目标'))
    assert.equal(client.tail(99), null)
    assert.ok(render(client.row('old-plan-call', 'forge_propose_stages')).includes('rowDone'))
    assert.ok(render(client.row('old-summary-call', 'forge_report_summary')).includes('decided'))
    assert.equal(client.row('missing-call', 'forge_propose_stages'), null)
    assert.ok(!render(client.tail(4)).includes('当前全新目标'))
  } finally { await client.unload() }
})

test('disabled accepted and replanned transcripts retain read-only cards and expose no execution RPC controls', async () => {
  for (const decision of ['accepted', 'rework', null]) {
    const old = transcriptFixture({ decision })
    const forge = { active: false, entered: true, ...old, history: [] }
    const client = await transcriptHarness(forge)
    try {
      const progress = client.tail(2)
      const summary = client.tail(4)
      assert.equal(cardNodes(progress).length, 1)
      assert.equal(cardNodes(summary).length, 1)
      assert.ok(render(progress).includes('historyReadonly'))
      const labels = [...buttonLabels(progress), ...buttonLabels(summary)]
      for (const label of ['retry', 'skip', 'stop', 'closeForge', 'acceptModel', 'retryModel', 'accept', 'retest', 'rework']) {
        assert.ok(!labels.includes(label), decision + ': no historical ' + label + ' action')
      }
      assert.ok(progressButton(progress, 'expand'), 'historical stage details stay expandable')
      assert.equal(client.requests.filter(request => !request.url.endsWith('/hello')).length, 0)
    } finally { await client.unload() }
  }
  const cancelled = transcriptFixture({ confirmed: false, decision: null })
  const client = await transcriptHarness({ active: false, ...cancelled, summary: null, history: [] })
  try {
    const card = client.tail(2)
    assert.ok(render(card).includes('历史购物车目标'))
    assert.ok(render(card).includes('阶段 old-a'))
    assert.ok(render(card).includes('历史全局验收'))
    assert.equal(buttonLabels(card).length, 0)
  } finally { await client.unload() }
})

test('historical progress keeps child navigation and expanded Markdown while disabling retries and model actions', async () => {
  const opened = []
  const react = { ...stubReact, useState: initial => [typeof initial === 'object' && initial !== null && !Array.isArray(initial) && Object.keys(initial).length === 0 ? { 'old-a': true } : initial, () => {}] }
  const old = transcriptFixture()
  const forge = { active: true, plan: null, runs: {}, summary: null, decided: null,
    history: [{ kind: 'plan', ...old }] }
  const client = await transcriptHarness(forge, { uiWorkspace: { openSession: address => opened.push(address) } }, react)
  try {
    const tree = client.tail(2)
    const chip = findByClass(tree, 'dsh-fm-child')
    assert.equal(chip.props.disabled, false)
    chip.props.onClick()
    assert.deepEqual(opened, [{ parentSessionId: 'parent-chat', childSessionId: 'durable-child', mode: 'unknown' }])
    assert.ok(findAll(tree, node => node.type === 'markdown-el').some(node => node.props.text === '**历史阶段正文**'))
    assert.ok(progressButton(tree, 'collapse'))
    assert.ok(!buttonLabels(tree).includes('retry'))
    assert.equal(client.requests.filter(request => request.body && !request.url.endsWith('/hello')).length, 0)
  } finally { await client.unload() }
})

test('same-turn plan and multiple summary cards are all retained once with frozen retest statistics', async () => {
  const old = transcriptFixture({ decision: 'retest', planTurn: 3, summaryTurn: 3, closed: false })
  const final = { ...old, plan: { ...old.plan, closed: true,
    confirmed: { ...old.plan.confirmed, stages: [...old.plan.confirmed.stages, stage('retest-stage')] } },
    summary: { ...old.summary, callId: 'second-summary-call', stats: { delivered: 2, completed: 3, totalStages: 3, leftovers: 0 } },
    decided: { planId: 'old-plan', decision: 'accepted', at: 9 } }
  const forge = { active: false, entered: true, ...final,
    history: [{ kind: 'summary', ...old }, { kind: 'summary', ...final }, { kind: 'plan', ...final }] }
  const client = await transcriptHarness(forge)
  try {
    const tree = client.tail(3)
    assert.equal(cardNodes(tree).length, 3, 'one plan plus both summary calls, without archive/live duplication')
    const stats = findAll(tree, node => node.type === 'details' && node.props['data-stat'] === 'completedCount')
    assert.equal(stats.length, 2)
    assert.ok(render(stats[0]).includes('1/2'), 'first summary uses frozen original stages')
    assert.ok(render(stats[1]).includes('3/3'), 'second summary uses final stages')
    assert.ok(render(tree).includes('retested'))
    assert.ok(render(tree).includes('accepted'))
    assert.ok(!buttonLabels(tree).includes('retest'))
    assert.ok(render(client.row('old-summary-call', 'forge_report_summary')).includes('decided'))
    assert.ok(render(client.row('second-summary-call', 'forge_report_summary')).includes('decided'))
  } finally { await client.unload() }
})

test('an archived Host summary stays once on the plan turn during and after manual retry', async () => {
  const old = transcriptFixture({ decision: null, planTurn: 3, summaryTurn: null, closed: false })
  old.summary = { ...old.summary, source: 'host', turn: undefined, commentary: 'Previous attempt' }
  const recent = { ...old.summary, callId: 'host:next', commentary: 'New attempt', checks: { passed: 2, total: 2, items: [] }, leftovers: [],
    stats: { delivered: 2, completed: 2, totalStages: 2, leftovers: 0 } }
  for (const summary of [null, recent]) {
    const forge = { active: true, ...old, summary, history: [{ kind: 'summary', ...old }] }
    const client = await transcriptHarness(forge)
    try {
      const tail = client.tail(3)
      assert.equal(cardNodes(tail).length, summary === null ? 2 : 3)
      assert.equal(render(tail).match(/Previous attempt/g)?.length, 1)
      assert.equal(render(tail).match(/New attempt/g)?.length ?? 0, summary === null ? 0 : 1)
      assert.equal(buttonLabels(tail).filter(label => label === 'redoAll').length, summary === null ? 0 : 1)
      assert.match(render(tail), /historyReadonly/)
    } finally { await client.unload() }
  }
})

// Settings regression harness: persistent hook slots and refs model rerenders;
// deferred HTTP responses make request ordering deterministic without sleeps.
async function settingsRaceHarness() {
  const slots = [], effects = [], requests = []
  let cursor = 0, rendering = false, setterCalls = 0
  const react = {
    ...stubReact,
    useState(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [slots[index], value => {
        setterCalls++
        slots[index] = typeof value === 'function' ? value(slots[index]) : value
      }]
    },
    useRef(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = { current: initial }
      return slots[index]
    },
    useEffect(callback, dependencies) {
      if (!rendering) return
      const index = cursor++
      const previous = slots[index]
      const changed = !previous || dependencies.some((value, i) => !Object.is(value, previous.dependencies[i]))
      if (changed) {
        const entry = { dependencies, cleanup: previous?.cleanup }
        slots[index] = entry
        effects.push(() => { entry.cleanup?.(); entry.cleanup = callback() })
      }
    },
  }
  const client = await makeClient((url, options) => {
    const name = String(url)
    if (name.endsWith('/hello')) return Promise.resolve({ ok: true, json: async () => ({ ok: true }) })
    let resolve, reject
    const promise = new Promise((yes, no) => { resolve = yes; reject = no })
    requests.push({ url: name, options, resolve: value => resolve({ ok: true, json: async () => value }), reject })
    return promise
  }, {}, react)
  client.mod.apply(client.ctx)
  const Settings = client.registered.find(item => item.options.name === 'settings.section').component
  const tree = () => {
    cursor = 0
    rendering = true
    try { return Settings({}) } finally { rendering = false }
  }
  const commit = () => { for (const effect of effects.splice(0)) effect() }
  const cleanup = () => { for (const slot of slots) if (typeof slot?.cleanup === 'function') { slot.cleanup(); slot.cleanup = undefined } }
  const settle = () => new Promise(resolve => setImmediate(resolve))
  return { ...client, tree, commit, cleanup, settle, requests, getSetterCalls: () => setterCalls,
    configRequests: () => requests.filter(item => item.url.endsWith('/config')),
    close: async () => { cleanup(); await client.unload() },
  }
}

const settingsConfig = patch => ({ version: 1, enabled: true, provider: 'spawn', maxParallel: 4,
  maxStages: 12, maxRetries: 2, autoRetry: true, planIdleMinutes: 60, ...patch })
const settingNumber = (tree, label) => findAll(tree, node => node.type === 'input' && node.props['aria-label'] === label)[0]
const settingButton = (tree, label) => findAll(tree, node => node.type === 'button' && render(node) === label)[0]

test('settings ignores a late refresh after a newer save and applies the authoritative save response', async () => {
  const client = await settingsRaceHarness()
  try {
    client.tree(); client.commit()
    client.configRequests()[0].resolve(settingsConfig())
    await client.settle()
    settingButton(client.tree(), 'refresh').props.onClick()
    const stale = client.configRequests()[1]
    settingNumber(client.tree(), 'maxParallel').props.onChange({ target: { value: '5' } })
    const save = client.configRequests()[2]
    assert.equal(save.options.method, 'POST')
    assert.deepEqual(JSON.parse(save.options.body), { patch: { maxParallel: 5 } })
    assert.equal(settingNumber(client.tree(), 'maxParallel').props.value, 5, 'optimistic edit remains visible')
    assert.equal(settingNumber(client.tree(), 'maxParallel').props.disabled, true)
    save.resolve(settingsConfig({ maxParallel: 6 }))
    await client.settle()
    assert.equal(settingNumber(client.tree(), 'maxParallel').props.value, 6, 'use the actual normalized Host response')
    assert.equal(settingNumber(client.tree(), 'maxParallel').props.disabled, false)
    stale.resolve(settingsConfig({ maxParallel: 2 }))
    await client.settle()
    assert.equal(settingNumber(client.tree(), 'maxParallel').props.value, 6, 'late refresh cannot roll back the saved value')
  } finally { await client.close() }
})

test('settings ignores config, health and save completions after unmount', async () => {
  for (const phase of ['load', 'save']) {
    const client = await settingsRaceHarness()
    try {
      client.tree(); client.commit()
      if (phase === 'save') {
        client.configRequests()[0].resolve(settingsConfig())
        await client.settle()
        settingNumber(client.tree(), 'maxRetries').props.onChange({ target: { value: '1' } })
      }
      client.cleanup()
      const before = client.getSetterCalls()
      for (const request of client.requests) request.resolve(request.url.endsWith('/health') ? { clients: 99 } : settingsConfig({ maxRetries: 1 }))
      await client.settle()
      assert.equal(client.getSetterCalls(), before, `${phase}: no state setter runs after cleanup`)
    } finally { await client.close() }
  }
})

test('settings lets the user explicitly enable task record export', async () => {
  const client = await settingsRaceHarness()
  try {
    client.tree(); client.commit()
    client.configRequests()[0].resolve(settingsConfig())
    await client.settle()
    const toggle = findAll(client.tree(), node => node.type === 'switch-el' && node.props['aria-label'] === 'artifactsEnabled')[0]
    assert.equal(toggle.props['aria-checked'], 'false')
    toggle.props.onChange(true)
    const save = client.configRequests()[1]
    assert.deepEqual(JSON.parse(save.options.body), { patch: { artifacts: { enabled: true } } })
    save.resolve(settingsConfig({ artifacts: { enabled: true, dir: 'docs/forge-runs' } }))
    await client.settle()
    assert.equal(findAll(client.tree(), node => node.type === 'switch-el' && node.props['aria-label'] === 'artifactsEnabled')[0].props['aria-checked'], 'true')
  } finally { await client.close() }
})
test('settings uses native DSH switches and reset shares the protected save path', async () => {
  const client = await settingsRaceHarness()
  try {
    client.tree(); client.commit()
    client.configRequests()[0].resolve(settingsConfig({ maxParallel: 7 }))
    await client.settle()
    const switches = findAll(client.tree(), node => node.type === 'switch-el')
    assert.equal(switches.length, 4)
    assert.equal(switches[2].props['aria-checked'], 'false', 'gate is opt-in')
    assert.equal(switches[3].props['aria-checked'], 'false', 'task record export is opt-in by default')
    assert.deepEqual(switches.map(node => node.props['aria-label']), ['enabled', 'autoRetry', 'gateChecks', 'artifactsEnabled'])
    assert.ok(switches.every(node => node.props['data-primitive'] === 'switch'))
    switches[1].props.onChange(false)
    const save = client.configRequests()[1]
    assert.deepEqual(JSON.parse(save.options.body), { patch: { autoRetry: false } })
    assert.ok(findAll(client.tree(), node => node.type === 'switch-el').every(node => node.props.disabled))
    save.resolve(settingsConfig({ maxParallel: 7, autoRetry: false }))
    await client.settle()
    settingButton(client.tree(), 'refresh').props.onClick()
    const stale = client.configRequests()[2]
    settingButton(client.tree(), 'reset').props.onClick()
    const reset = client.configRequests()[3]
    assert.equal(settingNumber(client.tree(), 'maxParallel').props.value, 7, 'reset waits for Host normalization')
    assert.deepEqual(JSON.parse(reset.options.body), { patch: { provider: 'spawn', maxParallel: 4, maxStages: 12, maxRetries: 2, autoRetry: true, gateOnFailedChecks: false, planIdleMinutes: 60, artifacts: { enabled: false, dir: 'docs/forge-runs' }, presets: { economy: null, balanced: null, quality: null } } })
    reset.resolve(settingsConfig())
    await client.settle()
    stale.resolve(settingsConfig({ maxParallel: 8 }))
    await client.settle()
    assert.equal(settingNumber(client.tree(), 'maxParallel').props.value, 4)
    assert.equal(settingNumber(client.tree(), 'maxParallel').props.disabled, false)
  } finally { await client.close() }
})

test('settings saves the Host gate and clears only the chosen model preset', async () => {
  const client = await settingsRaceHarness()
  try {
    client.tree(); client.commit()
    const route = { provider: 'fake', model: 'test' }
    client.configRequests()[0].resolve(settingsConfig({ presets: { economy: route, quality: route } }))
    await client.settle()
    const gate = findAll(client.tree(), node => node.type === 'switch-el' && node.props['aria-label'] === 'gateChecks')[0]
    gate.props.onChange(true)
    const save = client.configRequests()[1]
    assert.deepEqual(JSON.parse(save.options.body), { patch: { gateOnFailedChecks: true } })
    save.resolve(settingsConfig({ gateOnFailedChecks: true, presets: { economy: route, quality: route } }))
    await client.settle()
    const clear = findAll(client.tree(), node => node.type === 'button' && render(node) === 'presetClear')
    assert.ok(clear[1].props.disabled)
    clear[0].props.onClick()
    const remove = client.configRequests()[2]
    assert.deepEqual(JSON.parse(remove.options.body), { patch: { presets: { economy: null } } })
    remove.resolve(settingsConfig({ gateOnFailedChecks: true, presets: { economy: null, quality: route } }))
    await client.settle()
  } finally { await client.close() }
})

test('conflict queue and exhausted summary notification are visible and wake uses the current plan', async () => {
  const task = transcriptFixture({ closed: false, decision: null })
  task.runs['old-b'] = { status: 'pending', attempt: 0, queueReason: 'write_scope_conflict', blockedBy: [{ planId: 'other', stageId: 'a' }] }
  const forge = { active: true, entered: true, ...task, summary: null,
    nudgeFailure: { planId: task.plan.planId, revision: 1, round: 1, at: 5, reason: 'busy' } }
  const client = await transcriptHarness(forge)
  try {
    const tree = client.tail(2)
    assert.ok(render(tree).includes('queueConflict'))
    assert.ok(render(tree).includes('leaseDiagnostic'))
    assert.ok(!client.requests.some(request => /\/(write-leases|release-lease)(?:[?]|$)/.test(request.url)))
    assert.ok(render(tree).includes('nudgeFailed'))
    const wake = settingButton(tree, 'wakeSummary')
    assert.ok(wake)
    await wake.props.onClick()
    const request = client.requests.find(request => request.url.endsWith('/wake-summary'))
    assert.deepEqual(JSON.parse(request.body), { sessionId: 'parent-chat', planId: 'old-plan' })
    forge.active = false
    assert.ok(!buttonLabels(client.tail(2)).includes('wakeSummary'), 'closed history cannot mutate execution')
  } finally { await client.unload() }
})

test('remote mutation rejection or lost response never replays over HTTP', async () => {
  for (const fail of ['rejected', 'response-lost']) {
    const calls = []
    const task = transcriptFixture({ closed: false, decision: null })
    const forge = { active: true, entered: true, ...task, summary: null, nudgeFailure: { planId: 'old-plan' } }
    const namespace = {
      hello: async () => ({ ok: true, value: { ok: true } }),
      transport: async () => ({ ok: true, value: {} }),
      wakeSummary: async (...args) => {
        calls.push(args)
        if (fail === 'response-lost') throw new Error('connection lost after processing')
        return { ok: false, error: { message: 'stale plan' } }
      },
    }
    const client = await transcriptHarness(forge, { remote: { $mount: async () => () => {}, forgeMode: namespace } })
    try {
      await new Promise(resolve => setImmediate(resolve))
      await settingButton(client.tail(2), 'wakeSummary').props.onClick()
      assert.equal(calls.length, 1)
      assert.equal(client.requests.filter(request => request.url.endsWith('/wake-summary')).length, 0)
    } finally { await client.unload() }
  }
})

test('settings expose persistent config recovery and doctor warnings', async () => {
  const client = await settingsRaceHarness()
  try {
    client.tree(); client.commit()
    client.configRequests()[0].resolve(settingsConfig({ configError: 'original preserved in quarantine', artifacts: { enabled: false, dir: 'notes/forge' } }))
    client.requests.find(request => request.url.endsWith('/health')).resolve({ warnings: ['required service missing'] })
    await client.settle()
    const tree = client.tree()
    assert.ok(render(tree).includes('original preserved in quarantine'))
    assert.ok(render(tree).includes('required service missing'))
    assert.equal(settingNumber(tree, 'artifactsDir').props.defaultValue, 'notes/forge')
    assert.equal(findAll(tree, node => node.type === 'switch-el' && node.props['aria-label'] === 'artifactsEnabled')[0].props['aria-checked'], 'false')
  } finally { await client.close() }
})

test('template drafts bind to the exact command card and the menu shows scoped progress', async () => {
  const { byName } = await loadComponents()
  const Row = byName('conversation.chat.commandview')[0].component
  const Toggle = byName('conversation.input.model.options')[0].component
  const base = { planId: 'p1', callId: 'command-1', confirmed: null, closed: false, stages: [stage('a')], acceptance: ['ok'],
    template: { name: 'Cart check', selected: ['a'] } }
  const forge = { active: true, plan: base, runs: {}, summary: null, decided: null }
  const row = commandId => Row({ t: key => key, sessionId: 's1', useProjection: () => forge,
    node: { args: 'use "Cart check"', commandId, outcome: { kind: 'success', text: 'draft' } } })
  assert.match(render(row('command-1')), /fromTemplate/)
  assert.doesNotMatch(render(row('old-command')), /fromTemplate/)
  const menu = Toggle(menuProps(forge))
  assert.match(render(menu), /planNeedsReview/)
  assert.ok(findAll(menu, node => node.props.role === 'status').length)
})

test('diagnostic command history shows Host output without claiming Forge was enabled', async () => {
  const client = await makeClient(async () => ({ ok: true, json: async () => ({}) }))
  client.mod.apply(client.ctx)
  try {
    const Row = client.registered.find(item => item.options.name === 'conversation.chat.commandview').component
    for (const command of ['doctor', 'status', 'help', 'wake', 'export']) {
      const tree = Row({ t: key => key, sessionId: 's1', node: { args: command, outcome: { kind: 'success', text: 'ready=true\nversion=0.2.0' } }, useProjection: () => ({ active: true }) })
      assert.ok(render(tree).includes('ready=true\nversion=0.2.0'))
      assert.ok(!render(tree).includes('commandOn'))
      assert.equal(buttonLabels(tree).length, 0)
    }
  } finally { await client.unload() }
})
