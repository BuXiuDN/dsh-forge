import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isExcludedDir } from './shared-excludes.mjs'
const root = path.resolve(import.meta.dirname, '..')
const textFiles = /\.(?:[cm]?js|tsx?|jsx|json|jsonl|ndjson|md|txt|log|ya?ml|html|css|toml|env|csv|tsv|py|sh|ps1)$/i
// Exclusions are restricted to deliberately synthetic fixtures, never all docs.
const dummyFixtures = 'test/fixtures/secrets-dummy/'
const patterns = [
  /\bv[12]\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/,
  /(?:dsh-auth|dsh-session)(?:["']?\s*[:=]\s*["']?|\s+)[A-Za-z0-9._~+%/-]{16,}/i,
  /[?&](?:token|access_token|auth_token)=[A-Za-z0-9._~+%/-]{16,}/i,
  /(?:authorization["']?\s*[:=]\s*["']?\s*bearer\s+)[A-Za-z0-9._~+%/-]{20,}/i,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
]
export function findingLines(text) {
  return String(text).split(/\r?\n/).flatMap((line, index) => patterns.some(pattern => pattern.test(line)) ? [index + 1] : [])
}
let checked = 0, hits = 0
async function scan(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (isExcludedDir(entry.name) || entry.isSymbolicLink()) continue
    const file = path.join(dir, entry.name)
    const relative = path.relative(root, file).replaceAll('\\', '/')
    if (relative.startsWith(dummyFixtures)) continue
    if (entry.isDirectory()) { await scan(file); continue }
    if (/^cookies?.*\.txt$/i.test(entry.name)) {
      console.error(`${relative}:1`); hits++; continue
    }
    if (!textFiles.test(entry.name) && !entry.name.startsWith('.env')) continue
    const stat = await fs.stat(file)
    if (stat.size > 32 * 1024 * 1024) throw new Error(`Text file too large to safely scan: ${relative}`)
    const findings = findingLines(await fs.readFile(file, 'utf8'))
    checked++
    for (const line of findings) {
      // Never print matching contents or the secret itself.
      console.error(`${relative}:${line}`)
      hits++
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await scan(root)
  console.log(`Scanned ${checked} text files; ${hits} findings. Findings show paths and line numbers only.`)
  process.exitCode = hits ? 1 : 0
}
