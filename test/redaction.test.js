import test from 'node:test'
import assert from 'node:assert/strict'
import { redactText, redactValue, fencedJSON } from '../lib/redaction.js'

// Test fixtures are assembled from pieces so the repository secret scanner does not flag them.
const join = (...parts) => parts.join('')
const positiveText = [
  ['db_password containment', 'db_password=hunter2', 'hunter2'],
  ['AWS secret env var', 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY'],
  ['x-api-key header', 'x-api-key: abc123', 'abc123'],
  ['quoted JSON password', '{"password": "hunter2"}', 'hunter2'],
  ['single quoted value', "client_secret = 'shh-very-secret'", 'shh-very-secret'],
  ['quoted JSON nested key', '"github_token":"plainvalue"', 'plainvalue'],
  ['generic token with secret value', 'token: a1b2c3d4e5f6', 'a1b2c3d4e5f6'],
  ['auth key with secret value', 'auth=Zx9-Qq81-Lm22', 'Zx9-Qq81-Lm22'],
  ['URL userinfo', 'clone https://alice:s3cr3tPass@git.example.invalid/repo.git', 's3cr3tPass'],
  ['URL query secret', 'https://example.invalid/?view=1&client_secret=abc', 'client_secret=abc'],
  ['OpenAI key', join('key is sk-', 'proj-', 'A'.repeat(24)), join('sk-', 'proj-', 'A'.repeat(24))],
  ['Slack bot token', join('xox', 'b-', '1234567890-abcdefghij'), join('xox', 'b-', '1234567890-abcdefghij')],
  ['Slack user token', join('xox', 'p-', '1234567890-abcdefghij'), join('xox', 'p-', '1234567890-abcdefghij')],
  ['Google API key', join('AI', 'za', 'B'.repeat(35)), join('AI', 'za', 'B'.repeat(35))],
  ['GitLab PAT', join('gl', 'pat-', 'c'.repeat(20)), join('gl', 'pat-', 'c'.repeat(20))],
  ['npm token', join('np', 'm_', 'd'.repeat(36)), join('np', 'm_', 'd'.repeat(36))],
  ['GitHub classic token', join('gh', 'p_', 'e'.repeat(36)), join('gh', 'p_', 'e'.repeat(36))],
  ['GitHub OAuth token', join('gh', 'o_', 'f'.repeat(36)), join('gh', 'o_', 'f'.repeat(36))],
  ['GitHub fine-grained token', join('github', '_pat_', 'g'.repeat(40)), join('github', '_pat_', 'g'.repeat(40))],
  ['AWS access key id', join('AK', 'IA', 'H'.repeat(16)), join('AK', 'IA', 'H'.repeat(16))],
  ['Bearer token in prose', 'curl -H "x: Bearer abcdef0123456789"', 'abcdef0123456789'],
  ['Authorization header with scheme', 'Authorization: Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
  ['PEM private key block', join('-----BEGIN RSA ', 'PRIVATE KEY-----\nMIIEow\n-----END RSA ', 'PRIVATE KEY-----'), 'MIIEow'],
  ['unterminated PEM block', join('-----BEGIN ', 'PRIVATE KEY-----\nMIIEtruncated'), 'MIIEtruncated'],
  ['JWT', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123', 'signature123'],
  ['DSH cookie', 'v1.testCookieBody.testSignature', 'testSignature'],
  ['Cookie header line', 'Cookie: sid=cookie-sample; Path=/', 'cookie-sample'],
  ['OAuth 1.0a token secret', 'oauth_token_secret=Qm9vZ2xlLXRva2Vu', 'Qm9vZ2xlLXRva2Vu'],
  ['tokens_secret key', 'tokens_secret=xyz12345', 'xyz12345'],
  ['password-only URL userinfo', 'redis://:mypassword@host:6379', 'mypassword'],
  ['URL password containing @', 'postgres://user:p@ss@host/db', 'p@ss@'],
  ['multi-word password line', 'PASSWORD: correct horse battery staple', 'horse battery staple'],
  ['weak key with mixed-case random value', 'session: Kq7fZ2pX9mWv', 'Kq7fZ2pX9mWv'],
]
for (const [name, input, secret] of positiveText) {
  test(`redactText redacts: ${name}`, () => {
    const output = redactText(input)
    assert.equal(output.includes(secret), false, output)
    assert.match(output, /\[REDACTED/)
  })
}

const negativeText = [
  ['max token setting', 'max token: 4096'],
  ['max_tokens field', 'max_tokens=4096'],
  ['maxTokens JSON', '{"maxTokens": 8192}'],
  ['token count prose', 'token count: 1532'],
  ['tokens usage', 'tokens: 4096'],
  ['prompt tokens', 'prompt_tokens=120, completion_tokens=33'],
  ['auth prose header', 'auth: done by middleware'],
  ['authorization prose', 'Authorization: required for admin routes'],
  ['author field', 'author: Alice Example'],
  ['token small number', 'token: 42'],
  ['Bearer as a word', 'uses Bearer authentication'],
  ['semver is not a DSH cookie', 'upgraded to v1.2.3 today'],
  ['env reference placeholder', 'password=${DB_PASSWORD}'],
  ['empty JSON password', '{"password": ""}'],
  ['URL without userinfo', 'see https://example.invalid/path?view=1'],
  ['plain prose about passwords', 'rotate the password every quarter'],
  ['already redacted', 'api_key=[REDACTED]'],
  ['hyphenated branch name under session', 'session: main-branch'],
  ['domain under auth', 'auth: handled by example.com'],
  ['punctuated prose under auth', 'auth: done by middleware-v2'],
  ['file path under Authorization header', 'Authorization: see docs/auth.md'],
  ['prose under Authentication header', 'authentication: OAuth2 via middleware-v2'],
  ['model name under token', 'token: gpt-4o-mini'],
  ['child session link', 'childSessionId=c-1234567'],
  // Intentionally kept: a short dictionary-like value under a generic key is indistinguishable from prose.
  ['short value under generic auth key', 'auth=hunter2'],
  ['placeholder first word of a password line', 'Password: required for admin'],
]
for (const [name, input] of negativeText) {
  test(`redactText keeps: ${name}`, () => assert.equal(redactText(input), input))
}

test('redactText keeps surrounding structure intact', () => {
  assert.equal(redactText('{"password": "hunter2", "user": "bob"}'), '{"password": "[REDACTED]", "user": "bob"}')
  assert.equal(redactText('https://alice:s3cr3tPass@host.invalid/x'), 'https://alice:[REDACTED]@host.invalid/x')
  assert.equal(redactText('db_password=hunter2 port=5432'), 'db_password=[REDACTED] port=5432')
  assert.equal(redactText('Auth: Bearer abc.def-123'), 'Auth: [REDACTED]')
  assert.equal(redactText('redis://:mypassword@host:6379'), 'redis://:[REDACTED]@host:6379')
  assert.equal(redactText('postgres://user:p@ss@host/db'), 'postgres://user:[REDACTED]@host/db')
  assert.equal(redactText('PASSWORD: correct horse battery staple\r\nnext: line'), 'PASSWORD: [REDACTED]\r\nnext: line')
  assert.equal(redactText('db_password: hunter2, port: 5432'), 'db_password: [REDACTED], port: 5432')
  assert.equal(redactText('  "password": "two words",'), '  "password": "[REDACTED]",')
  assert.equal(redactText(null), '')
})

const positiveKeys = [
  ['db_password', 'hunter2'],
  ['AWS_SECRET_ACCESS_KEY', 'x'],
  ['x-api-key', 'abc'],
  ['githubToken', 'abc'],
  ['csrf_token', 'abc'],
  ['sessionId', 's1'],
  ['Set-Cookie', 'a=b'],
  ['clientSecret', 'abc'],
  ['privateKey', { kty: 'RSA' }],
  ['passphrase', 1234],
  ['Authorization', 'Bearer abcdef0123456789'],
  ['auth', 'Zx9-Qq81-Lm22'],
  ['token', 'a1b2c3d4e5f6'],
  ['auth', { user: 'u', pass: 'p' }],
  ['oauth_token_secret', 'abcdefghij'],
  ['access_token_secret', 'abcdefghij'],
  ['tokenSecret', 'abcdefghij'],
  ['refresh_tokens', ['abcdef123456']],
  ['bearer', 'bearer-sample'],
]
for (const [key, item] of positiveKeys) {
  test(`redactValue redacts key ${key}`, () => assert.equal(redactValue({ [key]: item })[key], '[REDACTED]'))
}

const negativeKeys = [
  ['max_tokens', 4096],
  ['maxTokens', 4096],
  ['tokenCount', 12],
  ['tokens', 4096],
  ['prompt_tokens', 9],
  ['tokenizer', 'cl100k'],
  ['author', 'Alice'],
  ['auth', 'done by middleware'],
  ['authorization', 'required'],
  ['token', 42],
  ['session', 'main'],
  ['keep', 'visible'],
  ['childSessionId', 'c-123'],
  ['parentSessionId', 'p1'],
  ['session', 'feature-branch'],
  ['auth', 'see README.md'],
  ['secretary', 'Alice'],
  ['cookieConsent', true],
]
for (const [key, item] of negativeKeys) {
  test(`redactValue keeps key ${key}`, () => assert.deepEqual(redactValue({ [key]: item }), { [key]: item }))
}

test('redactValue recurses, redacts text inside ordinary fields and rejects cycles', () => {
  const source = { usage: { max_tokens: 100, total_tokens: 7 }, notes: ['db_password=hunter2'], nested: { apiKey: 'x' } }
  const before = JSON.stringify(source)
  assert.deepEqual(redactValue(source), { usage: { max_tokens: 100, total_tokens: 7 }, notes: ['db_password=[REDACTED]'], nested: { apiKey: '[REDACTED]' } })
  assert.equal(JSON.stringify(source), before)
  const cyclic = {}
  cyclic.self = cyclic
  assert.throws(() => redactValue(cyclic), /cycles/)
})

test('fencedJSON redacts and widens the fence', () => {
  const fenced = fencedJSON({ text: '````', password: 'hunter2' })
  assert.ok(fenced.startsWith('`````json\n'))
  assert.ok(!fenced.includes('hunter2'))
})

test('redactText stays linear on long unbroken keyword runs', () => {
  const inputs = ['token'.repeat(20000), 'x_password'.repeat(10000), 'session.token.auth.'.repeat(3000), ' '.repeat(100000), 'a.'.repeat(50000), 'eyJ-'.repeat(25000), 'v1.'.repeat(33000)]
  for (const input of inputs) {
    const started = performance.now()
    redactText(input)
    const elapsed = performance.now() - started
    assert.ok(elapsed < 500, `${input.slice(0, 12)}... took ${Math.round(elapsed)} ms`)
  }
})
