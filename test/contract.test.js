import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import manifest from '../package.json' with { type: 'json' }
import { PACKAGE, ROUTE_TABLE, VERSION, forgeDescriptors } from '../lib/typert-spec.js'

// Cross-side contract: the Host route table, the generated typert descriptors
// and the Client's hand-written mirror must agree exactly. This is the guard
// that keeps the three surfaces from drifting apart.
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
const clientRoutes = client.__remote.routes

test('the DSH bundle and Client loader use the package manifest identity', async () => {
  assert.equal(manifest.name, '@buxiudn/dsh-forge')
  assert.equal(PACKAGE, manifest.name)
  assert.equal(VERSION, manifest.version)
  assert.equal(loaded[0].id, manifest.name)
  assert.equal(client.__remote.package, manifest.name)
  const patch = await readFile(new URL(manifest.dsh.bundle.patch, new URL('../', import.meta.url)), 'utf8')
  const name = /^\s+name: '([^']+)'$/m.exec(patch)?.[1]
  assert.equal(name, manifest.name)
  assert.match(patch, /^\s+- id: forge-mode$/m)
})

test('Host and Client agree on every RPC endpoint, parameter, scope and HTTP route', () => {
  const hostByEndpoint = new Map(ROUTE_TABLE.map(entry => [entry.endpoint, entry]))
  const clientByEndpoint = new Map(clientRoutes.map(route => [route.endpoint, route]))
  assert.deepEqual([...clientByEndpoint.keys()].sort(), [...hostByEndpoint.keys()].sort())
  for (const [endpoint, host] of hostByEndpoint) {
    const route = clientByEndpoint.get(endpoint)
    assert.ok(route, endpoint)
    assert.deepEqual(route.params, host.parameters.map(parameter => parameter.name), `${endpoint} parameters`)
    assert.equal(route.scoped, host.scope !== undefined, `${endpoint} scope`)
    assert.deepEqual(route.http, host.http, `${endpoint} HTTP fallback`)
  }
})

test('the typert descriptors are generated from the same route table', () => {
  assert.equal(forgeDescriptors.length, ROUTE_TABLE.length)
  for (const entry of ROUTE_TABLE) {
    const descriptor = forgeDescriptors.find(item => item.id === `@buxiudn/dsh-forge#${entry.endpoint}`)
    assert.ok(descriptor, entry.endpoint)
    assert.equal(descriptor.namespace, 'forgeMode')
    assert.equal(descriptor.method, entry.method)
    assert.equal(descriptor.service, entry.service)
    assert.deepEqual(descriptor.parameters, entry.parameters)
    assert.equal(descriptor.result, entry.result)
  }
})

test('the Client generates one descriptor per mirrored route', () => {
  assert.equal(clientRoutes.length, ROUTE_TABLE.length)
})
