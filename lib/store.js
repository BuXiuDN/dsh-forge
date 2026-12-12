/**
 * `$DSH_HOME/storages/dsh-forge/config.json` with the same atomic-write and
 * corrupted-file fallback shape proven by `@kfz/dsh-desktop-notify`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { memoryRoute, normalizeMemory, normalizePresets, PRESET_KEYS } from './memory.js'
import { normalizeTemplateName, templateFromConfirmedPlan } from './templates.js'

export const CONFIG_VERSION = 2

export const DEFAULTS = Object.freeze({
  version: CONFIG_VERSION,
  enabled: true,
  provider: 'spawn',
  maxParallel: 4,
  maxStages: 12,
  maxRetries: 2,
  autoRetry: true,
  gateOnFailedChecks: false,
  planIdleMinutes: 60,
  artifacts: Object.freeze({ enabled: false, dir: 'docs/forge-runs' }),
  // UX-2.3: remembered stage choices and the three preset routes.
  memory: Object.freeze({ stages: [], roles: {} }),
  presets: Object.freeze({ economy: null, balanced: null, quality: null }),
})

export function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) return path.resolve(fromEnv)
  return path.join(os.homedir(), '.dsh')
}

function clampInt(value, min, max, fallback) {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** Normalize an arbitrary object into a complete config. */
export function normalizeConfig(input) {
  const source = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  return {
    version: CONFIG_VERSION,
    enabled: typeof source.enabled === 'boolean' ? source.enabled : DEFAULTS.enabled,
    provider: source.provider === 'fork' ? 'fork' : 'spawn',
    maxParallel: clampInt(source.maxParallel, 1, 8, DEFAULTS.maxParallel),
    maxStages: clampInt(source.maxStages, 2, 12, DEFAULTS.maxStages),
    maxRetries: clampInt(source.maxRetries, 0, 5, DEFAULTS.maxRetries),
    autoRetry: typeof source.autoRetry === 'boolean' ? source.autoRetry : DEFAULTS.autoRetry,
    gateOnFailedChecks: typeof source.gateOnFailedChecks === 'boolean' ? source.gateOnFailedChecks : DEFAULTS.gateOnFailedChecks,
    planIdleMinutes: clampInt(source.planIdleMinutes, 5, 1440, DEFAULTS.planIdleMinutes),
    artifacts: {
      enabled: source.artifacts?.enabled === true,
      dir: validArtifactDir(source.artifacts?.dir) ? source.artifacts.dir.replace(/\\/g, '/') : DEFAULTS.artifacts.dir,
    },
    memory: normalizeMemory(source.memory),
    presets: normalizePresets(source.presets),
  }
}

/** The public subset sent to the Client. */
export function publicConfig(config, extra = {}) {
  return {
    version: config.version,
    enabled: config.enabled,
    provider: config.provider,
    maxParallel: config.maxParallel,
    maxStages: config.maxStages,
    maxRetries: config.maxRetries,
    autoRetry: config.autoRetry,
    gateOnFailedChecks: config.gateOnFailedChecks,
    planIdleMinutes: config.planIdleMinutes,
    artifacts: { ...config.artifacts },
    presets: normalizePresets(config.presets),
    ...extra,
  }
}

/** Open (or create) the config store. `initial` is the bundle-patch config. */
export function validArtifactDir(value) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length < 240
    && !path.posix.isAbsolute(value) && !path.win32.isAbsolute(value)
    && !/[\x00-\x1f:*?"<>|]/.test(value) && !value.split(/[\\/]/).some(part => part === '..' || part === '' || part === '.'
      || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))
}

export function openConfig(initial, options = {}) {
  const io = options.fs ?? fs
  const dir = path.join(options.home ?? resolveDshHome(), 'storages', 'dsh-forge')
  const file = path.join(dir, 'config.json')
  let config = normalizeConfig(initial)
  let warning = null
  let writeError = null
  let blocked = false
  let exists = false

  try {
    exists = io.existsSync(file)
    if (exists) {
      const raw = io.readFileSync(file, 'utf8')
      let loaded
      try {
        loaded = JSON.parse(raw)
        if (loaded === null || typeof loaded !== 'object' || Array.isArray(loaded)) throw new Error('Expected a config object')
      } catch (failure) {
        const quarantine = `${file}.corrupt-${Date.now()}-${randomBytes(6).toString('hex')}`
        // A failed quarantine must never turn into an overwrite of the only copy.
        io.renameSync(file, quarantine)
        warning = `Invalid JSON/config object preserved at ${quarantine}`
      }
      if (loaded && !warning) {
        if (loaded.version !== undefined && loaded.version !== 1 && loaded.version !== CONFIG_VERSION) throw new Error('Unsupported config version; use a compatible plugin')
        const savedVersion = loaded.version ?? 1
        const migrated = { ...config, ...loaded }
        if (savedVersion === 1) {
          migrated.artifacts = { ...(loaded.artifacts && typeof loaded.artifacts === 'object' ? loaded.artifacts : {}), enabled: false }
        }
        config = normalizeConfig(migrated)
      }
    }
  } catch (failure) {
    warning = `Config read/recovery failed; original will not be overwritten: ${String(failure instanceof Error ? failure.message : failure)}`
    blocked = true
  }

  let timer = null
  let closed = false
  let dirty = false
  let retries = 0

  const writeNow = () => {
    if (closed || !dirty) return !writeError
    if (blocked) return false
    let tmp
    try {
      io.mkdirSync(dir, { recursive: true })
      tmp = `${file}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
      io.writeFileSync(tmp, JSON.stringify(config, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      io.renameSync(tmp, file)
      writeError = null
      dirty = false
      retries = 0
      return true
    } catch (failure) {
      writeError = `Config write failed (changes not saved): ${String(failure instanceof Error ? failure.message : failure)}`
      options.onError?.(writeError)
      return false
    } finally {
      if (tmp) { try { io.unlinkSync(tmp) } catch (failure) { if (failure.code !== 'ENOENT') options.onError?.('Config temporary file cleanup failed') } }
    }
  }

  const schedule = () => {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      if (!writeNow() && !blocked && retries++ < 2) schedule()
    }, options.debounceMs ?? 150)
    timer.unref?.()
  }

  return {
    file,
    exists,
    get: () => config,
    getError: () => [warning, writeError].filter(Boolean).join('\n') || null,
    update(patch) {
      if (closed) throw new Error('Config store is closed')
      if (blocked) throw new Error(warning)
      const next = patch !== null && typeof patch === 'object' && !Array.isArray(patch) ? patch : {}
      if (next.artifacts?.dir !== undefined && !validArtifactDir(next.artifacts.dir)) throw new Error('Artifact directory must be a relative path inside the workspace')
      if (next.gateOnFailedChecks !== undefined && typeof next.gateOnFailedChecks !== 'boolean') throw new Error('gateOnFailedChecks must be true or false')
      if (next.presets !== undefined) {
        if (next.presets === null || typeof next.presets !== 'object' || Array.isArray(next.presets)) throw new Error('presets must be an object')
        for (const key of PRESET_KEYS) {
          const value = next.presets[key]
          if (value !== undefined && value !== null && memoryRoute(value) === null) throw new Error(`presets.${key} must be a route or null`)
        }
      }
      config = normalizeConfig({
        ...config,
        ...next,
        artifacts: { ...config.artifacts, ...next.artifacts },
        ...(next.presets === undefined ? {} : { presets: { ...config.presets, ...next.presets } }),
      })
      dirty = true
      retries = 0
      schedule()
      return config
    },
    reset() {
      if (closed || blocked) throw new Error(warning ?? 'Config store is closed')
      config = normalizeConfig({})
      dirty = true
      retries = 0
      schedule()
      return config
    },
    close() {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      const ok = writeNow()
      closed = true
      return ok
    },
    flush: writeNow,
  }
}

const TEMPLATE_STORE_VERSION = 1
export const MAX_TEMPLATES = 32
export const MAX_TEMPLATE_STORE_BYTES = 4 * 1024 * 1024

function readTemplateRecords(io, file) {
  let fd
  try {
    fd = io.openSync(file, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  let raw
  try {
    const stat = io.fstatSync(fd)
    if (!stat.isFile()) throw new Error('Template store must be a regular file')
    const { size } = stat
    if (size > MAX_TEMPLATE_STORE_BYTES) throw new Error('Template store exceeds the byte limit')
    const data = Buffer.alloc(size + 1)
    let offset = 0
    while (offset < data.length) {
      const count = io.readSync(fd, data, offset, data.length - offset, null)
      if (count === 0) break
      offset += count
    }
    if (offset !== size) throw new Error('Template store changed while reading')
    raw = data.toString('utf8', 0, offset)
  } finally {
    io.closeSync(fd)
  }

  let snapshot
  try { snapshot = JSON.parse(raw) } catch { throw new Error('Invalid template store JSON') }
  if (snapshot?.version !== TEMPLATE_STORE_VERSION) throw new Error('Unsupported template store version')
  if (!Array.isArray(snapshot.templates) || snapshot.templates.length > MAX_TEMPLATES) throw new Error('Invalid template store records')
  const names = new Set()
  return snapshot.templates.map(record => {
    const name = normalizeTemplateName(record?.name)
    if (names.has(name)) throw new Error('Duplicate name in template store')
    names.add(name)
    return { name, ...templateFromConfirmedPlan(record) }
  })
}

/** Local Host store, separate from config/reset and from workspace artifacts. */
export function openTemplateStore(options = {}) {
  const io = options.fs ?? fs
  const dir = path.join(options.home ?? resolveDshHome(), 'storages', 'dsh-forge')
  const file = path.join(dir, 'templates.json')
  const read = () => readTemplateRecords(io, file)
  // Read the latest snapshot for each operation. Writes are synchronous and
  // the service is expected to be the sole writer for its DSH home.
  const write = templates => {
    const json = JSON.stringify({ version: TEMPLATE_STORE_VERSION, templates })
    if (Buffer.byteLength(json, 'utf8') > MAX_TEMPLATE_STORE_BYTES) throw new Error('Template store byte limit reached')
    io.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = `${file}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
    const fd = io.openSync(tmp, 'wx', 0o600)
    let renamed = false
    try {
      try {
        io.writeFileSync(fd, json, 'utf8')
        io.fsyncSync(fd)
      } finally {
        io.closeSync(fd)
      }
      io.renameSync(tmp, file)
      renamed = true
    } finally {
      if (!renamed) { try { io.unlinkSync(tmp) } catch { /* preserve the original write error */ } }
    }
  }

  return {
    file,
    list: () => read().map(({ name }) => name),
    get(name) {
      const key = normalizeTemplateName(name)
      return read().find(record => record.name === key) ?? null
    },
    save(name, confirmed, options) {
      const key = normalizeTemplateName(name, options)
      const templates = read()
      if (templates.some(record => record.name === key)) throw new Error('Template name already exists')
      if (templates.length >= MAX_TEMPLATES) throw new Error('Template store is full')
      const record = { name: key, ...templateFromConfirmedPlan(confirmed, options) }
      write([...templates, record])
      return record
    },
    remove(name) {
      const key = normalizeTemplateName(name)
      const templates = read()
      const remaining = templates.filter(record => record.name !== key)
      if (remaining.length === templates.length) return false
      write(remaining)
      return true
    },
  }
}
