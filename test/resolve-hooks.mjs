// Test-only doubles by default; opt-in real host resolution uses exact peers.
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
const root = fileURLToPath(new URL('../', import.meta.url))
const fixtures = new Map([
  ['@deepseek-ai/dsh-session-store', 'session.mjs'], ['@deepseek-ai/dsh-session-data', null],
  ['@deepseek-ai/cordis', 'cordis.mjs'], ['@deepseek-ai/dsh-session', 'session.mjs'],
  ['@deepseek-ai/dsh-llm', 'llm.mjs'], ['@deepseek-ai/dsh-tools', 'tools.mjs'],
  ['@deepseek-ai/dsh-typert-protocol', 'typert.mjs'],
  ['@deepseek-ai/dsh-session-projection', 'projection-registry.mjs'],
])
// Exercise the split API in the host lifecycle suite and the legacy one elsewhere.
let splitSession = false
export function initialize(options) { splitSession = options?.splitSession === true }
export async function resolve(specifier, context, next) {
  const fixture = fixtures.get(specifier)
  if (!fixtures.has(specifier)) return next(specifier, context)
  if (process.env.DSH_TEST_REAL_HOST === '1') {
    const modules = process.env.DSH_TEST_HOST_MODULES ?? path.join(root, '_asar_full/dsh/node_modules')
    for (const entry of ['lib/index.js', 'index.js']) {
      const file = path.join(modules, specifier, entry)
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
    }
    throw new Error(`Real DSH test peer missing: ${specifier}; set DSH_TEST_HOST_MODULES`)
  }
  if (splitSession && specifier === '@deepseek-ai/dsh-session') return { url: 'data:text/javascript,export {}', shortCircuit: true }
  if (!splitSession && specifier === '@deepseek-ai/dsh-session-store') throw new Error('Legacy host has no separate session store')
  if (!fixture) throw new Error('Session data is only available on a real host')
  return { url: new URL(`fixtures/host/${fixture}`, import.meta.url).href, shortCircuit: true }
}
