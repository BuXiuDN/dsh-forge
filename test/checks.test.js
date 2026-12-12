import test from 'node:test'
import assert from 'node:assert/strict'
import { acceptancePoints, checkIndex, checkKey, matchChecks, pointLabel, unpassedPoints } from '../lib/checks.js'

test('acceptance points fall back to the stage title and are labelled A1, A2…', () => {
  assert.deepEqual(acceptancePoints({ title: 'Build', acceptance: ['x', ' ', 'y'] }), ['x', 'y'])
  assert.deepEqual(acceptancePoints({ title: 'Build', acceptance: [] }), ['Build'])
  assert.deepEqual(acceptancePoints(undefined), [''])
  assert.equal(pointLabel(3), 'A3')
})

test('checkIndex reads numbers, "A2" strings and an "A2:" text prefix only', () => {
  assert.equal(checkIndex(2), 2)
  assert.equal(checkIndex('A3'), 3)
  assert.equal(checkIndex(' 4 '), 4)
  assert.equal(checkIndex(0), null)
  assert.equal(checkIndex(1.5), null)
  assert.equal(checkIndex(undefined, 'A2: adds tests'), 2)
  assert.equal(checkIndex(undefined, '[A5] done'), 5)
  assert.equal(checkIndex(undefined, 'a1 lower-case words are text'), null)
  assert.equal(checkIndex(undefined, 'A1B cable works'), null)
  assert.equal(checkKey('A2.  Adds   Tests '), 'adds tests')
})

test('matchChecks prefers the index, then exact text, and never fills one point twice', () => {
  const points = ['first', 'second', 'third']
  const checks = [
    { index: 2, text: 'renamed', status: 'passed' },
    { text: 'FIRST', status: 'failed' },
    { index: 2, text: 'third', status: 'passed' },
    { index: 9, text: 'out of range', status: 'passed' },
    { text: '', status: 'passed' },
  ]
  const { matched, unmatched } = matchChecks(points, checks)
  assert.deepEqual(matched, [checks[1], checks[0], checks[2]])
  assert.deepEqual(unmatched, [checks[3], checks[4]])
  assert.deepEqual(matchChecks(points, undefined).matched, [null, null, null])
})

test('unpassedPoints lists the acceptance text of every point that did not pass', () => {
  const stage = { title: 'Build', acceptance: ['compiles', 'tests pass', 'docs'] }
  const run = { status: 'completed', checks: [
    { index: 1, text: 'compiles', status: 'passed' },
    { index: 2, text: 'tests pass', status: 'failed', evidence: '2 failing' },
  ] }
  assert.deepEqual(unpassedPoints(stage, run), [
    { point: 'A2', text: 'tests pass', status: 'failed', evidence: '2 failing' },
    { point: 'A3', text: 'docs', status: 'failed', reported: false },
  ])
  assert.deepEqual(unpassedPoints({ title: 'Skip me', acceptance: [] }, { status: 'skipped', checks: [] }), [
    { point: 'A1', text: 'Skip me', status: 'skipped', reported: false },
  ])
})
