/** Filesystem guards and crash-recoverable process locks for artifact exports. */
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID, createHash } from 'node:crypto'

export async function safeFile(file) {
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Artifact file must be a regular file')
    return stat
  } catch (error) { if (error.code !== 'ENOENT') throw error; return null }
}
export async function directory(parent, name) {
  const target = path.join(parent, name)
  try { await fs.mkdir(target) } catch (error) { if (error.code !== 'EEXIST') throw error }
  const stat = await fs.lstat(target)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Artifact directory must not be a symlink: ${name}`)
  return target
}
export async function atomic(file, value, skipUnchanged = false) {
  await safeFile(file)
  if (skipUnchanged) {
    try { if (await fs.readFile(file, 'utf8') === value) return } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, value, { encoding: 'utf8', flag: 'wx' })
    await fs.rename(temporary, file)
  } finally { await fs.unlink(temporary).catch(() => {}) }
}
export async function readJSON(file, fallback) {
  await safeFile(file)
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch (error) { if (error.code === 'ENOENT') return fallback; throw error }
}

export async function acquireLock(target) {
  const lock = path.join(target, '.write-lock')
  const ownerFile = path.join(lock, 'owner.json')
  const owner = { pid: process.pid, startedAt: Date.now(), hostname: os.hostname(), token: randomUUID() }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await fs.mkdir(lock)
      try { await fs.writeFile(ownerFile, `${JSON.stringify(owner)}\n`, { flag: 'wx' }) } catch (error) {
        await fs.rmdir(lock).catch(() => {})
        throw error
      }
      return async () => {
        // Never remove a lock whose identity changed after acquisition.
        const current = await readJSON(ownerFile, null)
        if (current?.token !== owner.token) throw new Error('Artifact lock ownership changed during write')
        await fs.unlink(ownerFile)
        try { await fs.rmdir(lock) } catch (error) {
          // Retain a verifiable owner if removing the now-empty directory fails.
          await fs.writeFile(ownerFile, `${JSON.stringify(owner)}\n`, { flag: 'wx' }).catch(() => {})
          throw error
        }
      }
    } catch (error) {
      if (error.code !== 'EEXIST' || attempt !== 0) throw error
      const stat = await fs.lstat(lock)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Artifact lock must be a regular directory')
      const prior = await readJSON(ownerFile, null)
      if (!prior || prior.hostname !== os.hostname() || !Number.isSafeInteger(prior.pid) || prior.pid <= 0 || typeof prior.token !== 'string' || !prior.token) throw new Error(`Run artifacts are locked; owner cannot be verified: ${lock}`)
      try { process.kill(prior.pid, 0); throw new Error(`Run artifacts are locked by active process ${prior.pid}`) } catch (failure) {
        if (failure.code !== 'ESRCH') throw failure
      }
      const current = await readJSON(ownerFile, null)
      if (current?.token !== prior.token) throw new Error('Artifact lock changed during recovery')
      // A stable nonempty tombstone is intentional. Two competing recoverers
      // cannot both rename a replacement live lock into the same destination.
      // Preserve the tiny owner record for diagnostics rather than TTL stealing.
      const identity = createHash('sha256').update(prior.token).digest('hex').slice(0, 24)
      await fs.rename(lock, path.join(target, `.recovered-lock-${identity}`))
    }
  }
  throw new Error('Unable to acquire artifact lock')
}
