import test from 'node:test'
import assert from 'node:assert/strict'
import { findingLines } from '../scripts/scan-secrets.mjs'

test('secret scanner detects cookie and query credentials without returning their values', () => {
  const secret = 'synthetic-' + 'x'.repeat(32)
  const text = ['safe text', 'dsh-' + 'auth=' + secret, 'https://localhost/?' + 'token=' + secret,
    'Authorization: Bearer ' + secret, 'safe suffix'].join('\n')
  assert.deepEqual(findingLines(text), [2, 3, 4])
  assert.deepEqual(findingLines('GET /health; ?token=<token>; dsh-auth=<redacted>'), [])
})
