import test from 'node:test'
import assert from 'node:assert/strict'
import { forgeDescriptors, forgeContribution } from '../lib/typert-spec.js'
import { normalizeConfig, DEFAULTS } from '../lib/store.js'

test('every typert descriptor is a valid direct invocation', () => {
  const endpoints = new Set()
  const ids = new Set()
  for (const descriptor of forgeDescriptors) {
    assert.equal(descriptor.invocation.kind, 'direct')
    assert.equal(descriptor.namespace, 'forgeMode')
    assert.equal(descriptor.service, 'forgeMode')
    assert.ok(descriptor.method.length > 0)
    assert.equal(endpoints.has(`${descriptor.namespace}/${descriptor.method}`), false)
    endpoints.add(`${descriptor.namespace}/${descriptor.method}`)
    assert.equal(ids.has(descriptor.id), false)
    ids.add(descriptor.id)
    assert.equal(descriptor.result.mode, 'strict')
    assert.equal(typeof descriptor.result.typeSymbol, 'string')
    assert.equal(typeof descriptor.result.create, 'function')
    for (const parameter of descriptor.parameters) {
      assert.equal(parameter.codec.mode, 'strict')
      assert.equal(parameter.strictCodec.mode, 'strict')
      assert.equal(typeof parameter.codec.create, 'function')
      assert.equal(typeof parameter.strictCodec.create, 'function')
      if (parameter.source === 'lookup') {
        assert.equal(parameter.lookup, 'agent')
        assert.equal(parameter.wire, 'agentId')
      }
    }
    if (descriptor.scope !== undefined) {
      const lookups = descriptor.parameters.filter(parameter => parameter.source === 'lookup')
      assert.equal(lookups.length, 1)
      assert.equal(descriptor.scope.wire, lookups[0].wire)
      assert.equal(descriptor.scope.context, lookups[0].lookup)
    }
  }
  assert.deepEqual([...endpoints].sort(), [
    'forgeMode/config',
    'forgeMode/decide',
    'forgeMode/health',
    'forgeMode/hello',
    'forgeMode/historyEntry',
    'forgeMode/modelInfo',
    'forgeMode/models',
    'forgeMode/preflight',
    'forgeMode/releaseLease',
    'forgeMode/saveTemplate',
    'forgeMode/stageAction',
    'forgeMode/summaryDecision',
    'forgeMode/transport',
    'forgeMode/updateConfig',
    'forgeMode/wakeSummary',
    'forgeMode/writeLeases',
  ])
  assert.equal(forgeContribution.package, '@kfz/dsh-forge-mode')
  assert.equal(forgeContribution.descriptors.length, forgeDescriptors.length)
})

test('decision codecs accept the documented shapes and reject bad input', () => {
  const decide = forgeDescriptors.find(descriptor => descriptor.method === 'decide')
  const decision = decide.parameters.find(parameter => parameter.name === 'decision').codec.create()
  assert.doesNotThrow(() => decision.parse({
    kind: 'start',
    stages: [{ id: 'impl', selected: true, route: { provider: 'p', model: 'm' } }],
    acceptance: ['ok'],
  }))
  assert.doesNotThrow(() => decision.parse({ kind: 'cancel' }))
  assert.throws(() => decision.parse({ kind: 'nope' }))

  const summary = forgeDescriptors.find(descriptor => descriptor.method === 'summaryDecision')
  const summaryDecision = summary.parameters.find(parameter => parameter.name === 'decision').codec.create()
  assert.doesNotThrow(() => summaryDecision.parse({ kind: 'retest', extraChecks: ['x'] }))
  assert.throws(() => summaryDecision.parse({ kind: 'retest', extraChecks: [] }))
  assert.throws(() => summaryDecision.parse({ kind: 'rework', note: ' ' }))

  const result = summary.result.create()
  assert.deepEqual(result.parse({ status: 'accepted', kind: 'retest', warnings: ['capped', 7] }), { status: 'accepted', kind: 'retest', warnings: ['capped', '7'] })
  assert.deepEqual(result.parse({ status: 'accepted', kind: 'retest', warnings: [] }), { status: 'accepted', kind: 'retest' })
})

test('config normalization clamps every field', () => {
  const config = normalizeConfig({
    provider: 'fork',
    maxParallel: 99,
    maxStages: 1,
    maxRetries: -3,
    planIdleMinutes: 9999,
    enabled: false,
  })
  assert.deepEqual(config, {
    version: 2,
    enabled: false,
    provider: 'fork',
    maxParallel: 8,
    maxStages: 2,
    maxRetries: 0,
    autoRetry: true,
    gateOnFailedChecks: false,
    planIdleMinutes: 1440,
    artifacts: { enabled: false, dir: 'docs/forge-runs' },
    memory: { stages: [], roles: {} },
    presets: { economy: null, balanced: null, quality: null },
  })
  assert.equal(normalizeConfig({ provider: 'bogus' }).provider, DEFAULTS.provider)
  assert.equal(normalizeConfig(null).maxParallel, DEFAULTS.maxParallel)
  const configDescriptor = forgeDescriptors.find(descriptor => descriptor.method === 'config')
  assert.equal(configDescriptor.result.create().parse({}).artifacts.enabled, false)
  assert.equal(configDescriptor.result.create().parse({}).version, 2)
  assert.equal(configDescriptor.result.create().parse({ artifacts: { enabled: true } }).artifacts.enabled, true)
})

test('decision codecs carry plan edits, in-plan rework, fix and field errors', () => {
  const decide = forgeDescriptors.find(descriptor => descriptor.method === 'decide')
  const decision = decide.parameters.find(parameter => parameter.name === 'decision').codec.create()
  assert.deepEqual(decision.parse({
    kind: 'start',
    stages: [{ id: 'impl', selected: true, route: null, title: 'Impl', description: 'do it', acceptance: ['ok'] }],
    acceptance: ['global'],
  }), {
    kind: 'start',
    stages: [{ id: 'impl', selected: true, route: null, title: 'Impl', description: 'do it', acceptance: ['ok'] }],
    acceptance: ['global'],
  })
  assert.throws(() => decision.parse({ kind: 'start', stages: [{ id: 'a', acceptance: 'nope' }], acceptance: [] }))

  const summary = forgeDescriptors.find(descriptor => descriptor.method === 'summaryDecision')
  const summaryDecision = summary.parameters.find(parameter => parameter.name === 'decision').codec.create()
  assert.deepEqual(summaryDecision.parse({ kind: 'rework', stageIds: ['a'], feedback: 'fix a' }), {
    kind: 'rework', stageIds: ['a'], feedback: 'fix a',
  })
  assert.deepEqual(summaryDecision.parse({ kind: 'rework', note: 'replan' }), { kind: 'rework', note: 'replan' })
  assert.throws(() => summaryDecision.parse({ kind: 'rework', stageIds: 'a', feedback: 'x' }))
  assert.deepEqual(summaryDecision.parse({ kind: 'fix' }), { kind: 'fix' })
  assert.deepEqual(summaryDecision.parse({ kind: 'fix', feedback: 'fix it' }), { kind: 'fix', feedback: 'fix it' })

  const result = summary.result.create()
  assert.deepEqual(result.parse({ status: 'refused', reason: 'bad', fields: [{ field: 'stages[0].title', message: 'empty' }] }), {
    status: 'refused', reason: 'bad', fields: [{ field: 'stages[0].title', message: 'empty' }],
  })
  assert.deepEqual(result.parse({ status: 'refused', reason: 'bad', fields: [] }), { status: 'refused', reason: 'bad' })
})

test('stageAction route accepts last/session sentinels and config exposes presets', () => {
  const action = forgeDescriptors.find(descriptor => descriptor.method === 'stageAction')
  const route = action.parameters.find(parameter => parameter.name === 'route').codec.create()
  assert.equal(route.parse('last'), 'last')
  assert.equal(route.parse('session'), 'session')
  assert.equal(route.parse(null), null)
  assert.deepEqual(route.parse({ provider: 'p', model: 'm' }), { provider: 'p', model: 'm' })
  assert.throws(() => route.parse('bogus'))

  const configDescriptor = forgeDescriptors.find(descriptor => descriptor.method === 'config')
  const view = configDescriptor.result.create().parse({
    presets: { economy: { provider: 'p', model: 'a' }, quality: { provider: 'p' } },
  })
  assert.deepEqual(view.presets, { economy: { provider: 'p', model: 'a' }, balanced: null, quality: null })
})
