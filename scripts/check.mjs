import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { DEFAULTS } from '../lib/store.js'
import { crlfIndexIssues, gitEolListing, lintTree, sourceFiles } from './lint.mjs'
import { checkPublicIndex } from './public-files.mjs'
const root = path.resolve(import.meta.dirname, '..')
console.log(checkPublicIndex(root) ? 'Public file list checked.' : 'No repository index; public file check skipped.')
// Tracked files only (directory walk without git): sibling worktrees under .claude/ are not this branch's code.
const files = await sourceFiles(root)
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', path.join(root, file)], { cwd: root, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Syntax check failed: ${file}\n${result.stderr}`)
}
const count = files.length
const lint = await lintTree(root, files)
const eolListing = gitEolListing(root)
const lintIssues = [...lint.issues, ...(eolListing === null ? [] : crlfIndexIssues(eolListing))]
if (lintIssues.length) throw new Error(`Lint failed:\n${lintIssues.map(item => `${item.file}:${item.line} ${item.rule} ${item.message}`).join('\n')}`)
const readme = await fs.readFile(path.join(root, 'README.md'), 'utf8')
const marker = /<!-- config-defaults:start -->\s*```json\s*([\s\S]*?)```\s*<!-- config-defaults:end -->/.exec(readme)
assert.ok(marker, 'README needs a marked JSON defaults block')
assert.deepEqual(JSON.parse(marker[1]), JSON.parse(JSON.stringify(DEFAULTS)), 'README defaults must match lib/store.js')
const rows = new Map([...readme.matchAll(/^\| `([^`]+)` \| `([^`]+)` \|/gm)].map(match => [match[1], match[2]]))
for (const [key, value] of Object.entries(DEFAULTS)) {
  const expected = typeof value === 'object' ? JSON.stringify(value) : String(value)
  assert.equal(rows.get(key), expected, `README configuration table default: ${key}`)
}
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
// Every directory holding runtime modules (lib/, lib/host/) must ship through package.json "files".
const runtimeDirs = new Set(files.filter(file => file.startsWith('lib/') && file.endsWith('.js')).map(file => path.posix.dirname(file)))
for (const dir of runtimeDirs) assert.ok(pkg.files?.includes(`${dir}/*.js`), `package.json files must include ${dir}/*.js`)
const protocol = await fs.readFile(path.join(root, 'lib/typert-spec.js'), 'utf8')
assert.ok(protocol.includes(`export const VERSION = '${pkg.version}'`), 'Protocol VERSION must match package version')
// DSH runtime packages ship in lockstep with the desktop host, so their peer range must equal engines.dsh.
const dshPeers = Object.entries(pkg.peerDependencies ?? {}).filter(([name]) => name.startsWith('@deepseek-ai/dsh-'))
assert.ok(dshPeers.length > 0, 'package.json needs @deepseek-ai/dsh-* peerDependencies')
const dshRange = pkg.engines?.dsh
assert.ok(typeof dshRange === 'string' && dshRange.trim() !== '', 'package.json needs a DSH engine range')
for (const [name, range] of dshPeers) assert.equal(range, dshRange, `peerDependencies ${name} must match engines.dsh`)
const readmeEn = await fs.readFile(path.join(root, 'README.en.md'), 'utf8')
for (const range of dshRange.split(' || ')) {
  assert.ok(readme.includes(`\`${range}\``), `README.md must document DSH range ${range}`)
  assert.ok(readmeEn.includes(`\`${range}\``), `README.en.md must document DSH range ${range}`)
}
console.log(`Checked ${count} JavaScript files, lint (${lint.files} files${eolListing === null ? ', no git index' : ''}), README defaults, package/protocol version and documented DSH ranges.`)
