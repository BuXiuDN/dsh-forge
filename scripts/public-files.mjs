import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

// This is a repository policy, not the smaller runtime package manifest.
const documents = ['README.md', 'README.en.md', 'LICENSE', 'CHANGELOG.md', 'TROUBLESHOOTING.md', 'DEVELOPMENT.md']
const fixed = new Set([...documents, '.gitignore', '.cnb.yml', '.github/workflows/ci.yml',
  'package.json', 'cordis.patch.yml', 'icon.svg', 'test/resolve-hooks.mjs',
  'test/bench-artifacts.mjs', 'test/bench-client.mjs'])
const patterns = [
  /^lib\/(?:host\/)?[\w-]+\.js$/,
  /^locale\/[\w-]+\.json$/,
  /^scripts\/[\w-]+\.mjs$/,
  /^test\/(?:scripts\/)?[\w-]+\.test\.js$/,
  /^test\/fixtures\/host\/[\w-]+\.mjs$/,
]

export function checkPublicFiles(files) {
  const unexpected = files.filter(file => !fixed.has(file) && !patterns.some(pattern => pattern.test(file)))
  const missing = documents.filter(file => !files.includes(file))
  if (unexpected.length) throw new Error(`Not for publication: ${unexpected.join(', ')}. See DEVELOPMENT.md.`)
  if (missing.length) throw new Error(`Missing public documents: ${missing.join(', ')}`)
}

export function checkPublicIndex(root) {
  let prefix
  try {
    prefix = execFileSync('git', ['rev-parse', '--show-prefix'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (error) {
    // A source archive can be used without Git or a checkout.
    if (!existsSync(path.join(root, '.git')) && (error.code === 'ENOENT' || error.status === 128)) return false
    throw error
  }
  if (prefix.trim()) return false
  const listing = execFileSync('git', ['ls-files', '--cached', '-z'], { cwd: root, encoding: 'utf8' })
  checkPublicFiles(listing.split('\0').filter(Boolean))
  return true
}
