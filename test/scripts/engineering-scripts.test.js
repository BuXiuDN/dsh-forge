import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { checkPublicFiles, checkPublicIndex } from '../../scripts/public-files.mjs'
import { EXCLUDED_DIRS, isExcludedDir } from '../../scripts/shared-excludes.mjs'
import { crlfIndexIssues, gitEolListing, lintText, lintTree, sourceFiles, trackedSourceFiles } from '../../scripts/lint.mjs'
const root = path.resolve(import.meta.dirname, '../..')
const read = file => fs.readFile(path.join(root, file), 'utf8')
const rules = issues => issues.map(item => `${item.line}:${item.rule}`)

test('syntax check and secret scan share one exclude list of never-committed directories', async () => {
  // check.mjs walks through lint.mjs (sourceFiles), which applies the same shared list.
  assert.match(await read('scripts/check.mjs'), /sourceFiles/)
  for (const script of ['scripts/lint.mjs', 'scripts/scan-secrets.mjs']) {
    const source = await read(script)
    assert.match(source, /from '\.\/shared-excludes\.mjs'/, script)
    assert.doesNotMatch(source, /new Set\(\['node_modules'/, `${script} must not keep a private exclude list`)
  }
  const ignored = (await read('.gitignore')).split(/\r?\n/).map(line => line.replace(/^\//, '').replace(/\/$/, ''))
  for (const name of EXCLUDED_DIRS) if (name !== '.git') assert.ok(ignored.includes(name), `${name} must be gitignored`)
  assert.equal(isExcludedDir('node_modules'), true)
  assert.equal(isExcludedDir('lib'), false)
  assert.throws(() => { EXCLUDED_DIRS.push('lib') })
})

test('lint flags trailing whitespace, debugger and unprefixed console output in lib', () => {
  const text = ['const a = 1 ', 'debugger', "console.log('[forge-mode] ready')", "console.warn('oops')", 'console.info(value)', 'export { a }'].join('\n')
  assert.deepEqual(rules(lintText('lib/x.js', text)), ['1:no-trailing-spaces', '2:no-debugger', '4:console-prefix', '5:console-prefix'])
  assert.deepEqual(rules(lintText('test/x.js', "console.log('free form')\n")), [])
  assert.deepEqual(rules(lintText('lib\\x.js', 'console.info(`[forge-mode] v${1}`)\r\n')), [])
})

test('lint detects unused default, named, aliased and namespace imports', () => {
  const text = [
    "import fs from 'node:fs'",
    "import * as os from 'node:os'",
    'import {',
    '  used,',
    '  unused,',
    '  original as alias,',
    "} from './a.js'",
    "import dflt, { spreadOnly } from './b.js'",
    "import './side-effect.js'",
    'export const value = [used(), ...spreadOnly, x.fs, x.os]',
  ].join('\n')
  const unused = lintText('lib/a.js', text).map(item => item.message)
  assert.deepEqual(unused, ['unused import: fs', 'unused import: os', 'unused import: unused', 'unused import: alias', 'unused import: dflt'])
  assert.equal(lintText('lib/b.js', "import $q from 'q'\nexport default $q\n").length, 0)
})

test('CRLF is checked on the git index, not on autocrlf working copies', () => {
  const listing = [
    'i/lf    w/crlf  attr/                 \tlib/ok.js',
    'i/crlf  w/crlf  attr/                 \tlib/bad.js',
    'i/mixed w/mixed attr/                 \tscripts/mixed.mjs',
    'i/crlf  w/crlf  attr/                 \tdocs/notes.md',
    '',
  ].join('\n')
  assert.deepEqual(crlfIndexIssues(listing).map(item => `${item.file}:${item.rule}`), ['lib/bad.js:no-crlf', 'scripts/mixed.mjs:no-crlf'])
  // `-z` output: NUL-separated records with unquoted non-ASCII paths.
  const nul = ['i/crlf  w/crlf  attr/                 \tlib/中文.js', 'i/lf    w/lf    attr/                 \tlib/ok.js', ''].join('\0')
  assert.deepEqual(crlfIndexIssues(nul).map(item => item.file), ['lib/中文.js'])
})

const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' })
test('lint and syntax check cover tracked files only, so sibling worktrees and scratch files do not fail the branch', async t => {
  if (git(os.tmpdir(), '--version').status !== 0) return t.skip('git unavailable')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forge-lint-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  await fs.mkdir(path.join(dir, 'lib'))
  await fs.mkdir(path.join(dir, '.claude/worktrees/other/lib'), { recursive: true })
  await fs.writeFile(path.join(dir, 'lib/ok.js'), 'export const ok = 1\n')
  await fs.writeFile(path.join(dir, 'lib/gone.js'), 'export const gone = 1\n')
  await fs.writeFile(path.join(dir, '.claude/worktrees/other/lib/wip.js'), 'const wip = 1 \n')
  await fs.writeFile(path.join(dir, 'scratch.cjs'), 'debugger\n')
  assert.equal(git(dir, 'init', '-q').status, 0)
  assert.equal(git(dir, 'add', 'lib').status, 0)
  await fs.rm(path.join(dir, 'lib/gone.js'))
  assert.deepEqual(await trackedSourceFiles(dir), ['lib/ok.js'])
  assert.deepEqual(await lintTree(dir), { files: 1, issues: [] })
  // A subdirectory is not a work-tree top, so it falls back to the directory walk.
  assert.equal(await trackedSourceFiles(path.join(dir, 'lib')), null)
})

test('lint falls back to a directory walk outside git and still honours shared excludes', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forge-lint-walk-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  await fs.mkdir(path.join(dir, 'lib'))
  await fs.mkdir(path.join(dir, 'node_modules'))
  await fs.writeFile(path.join(dir, 'lib/bad.js'), 'const a = 1 \n')
  await fs.writeFile(path.join(dir, 'node_modules/dep.js'), 'debugger\n')
  if (await trackedSourceFiles(dir) !== null) return t.skip('temporary directory is inside a git work tree')
  assert.deepEqual(await sourceFiles(dir), ['lib/bad.js'])
  assert.deepEqual(rules((await lintTree(dir)).issues), ['1:no-trailing-spaces'])
})

test('repository passes its own lint', async () => {
  const result = await lintTree(root)
  assert.ok(result.files > 0)
  assert.deepEqual(result.issues, [])
  const listing = gitEolListing(root)
  if (listing !== null) assert.deepEqual(crlfIndexIssues(listing), [])
})

test('DSH host and its runtime peers declare the bounded 0.2, 0.3 and 0.4 ranges', async () => {
  const pkg = JSON.parse(await read('package.json'))
  assert.deepEqual(pkg.engines.dsh.split(' || '), ['>=0.2.2-rc.5 <0.3.0-0', '>=0.3.0-rc.1 <0.4.0-0', '>=0.4.0-rc.1 <0.5.0-0'])
  for (const name of ['session', 'session-store', 'llm', 'tools', 'typert-protocol']) {
    assert.equal(pkg.peerDependencies[`@deepseek-ai/dsh-${name}`], pkg.engines.dsh)
  }
  assert.equal(pkg.peerDependencies['@deepseek-ai/cordis'], '~4.1.0 || ~4.2.0 || ~4.3.0')
  assert.equal(pkg.peerDependenciesMeta['@deepseek-ai/dsh-session-store'].optional, true)
})

const publicDocs = ['README.md', 'README.en.md', 'LICENSE', 'CHANGELOG.md', 'TROUBLESHOOTING.md', 'DEVELOPMENT.md']
const localFiles = ['docs/acceptance/notes.md', 'docs/repairs/baseline.js', 'docs/incidents/tool.mjs',
  'docs/optimization/screenshots/demo.png', 'docs/validation.md', 'AGENTS.md', 'CLAUDE.md',
  'notes.md', '.local/report.json', 'test/screen.png', 'dist/package.tgz', '.env', 'client.log']

test('publication policy rejects private material and requires the public documents', () => {
  checkPublicFiles([...publicDocs, 'lib/host/models.js', 'test/fixtures/host/session.mjs'])
  for (const file of [...localFiles, 'scripts/scratch.json', 'test/fixtures/session.json']) {
    assert.throws(() => checkPublicFiles([...publicDocs, file]), /Not for publication/)
  }
  assert.throws(() => checkPublicFiles(publicDocs.slice(1)), /Missing public documents/)
})

test('local files are ignored and forcing them into the index fails the publication check', async t => {
  if (git(os.tmpdir(), '--version').status !== 0) return t.skip('git unavailable')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forge-index-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  assert.equal(git(dir, 'init', '-q').status, 0)
  await fs.copyFile(path.join(root, '.gitignore'), path.join(dir, '.gitignore'))
  for (const file of localFiles) assert.equal(git(dir, 'check-ignore', '-q', '--', file).status, 0, file)
  for (const file of [...publicDocs, 'notes.md']) await fs.writeFile(path.join(dir, file), 'example')
  assert.equal(git(dir, 'add', '--', ...publicDocs).status, 0)
  assert.equal(checkPublicIndex(dir), true)
  assert.equal(git(dir, 'add', '-f', '--', 'notes.md').status, 0)
  assert.throws(() => checkPublicIndex(dir), /Not for publication: notes.md/)
})

test('relative documentation links resolve without local notes or developer files in the package', async () => {
  const shipped = new Set(JSON.parse(await read('package.json')).files)
  for (const file of publicDocs) {
    for (const [, target] of (await read(file)).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/i.test(target)) continue
      const relative = path.posix.normalize(target)
      assert.ok(publicDocs.includes(relative), file + ' links outside public documents: ' + target)
      if (shipped.has(file)) assert.ok(shipped.has(relative), file + ' links outside the package: ' + target)
    }
  }
})

test('local incident tooling is not included in the package', async () => {
  await assert.rejects(fs.access(path.join(root, 'scripts/revoke-leaked-browser-sessions.mjs')), { code: 'ENOENT' })
  const pkg = await read('package.json')
  assert.doesNotMatch(pkg, /revoke-leaked|docs\/(?:acceptance|repairs|incidents)/)
})

test('GitHub CI runs a two-OS matrix with each validation step once and uploads the tgz', async () => {
  const ci = await read('.github/workflows/ci.yml')
  assert.match(ci, /os: \[ubuntu-latest, windows-latest\]/)
  const runs = [...ci.matchAll(/^\s*- run: (.+)$/gm)].map(match => match[1].trim())
  assert.deepEqual(runs, ['npm run check', 'npm run scan-secrets', 'npm run coverage', 'npm run package-check -- --write'])
  assert.match(ci, /actions\/upload-artifact@v4/)
  assert.match(ci, /path: dist\/\*\.tgz/)
  assert.match(ci, /- uses: actions\/upload-artifact@v4\r?\n\s+if: matrix\.os == 'ubuntu-latest'/, 'tgz upload stays limited to ubuntu')
  assert.match(ci, /defaults:\r?\n\s+run:\r?\n(?:\s+#.*\r?\n)*\s+shell: bash/, 'both OSes run steps under bash')
})

test('.cnb.yml defines the ci pipeline once and reuses it through a YAML anchor', async () => {
  const cnb = await read('.cnb.yml')
  assert.equal([...cnb.matchAll(/^\s+name: ci\s*$/gm)].length, 1)
  assert.equal([...cnb.matchAll(/- &ci-pipeline\s*$/gm)].length, 1)
  assert.equal([...cnb.matchAll(/- \*ci-pipeline\s*$/gm)].length, 1)
  assert.ok(cnb.indexOf('&ci-pipeline') < cnb.indexOf('*ci-pipeline'), 'anchor must precede alias')
})
