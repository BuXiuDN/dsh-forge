import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MEMORY_STAGES, memoryForPlan, memoryRoute, normalizeMemory, normalizePlanMemory,
  normalizePresets, rememberConfirmed,
} from '../lib/memory.js'

const routeA = { provider: 'p', model: 'a' }
const routeB = { provider: 'p', model: 'b', reasoningEffort: 'high' }

test('routes and presets normalize to complete, safe shapes', () => {
  assert.equal(memoryRoute(null), null)
  assert.equal(memoryRoute({ provider: 'p' }), null)
  assert.equal(memoryRoute({ model: 'm' }), null)
  assert.deepEqual(memoryRoute({ provider: ' p ', model: ' m ', reasoningEffort: ' low ' }), { provider: 'p', model: 'm', reasoningEffort: 'low' })
  assert.deepEqual(normalizePresets({ economy: routeA, balanced: null, quality: routeB, other: routeA }), {
    economy: routeA,
    balanced: null,
    quality: routeB,
  })
})

test('confirmation remembers routes and acceptance by id/title and the last route per role', () => {
  const memory = rememberConfirmed({}, [
    { id: 'impl', title: '实现', role: 'implement', selected: true, route: routeA, acceptance: ['A1', 'A2'] },
    { id: 'test', title: '测试', role: 'test', selected: true, route: null, acceptance: ['T1'] },
    { id: 'skip', title: '跳过', role: 'implement', selected: false, route: routeB, acceptance: ['S1'] },
  ], 100)
  assert.equal(memory.stages.length, 2, 'unselected stages are not remembered')
  assert.deepEqual(memory.stages.find(entry => entry.id === 'impl'), {
    id: 'impl', title: '实现', route: routeA, acceptance: ['A1', 'A2'], at: 100,
  })
  assert.deepEqual(memory.roles, { implement: { route: routeA, at: 100 } }, 'a null route does not overwrite a role route')

  // A later confirmation replaces the entry with the same id (and same title).
  const next = rememberConfirmed(memory, [{ id: 'impl', title: '实现 v2', selected: true, route: routeB, acceptance: ['A1'] }], 200)
  assert.equal(next.stages.filter(entry => entry.id === 'impl').length, 1)
  assert.deepEqual(next.stages.find(entry => entry.id === 'impl').route, routeB)
  assert.equal(next.stages.find(entry => entry.id === 'impl').title, '实现 v2')
})

test('lookup prefers id, then title, then the role route', () => {
  const memory = rememberConfirmed({}, [
    { id: 'impl', title: '实现', role: 'implement', selected: true, route: routeA, acceptance: ['A1'] },
    { id: 'verify', title: '验证', role: 'test', selected: true, route: routeB, acceptance: ['V1'] },
  ], 10)
  const plan = memoryForPlan(memory, { economy: routeA }, [
    { id: 'impl', title: '别的标题', role: 'other' },
    { id: 'renamed', title: '验证', role: 'other' },
    { id: 'fresh', title: '新阶段', role: 'test' },
  ])
  assert.deepEqual(plan.stages.impl, { route: routeA, acceptance: ['A1'], matchedBy: 'id' })
  assert.deepEqual(plan.stages.renamed, { route: routeB, acceptance: ['V1'], matchedBy: 'title' })
  assert.deepEqual(plan.stages.fresh, { route: routeB, acceptance: [], matchedBy: 'role' })
  assert.deepEqual(plan.presets, { economy: routeA, balanced: null, quality: null })
  assert.deepEqual(plan.roles, { implement: routeA, test: routeB })
})

test('memory is capped and the plan view survives a checkpoint round trip', () => {
  const many = Array.from({ length: MEMORY_STAGES + 5 }, (_value, index) => ({
    id: `s${index}`, title: `S${index}`, selected: true, route: routeA, acceptance: ['x'],
  }))
  const memory = rememberConfirmed({}, many, 1)
  assert.equal(memory.stages.length, MEMORY_STAGES)
  assert.equal(memory.stages[0].id, `s${MEMORY_STAGES + 4}`, 'newest entries stay first')
  const view = normalizePlanMemory(memoryForPlan(memory, {}, [{ id: `s${MEMORY_STAGES + 4}`, title: 'S0' }]))
  assert.deepEqual(view.stages[`s${MEMORY_STAGES + 4}`].route, routeA)
  assert.deepEqual(normalizePlanMemory(JSON.parse(JSON.stringify(view))), view)
  assert.deepEqual(normalizeMemory({ stages: 'bad', roles: [] }), { stages: [], roles: {} })
})
