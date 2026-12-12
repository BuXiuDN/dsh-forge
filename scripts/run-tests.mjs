import fs from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
const root = path.resolve(import.meta.dirname, '..')
// Line-coverage gate for `npm run coverage` (node --test-coverage-lines): the
// measured "all files" line coverage after W1-A was 89.59%, rounded down.
// Raise it as tests are added; never lower it to make a change pass.
const COVERAGE_LINES = 89
async function walk(dir) {
  const files = []
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...await walk(file))
    else if (entry.name.endsWith('.test.js')) files.push(file)
  }
  return files
}
const files = (await walk(path.join(root, 'test'))).sort()
if (files.length === 0) throw new Error('No test files found')
const coverage = process.argv.includes('--coverage')
  ? ['--experimental-test-coverage', `--test-coverage-lines=${COVERAGE_LINES}`]
  : []
const result = spawnSync(process.execPath, [...coverage, '--test', ...files], { cwd: root, stdio: 'inherit' })
if (result.error) throw result.error
if (coverage.length > 0 && result.status !== 0) console.error(`Tests failed or line coverage is below ${COVERAGE_LINES}% (see the report above).`)
process.exitCode = result.status ?? 1
