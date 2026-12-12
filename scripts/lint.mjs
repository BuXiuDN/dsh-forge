// Minimal zero-dependency lint. Rules are deliberately few and must stay green on main.
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { isExcludedDir } from './shared-excludes.mjs'
export const SOURCE_FILES = /\.(?:js|mjs|cjs)$/
// Runtime code logs only through the documented `[forge-mode]` prefix.
const CONSOLE_PREFIX = '[forge-mode]'
const importPattern = /^[ \t]*import\s+(?!type\b)([\w$]+\s*,?\s*)?(\*\s+as\s+[\w$]+|\{[^}]*\})?\s*from\s*(['"])[^'"]+\3/gm

function lineAt(text, index) {
  let line = 1
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

function importedNames(defaultPart, namedPart) {
  const names = []
  if (defaultPart) names.push(defaultPart.replace(/[\s,]/g, ''))
  if (!namedPart) return names
  if (namedPart.startsWith('*')) return [...names, namedPart.split(/\s+as\s+/)[1].trim()]
  for (const item of namedPart.slice(1, -1).split(',')) {
    const spec = item.trim()
    if (!spec) continue
    const alias = spec.split(/\s+as\s+/)
    names.push(alias[alias.length - 1].trim())
  }
  return names
}

function escapeRegExp(value) {
  return value.replace(/[$]/g, '\\$&')
}

export function lintText(relative, text) {
  const file = relative.replaceAll('\\', '/')
  const issues = []
  const report = (line, rule, message) => issues.push({ file, line, rule, message })
  const lines = text.split(/\r?\n/)
  lines.forEach((line, index) => {
    if (/[ \t]+$/.test(line)) report(index + 1, 'no-trailing-spaces', 'trailing whitespace')
    if (/^\s*debugger\b/.test(line)) report(index + 1, 'no-debugger', 'debugger statement')
  })
  if (file.startsWith('lib/')) {
    for (const match of text.matchAll(/\bconsole\.(?:log|info|warn|error|debug)\(\s*(['"`])?/g)) {
      const start = match.index + match[0].length
      if (!match[1] || !text.startsWith(CONSOLE_PREFIX, start)) {
        report(lineAt(text, match.index), 'console-prefix', `console output in lib/ must start with ${CONSOLE_PREFIX}`)
      }
    }
  }
  for (const match of text.matchAll(importPattern)) {
    const rest = text.slice(0, match.index) + text.slice(match.index + match[0].length)
    for (const name of importedNames(match[1], match[2])) {
      if (!new RegExp(`(?<![\\w$])(?<![^.]\\.)${escapeRegExp(name)}(?![\\w$])`).test(rest)) {
        report(lineAt(text, match.index), 'no-unused-imports', `unused import: ${name}`)
      }
    }
  }
  return issues
}

// Line endings are checked on the git index, not the working tree: core.autocrlf=true
// checkouts on Windows legitimately hold CRLF copies of LF blobs.
// `git ls-files --eol -z` records look like `i/lf    w/crlf  attr/                 \tlib/a.js`,
// NUL-separated so non-ASCII paths are not quoted by core.quotePath.
export function crlfIndexIssues(eolListing) {
  const issues = []
  for (const row of String(eolListing).split(/[\0\n]/)) {
    const tab = row.indexOf('\t')
    if (tab < 0) continue
    const file = row.slice(tab + 1)
    const index = row.slice(0, tab).trim().split(/\s+/)[0]
    if (SOURCE_FILES.test(file) && /^i\/(?:crlf|mixed)$/.test(index)) {
      issues.push({ file, line: 1, rule: 'no-crlf', message: `committed with ${index.slice(2)} line endings; use LF` })
    }
  }
  return issues
}

export function gitEolListing(root) {
  const result = spawnSync('git', ['ls-files', '--eol', '-z'], { cwd: root, encoding: 'utf8' })
  // Outside a git checkout (e.g. an unpacked tarball) there is no index to check.
  if (result.error || result.status !== 0) return null
  return result.stdout
}

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  return result.error || result.status !== 0 ? null : result.stdout
}

/**
 * Tracked JavaScript files under root, or null when root is not the top of a git work tree.
 * Linting only tracked files keeps sibling worktrees under .claude/ and untracked scratch
 * scripts from failing this branch's check.
 */
export async function trackedSourceFiles(root) {
  if (git(root, ['rev-parse', '--show-prefix'])?.trim() !== '') return null
  const listing = git(root, ['ls-files', '--cached', '-z'])
  if (listing === null) return null
  const files = []
  for (const file of new Set(listing.split('\0'))) {
    if (!SOURCE_FILES.test(file) || file.split('/').some(isExcludedDir)) continue
    // A tracked file deleted in the working tree has nothing to check.
    if (await fs.access(path.join(root, file)).then(() => true, () => false)) files.push(file)
  }
  return files.sort()
}

/** Directory walk fallback for checkouts without a git index (e.g. an unpacked tarball). */
export async function walkSourceFiles(root, dir = root) {
  const files = []
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (isExcludedDir(entry.name) || entry.isSymbolicLink()) continue
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...await walkSourceFiles(root, file))
    else if (SOURCE_FILES.test(entry.name)) files.push(path.relative(root, file).replaceAll('\\', '/'))
  }
  return files
}

export async function sourceFiles(root) {
  return await trackedSourceFiles(root) ?? await walkSourceFiles(root)
}

export async function lintTree(root, files) {
  const list = files ?? await sourceFiles(root)
  const issues = []
  for (const file of list) issues.push(...lintText(file, await fs.readFile(path.join(root, file), 'utf8')))
  return { files: list.length, issues }
}
