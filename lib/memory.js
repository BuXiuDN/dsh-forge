/**
 * Cross-plan memory for stage model choices and edited acceptance (UX-2.3).
 *
 * The Host stores this in the plugin config: on confirmation, the chosen
 * route per stage (by id and title) and per stage role, plus the acceptance
 * the user confirmed. A later plan exposes the match in its view so the
 * Client can prefill it. Pure helpers only; `store.js` normalizes untrusted
 * config through this module.
 */

export const MEMORY_STAGES = 100
export const MEMORY_ROLES = 50
export const PRESET_KEYS = Object.freeze(['economy', 'balanced', 'quality'])
const MAX_ACCEPTANCE = 30
const MAX_ITEM = 1000
const MAX_TITLE = 200
const MAX_ID = 64
const MAX_ROUTE_PART = 200

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' ? value.trim() : '')
const clamp = (value, max) => {
  const string = text(value)
  return string.length <= max ? string : `${string.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

/** Normalize one remembered route; malformed routes are dropped (null). */
export function memoryRoute(value) {
  if (!isObject(value)) return null
  const provider = clamp(value.provider, MAX_ROUTE_PART)
  const model = clamp(value.model, MAX_ROUTE_PART)
  if (provider === '' || model === '') return null
  const effort = clamp(value.reasoningEffort, MAX_ROUTE_PART)
  return { provider, model, ...(effort === '' ? {} : { reasoningEffort: effort }) }
}

/** Normalize the three configurable preset routes (省钱 / 均衡 / 质量). */
export function normalizePresets(value) {
  const source = isObject(value) ? value : {}
  return Object.fromEntries(PRESET_KEYS.map(key => [key, memoryRoute(source[key])]))
}

function acceptanceOf(value) {
  return (Array.isArray(value) ? value : [])
    .map(item => clamp(item, MAX_ITEM))
    .filter(item => item !== '')
    .slice(0, MAX_ACCEPTANCE)
}

function stageEntry(value) {
  if (!isObject(value)) return null
  const id = clamp(value.id, MAX_ID)
  const title = clamp(value.title, MAX_TITLE)
  if (id === '' && title === '') return null
  const route = memoryRoute(value.route)
  const acceptance = acceptanceOf(value.acceptance)
  return {
    ...(id === '' ? {} : { id }),
    ...(title === '' ? {} : { title }),
    ...(route === null ? {} : { route }),
    acceptance,
    at: Number.isSafeInteger(value.at) && value.at >= 0 ? value.at : 0,
  }
}

/** Normalize the persisted memory object; entries are newest first. */
export function normalizeMemory(value) {
  const source = isObject(value) ? value : {}
  const stages = (Array.isArray(source.stages) ? source.stages : [])
    .map(stageEntry)
    .filter(entry => entry !== null)
    .sort((a, b) => b.at - a.at)
    .slice(0, MEMORY_STAGES)
  const roles = {}
  for (const [name, entry] of Object.entries(isObject(source.roles) ? source.roles : {})) {
    const role = clamp(name, 50)
    const route = memoryRoute(entry?.route ?? entry)
    if (role === '' || route === null) continue
    roles[role] = { route, at: Number.isSafeInteger(entry?.at) && entry.at >= 0 ? entry.at : 0 }
  }
  const keptRoles = Object.fromEntries(Object.entries(roles)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MEMORY_ROLES))
  return { stages, roles: keptRoles }
}

/** The per-stage entry a new plan stage should inherit, newest match first. */
export function lookupMemory(memory, stage, roleRoutes = {}) {
  const normalized = normalizeMemory(memory)
  const id = text(stage?.id)
  const title = text(stage?.title)
  const role = text(stage?.role)
  const byId = id === '' ? undefined : normalized.stages.find(entry => entry.id === id)
  const byTitle = title === '' ? undefined : normalized.stages.find(entry => entry.title === title)
  const match = byId ?? byTitle
  if (match !== undefined) {
    return {
      ...(match.route === undefined ? {} : { route: match.route }),
      acceptance: match.acceptance,
      matchedBy: byId === undefined ? 'title' : 'id',
    }
  }
  const roleEntry = role === '' ? undefined : (normalized.roles[role] ?? roleRoutes[role])
  if (roleEntry === undefined) return null
  const route = roleEntry.route ?? memoryRoute(roleEntry)
  return route === null ? null : { route, acceptance: [], matchedBy: 'role' }
}

/**
 * Merge one confirmation into the memory: per stage (id/title) the chosen
 * route and user-edited acceptance, per role the last explicit route. With
 * `baselineStages`, acceptance identical to the proposal is not stored again.
 */
export function rememberConfirmed(memory, stages, now = Date.now(), options = {}) {
  const normalized = normalizeMemory(memory)
  const confirmed = (Array.isArray(stages) ? stages : []).filter(stage => isObject(stage) && stage.selected !== false)
  const baseline = new Map((Array.isArray(options.baselineStages) ? options.baselineStages : [])
    .filter(isObject).map(stage => [stage.id, stage]))
  const entries = normalized.stages.filter(existing => !confirmed.some(stage => {
    const id = text(stage.id)
    const title = text(stage.title)
    return (id !== '' && existing.id === id) || (title !== '' && existing.title === title)
  }))
  for (const stage of confirmed) {
    const id = clamp(stage.id, MAX_ID)
    const title = clamp(stage.title, MAX_TITLE)
    if (id === '' && title === '') continue
    const route = memoryRoute(stage.route)
    const acceptance = acceptanceOf(stage.acceptance)
    const original = baseline.get(id)
    const acceptanceEdited = original === undefined
      || JSON.stringify(acceptanceOf(original.acceptance)) !== JSON.stringify(acceptance)
    // Nothing to remember when the stage kept both its inherited model and
    // its proposed acceptance.
    if (route === null && !acceptanceEdited) continue
    entries.unshift({
      ...(id === '' ? {} : { id }),
      ...(title === '' ? {} : { title }),
      ...(route === null ? {} : { route }),
      acceptance: acceptanceEdited ? acceptance : [],
      at: now,
    })
  }
  const roles = { ...normalized.roles }
  for (const stage of confirmed) {
    const role = clamp(stage.role, 50)
    const route = memoryRoute(stage.route)
    if (role === '' || route === null) continue
    roles[role] = { route, at: now }
  }
  return normalizeMemory({ stages: entries, roles })
}

/** View data attached to a proposed plan: per-stage memory, roles and presets. */
export function memoryForPlan(memory, presets, stages) {
  const normalized = normalizeMemory(memory)
  const roleRoutes = Object.fromEntries(Object.entries(normalized.roles).map(([role, entry]) => [role, entry.route]))
  const remembered = {}
  for (const stage of Array.isArray(stages) ? stages : []) {
    const id = text(stage?.id)
    if (id === '') continue
    const match = lookupMemory(normalized, stage, roleRoutes)
    if (match === null) continue
    remembered[id] = {
      ...(match.route === undefined ? {} : { route: match.route }),
      acceptance: match.acceptance,
      matchedBy: match.matchedBy,
    }
  }
  return {
    stages: remembered,
    roles: roleRoutes,
    presets: normalizePresets(presets),
  }
}

/** Normalize the memory view stored on a plan record (projection/checkpoint). */
export function normalizePlanMemory(value) {
  const source = isObject(value) ? value : {}
  const stages = {}
  for (const [id, entry] of Object.entries(isObject(source.stages) ? source.stages : {})) {
    const key = clamp(id, MAX_ID)
    if (key === '' || !isObject(entry)) continue
    const route = memoryRoute(entry.route)
    const matchedBy = ['id', 'title', 'role'].includes(entry.matchedBy) ? entry.matchedBy : 'id'
    stages[key] = {
      ...(route === null ? {} : { route }),
      acceptance: acceptanceOf(entry.acceptance),
      matchedBy,
    }
  }
  const roles = {}
  for (const [role, route] of Object.entries(isObject(source.roles) ? source.roles : {})) {
    const name = clamp(role, 50)
    const normalized = memoryRoute(route)
    if (name !== '' && normalized !== null) roles[name] = normalized
  }
  return { stages, roles, presets: normalizePresets(source.presets) }
}
