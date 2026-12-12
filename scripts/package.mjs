import fs from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
const root = path.resolve(import.meta.dirname, '..')
const write = process.argv.includes('--write')
// Directories whose .js files are runtime modules; package.json "files" lists each as <dir>/*.js.
const RUNTIME_DIRS = ['lib', 'lib/host']
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
const cache = path.join(root, '.cache/npm')
const args = ['pack', '--offline', '--ignore-scripts', '--json', '--cache', cache, ...(write ? ['--pack-destination', path.join(root, 'dist')] : ['--dry-run'])]
if (write) await fs.mkdir(path.join(root, 'dist'), { recursive: true })
// npm is distributed as a JS CLI beside Node on Windows. No shell is needed.
const npmCli = process.env.npm_execpath
const result = npmCli
  ? spawnSync(process.execPath, [npmCli, ...args], { cwd: root, encoding: 'utf8' })
  : spawnSync('npm', args, { cwd: root, encoding: 'utf8' })
if (result.error) throw result.error
if (result.status !== 0) throw new Error(`npm pack failed (exit ${result.status})`)
const [report] = JSON.parse(result.stdout)
const paths = new Set(report.files.map(item => item.path))
// Every runtime module on disk must ship: lib/service.js imports all of lib/host/.
const runtime = []
for (const dir of RUNTIME_DIRS) {
  for (const entry of await fs.readdir(path.join(root, dir), { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.js')) runtime.push(`${dir}/${entry.name}`)
  }
}
const required = ['package.json', ...runtime, 'cordis.patch.yml', 'locale/zh.json', 'icon.svg', 'README.md', 'README.en.md', 'TROUBLESHOOTING.md', 'CHANGELOG.md', 'LICENSE']
for (const file of required) if (!paths.has(file)) throw new Error(`Missing package file: ${file}`)
for (const file of paths) if (!/^(?:package\.json|lib\/(?:host\/)?[^/]+\.js|locale\/[^/]+\.json|cordis\.patch\.yml|icon\.svg|README(?:\.en)?\.md|TROUBLESHOOTING\.md|CHANGELOG\.md|LICENSE(?:\.md)?)$/.test(file)) throw new Error(`Unexpected package file: ${file}`)
const output = { name: pkg.name, version: pkg.version, files: paths.size, modules: runtime, packedBytes: report.size, unpackedBytes: report.unpackedSize, integrity: report.integrity, ...(write ? { artifact: report.filename } : { dryRun: true }) }
if (write) await fs.writeFile(path.join(root, 'dist/package-check.json'), `${JSON.stringify(output, null, 2)}\n`)
console.log(JSON.stringify(output, null, 2))
