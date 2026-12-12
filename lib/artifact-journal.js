/** Append-only exported events; events.json is a materialized compatibility view. */
import fs from 'node:fs/promises'
import path from 'node:path'
import { atomic, readJSON, safeFile } from './artifact-files.js'
import { redactValue } from './redaction.js'

const cache = new Map()
export const eventKey = event => Number.isSafeInteger(event.seq) ? `${event.type}\0${event.seq}` : JSON.stringify(event)
const signature = stat => stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : ''

export async function loadJournal(target) {
  const file = path.join(target, 'events.ndjson')
  const stat = await safeFile(file)
  const cached = cache.get(file)
  if (cached?.signature === signature(stat)) {
    cache.delete(file); cache.set(file, cached)
    return cached
  }
  let events = []
  if (stat) {
    const source = await fs.readFile(file, 'utf8')
    const lines = source.split('\n')
    let offset = 0
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]
      if (!line && index === lines.length - 1) break
      try {
        const event = JSON.parse(line)
        if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('Invalid event object')
        events.push(event)
      } catch (error) {
        // Only a torn, unterminated final record can be discarded. Complete
        // malformed lines must fail visibly rather than silently losing events.
        if (index !== lines.length - 1) throw new Error('Invalid complete artifact journal record', { cause: error })
        await fs.truncate(file, offset)
        break
      }
      offset += Buffer.byteLength(line) + 1
    }
    if (source && !source.endsWith('\n') && events.length && offset > Buffer.byteLength(source)) await fs.appendFile(file, '\n')
  } else {
    const legacy = await readJSON(path.join(target, 'events.json'), [])
    if (!Array.isArray(legacy)) throw new Error('Invalid artifact event history')
    events = legacy.map(event => redactValue(event))
    await atomic(file, events.map(event => JSON.stringify(event)).join('\n') + (events.length ? '\n' : ''))
  }
  const seen = new Set()
  events = events.filter(event => { const key = eventKey(event); if (seen.has(key)) return false; seen.add(key); return true })
  const journal = { events, seen, signature: signature(await safeFile(file)), processDirty: true }
  cache.delete(file); cache.set(file, journal)
  if (cache.size > 32) cache.delete(cache.keys().next().value)
  return journal
}

export async function appendEvent(target, journal, event) {
  const file = path.join(target, 'events.ndjson')
  const key = eventKey(event)
  if (journal.seen.has(key)) return false
  await safeFile(file)
  try {
    await fs.appendFile(file, `${JSON.stringify(event)}\n`, 'utf8')
    // Resolve only after the event reaches the filesystem's durable boundary.
    const handle = await fs.open(file, 'r+')
    try { await handle.sync() } finally { await handle.close() }
    journal.events.push(event)
    journal.seen.add(key)
    journal.signature = signature(await safeFile(file))
    return true
  } catch (error) { cache.delete(file); throw error }
}

export function invalidateJournal(target) { cache.delete(path.join(target, 'events.ndjson')) }
