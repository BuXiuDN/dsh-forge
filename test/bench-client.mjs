/** Deterministic client work counts. No browser, DSH, model, network or timers. */
import fs from 'node:fs/promises'
import vm from 'node:vm'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outputFile = path.resolve(root, process.argv[2] ?? '.cache/client-benchmark.json')
const markdown = ('## Delivery\n\n```js\nconst answer = 42\n```\n\n- Verified result\n\n').repeat(300).slice(0, 16000)
assert.equal(markdown.length, 16000)
const stages = Array.from({ length: 12 }, (_, index) => ({ id: `stage-${index}`, title: `Stage ${index}`, description: 'Benchmark stage', acceptance: ['Verified result'], dependencies: [], selected: true, route: null }))
const forge = {
  active: true, entered: true, history: [], failure: null, artifacts: null,
  plan: { planId: 'benchmark', callId: 'plan-call', turn: 1, stages, confirmed: { stages }, closed: false, acceptance: ['Verified'], goal: 'Local benchmark' },
  runs: Object.fromEntries(stages.map(stage => [stage.id, { status: 'completed', attempt: 1, delivered: [markdown], checks: [{ status: 'passed', text: 'Verified result' }], leftovers: [] }])),
  summary: { planId: 'benchmark', callId: 'summary-call', turn: 2,
    delivered: stages.map(stage => ({ stageId: stage.id, title: stage.title, summary: markdown })),
    checks: { passed: 12, total: 12, items: stages.map(stage => ({ stageId: stage.id, text: 'Verified result', status: 'passed', source: 'model' })) },
    stats: { delivered: 12, completed: 12, totalStages: 12, leftovers: 0 }, leftovers: [] },
  decided: { planId: 'benchmark', decision: 'accepted' },
}

async function scenario(sourcePath, summaryCards, commandRows) {
  const source = await fs.readFile(sourcePath, 'utf8')
  const slots = [], effects = [], cleanup = [], attached = []
  const metrics = { summaryCards, commandRows, details: 0, openDetails: 0, markdownCalls: 0, markdownInputChars: 0, markdownInputUtf8Bytes: 0, inlineStyleNodes: 0, inlineCssUtf8Bytes: 0, sharedStyleNodes: 0, sharedCssUtf8Bytes: 0, elementsConstructed: 0, presenceStubRequests: 0, networkCalls: 0 }
  const react = {
    createElement: (type, props, ...children) => { metrics.elementsConstructed++; return { type, props: props ?? {}, children } },
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useRef: value => ({ current: value }),
    useMemo: factory => factory(),
    useEffect: callback => effects.push(callback),
    useLayoutEffect: callback => effects.push(callback),
  }
  const primitives = {
    MarkdownText: props => {
      metrics.markdownCalls++
      metrics.markdownInputChars += String(props.text ?? '').length
      metrics.markdownInputUtf8Bytes += Buffer.byteLength(String(props.text ?? ''))
      return null // Count renderer inputs only; do not pretend to parse Markdown.
    },
    Switch: () => null, Button: () => null, IconInfoOutlineRegular: () => null,
    Tooltip: props => props.children,
  }
  const document = {
    head: { appendChild(node) { node.isConnected = true; attached.push(node) } },
    createElement(type) { assert.equal(type, 'style'); return { textContent: '', isConnected: false, setAttribute() {}, remove() { this.isConnected = false } } },
  }
  let entry
  const sandbox = { window: { __ModuleLoader__: { load(value) { entry = value } } }, document,
    console: { info() {}, warn() {} },
    fetch(url) {
      if (url.endsWith('/hello')) metrics.presenceStubRequests++
      else metrics.networkCalls++
      return Promise.resolve({ ok: true, json: async () => ({ ok: true }) })
    },
    setTimeout() { return { unref() {} } }, clearTimeout() {},
    setInterval() { return { unref() {} } }, clearInterval() {},
  }
  vm.runInNewContext(source, sandbox, { filename: sourcePath })
  const module = entry.factory(name => {
    if (name === 'react') return react
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`Unexpected module: ${name}`)
  })
  module.apply({ locale: { bind: () => key => key, register: () => () => {} },
    // Do not mount transport/presence lifecycle effects; only register slots.
    effect() {}, inject() { return Promise.resolve() },
    slots: { inject(_name, callback) { callback() }, register(options, component) { slots.push({ options, component }); return () => {} } },
  })
  // Count any initialization requests separately from per-card presence.
  metrics.moduleInitStubRequests = metrics.presenceStubRequests
  metrics.presenceStubRequests = 0
  function walk(node) {
    if (node == null || typeof node === 'boolean' || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (typeof node.type === 'function') { walk(node.type({ ...node.props, children: node.children })); return }
    if (node.type === 'style') {
      metrics.inlineStyleNodes++
      metrics.inlineCssUtf8Bytes += Buffer.byteLength(node.children.join(''))
    }
    if (node.type === 'details') { metrics.details++; if (node.props.open === true) metrics.openDetails++ }
    node.children.forEach(walk)
  }
  const Tail = slots.find(slot => slot.options.name === 'conversation.chat.turnTail').component
  const Command = slots.find(slot => slot.options.name === 'conversation.chat.commandview').component
  for (let index = 0; index < summaryCards; index++) walk(Tail({ t: key => key, sessionId: `local-${index}`, turn: { turn: 2, end: {} }, useProjection: () => forge }))
  for (let index = 0; index < commandRows; index++) walk(Command({ t: key => key, sessionId: `local-${index}`, node: { args: 'off', outcome: { kind: 'success' } }, useProjection: () => ({ active: false }) }))
  for (const effect of effects) { const dispose = effect(); if (typeof dispose === 'function') cleanup.push(dispose) }
  metrics.sharedStyleNodes = attached.filter(node => node.isConnected).length
  metrics.sharedCssUtf8Bytes = attached.filter(node => node.isConnected).reduce((sum, node) => sum + Buffer.byteLength(node.textContent), 0)
  metrics.totalStyleNodes = metrics.inlineStyleNodes + metrics.sharedStyleNodes
  metrics.totalCssUtf8Bytes = metrics.inlineCssUtf8Bytes + metrics.sharedCssUtf8Bytes
  assert.equal(metrics.details, summaryCards * 4)
  assert.equal(metrics.openDetails, 0)
  // Each mounted session reports its presence. Nothing leaves the stub.
  if (sourcePath === variants.current) assert.equal(metrics.presenceStubRequests, summaryCards)
  assert.equal(metrics.networkCalls, 0)
  for (const dispose of cleanup.reverse()) dispose()
  assert.equal(attached.filter(node => node.isConnected).length, 0, 'shared stylesheet cleanup')
  return { sourceSha256: createHash('sha256').update(source).digest('hex'), ...metrics }
}
const variants = {
  ...(process.argv[3] ? { baseline: path.resolve(process.argv[3]) } : {}),
  current: path.join(root, 'lib/client.js'),
}
const result = {
  method: 'Full recursive function-component construction with identical React and DSH primitive stubs; effect-backed stylesheet mounting uses a simulated document. Markdown renderer only counts inputs. No timing claims.',
  fixture: { stages: 12, markdownCharsPerStage: markdown.length, defaultStatistics: 'four collapsed details per summary', utf8Counts: 'Buffer.byteLength', realBrowser: false, dshInvoked: false },
  scenarios: {},
}
for (const [name, counts] of Object.entries({ oneSummary: [1, 0], tenSummaryCards: [10, 0], tenCommandHistoryRows: [0, 10], tenMixedHistoryEntries: [5, 5] })) {
  result.scenarios[name] = {}
  for (const [variant, sourcePath] of Object.entries(variants)) result.scenarios[name][variant] = await scenario(sourcePath, ...counts)
}
await fs.mkdir(path.dirname(outputFile), { recursive: true })
await fs.writeFile(outputFile, `${JSON.stringify(result, null, 2)}\n`)
console.log(JSON.stringify(result, null, 2))
