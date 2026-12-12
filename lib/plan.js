/**
 * Pure stage-plan validation and dependency helpers.
 *
 * No DSH imports: this module is unit-tested with plain `node --test` and is
 * also safe to reason about in isolation. The Host rejects a proposal with the
 * returned (fatal) problem list; fixable issues are auto-corrected and come
 * back as structured warnings. The Client mirrors the dependency rules locally.
 */

import { normalizedWriteScope } from './scheduler.js'

export const ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
export const MAX_DESCRIPTION = 4000
export const MAX_TITLE = 200
export const MAX_ACCEPTANCE = 30
export const MAX_GOAL = 2000
export const MAX_WRITE_SCOPE = 500
export const MAX_ROLE = 50
export const MAX_SUMMARY = 40
export const MAX_ITEM = 1000
/** Literal writeScope value that declares a read-only stage (no write lease). */
export const READ_ONLY_SCOPE = 'none'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string' && value.trim().length > 0
const trim = value => (typeof value === 'string' ? value.trim() : '')

/** Clamp a text field without throwing; used for records that must stay small. */
export function clampText(value, max) {
  const text = String(value ?? '').trim()
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

/** Normalize one optional route; returns null for inherit and reports malformed shapes. */
export function normalizeRoute(route, problems = [], label = 'route') {
  if (route === null || route === undefined) return null
  if (!isObject(route)) {
    problems.push(`${label} 必须是对象或空`)
    return null
  }
  const provider = trim(route.provider)
  const model = trim(route.model)
  const effort = trim(route.reasoningEffort)
  if ((provider === '') !== (model === '')) {
    problems.push(`${label} 的 provider 和 model 必须同时指定`)
    return null
  }
  if (provider === '' && effort !== '') {
    problems.push(`${label} 只有 reasoningEffort，缺少 provider 和 model`)
    return null
  }
  if (provider === '') return null
  return {
    provider,
    model,
    ...(effort === '' ? {} : { reasoningEffort: effort }),
  }
}

/** Return a human-readable dependency cycle path, or undefined when acyclic. */
export function findCycle(stages) {
  const byId = new Map(stages.map(stage => [stage.id, stage]))
  const state = new Map() // 0 = visiting, 1 = done
  const stack = []
  const visit = (id) => {
    const stage = byId.get(id)
    if (stage === undefined) return undefined
    const mark = state.get(id)
    if (mark === 1) return undefined
    if (mark === 0) {
      const at = stack.indexOf(id)
      return [...stack.slice(at), id]
    }
    state.set(id, 0)
    stack.push(id)
    for (const dep of stage.dependencies ?? []) {
      const cycle = visit(dep)
      if (cycle !== undefined) return cycle
    }
    stack.pop()
    state.set(id, 1)
    return undefined
  }
  for (const stage of stages) {
    const cycle = visit(stage.id)
    if (cycle !== undefined) return cycle
  }
  return undefined
}

/** All stages that directly or indirectly depend on `id`, excluding itself. */
export function transitiveDependents(stages, id) {
  const dependents = new Map()
  for (const stage of stages) {
    for (const dep of stage.dependencies ?? []) {
      const list = dependents.get(dep) ?? []
      list.push(stage.id)
      dependents.set(dep, list)
    }
  }
  const seen = new Set()
  const queue = [...(dependents.get(id) ?? [])]
  while (queue.length > 0) {
    const next = queue.shift()
    if (seen.has(next)) continue
    seen.add(next)
    queue.push(...(dependents.get(next) ?? []))
  }
  return [...seen]
}

/** Resolve one stage by id. */
export function stageById(stages, id) {
  return stages.find(stage => stage.id === id)
}

/** Dependencies of `id` that are declared in the plan. */
export function declaredDependencies(stages, id) {
  const stage = stageById(stages, id)
  if (stage === undefined) return []
  return (stage.dependencies ?? []).filter(dep => stageById(stages, dep) !== undefined)
}

/**
 * Best-effort stage id repair: lower-case, runs of other characters become
 * one '-', leading non-letters are dropped, capped at 32 characters. Returns
 * '' when nothing usable is left (for example an all-CJK id).
 */
export function normalizeStageId(value) {
  return trim(value).toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 32)
    .replace(/-+$/, '')
}

/**
 * Whether a stage takes the globally exclusive write lease: it is not
 * read-only and its scope is missing or not provably disjoint (see
 * `normalizedWriteScope`). Host-side workspace checks may still serialize a
 * provable scope that resolves outside the workspace.
 */
export function stageRunsExclusive(stage) {
  if (stage?.readOnly === true) return false
  return normalizedWriteScope(stage?.writeScope) === null
}

/**
 * Validate and normalize a `forge_propose_stages` payload.
 *
 * `problems` are fatal and reject the proposal. `warnings` describe fixable
 * issues that were auto-corrected (or accepted with a scheduling penalty);
 * each is `{code, field, ...values}` where `code` is a Host locale key.
 * @param {unknown} input raw tool arguments
 * @param {{maxStages?: number}} [options]
 * @returns {{plan: object, problems: string[], warnings: object[]}}
 */
export function normalizePlan(input, options = {}) {
  const maxStages = Number.isSafeInteger(options.maxStages) && options.maxStages > 1 ? options.maxStages : 12
  const problems = []
  const warnings = []
  const warn = (code, field, values = {}) => warnings.push({ code, field, ...values })
  // Over-long text is fixable: clamp it and tell the Lead instead of rejecting.
  const clamped = (value, max, field) => {
    if (value.length > max) warn('warnTruncated', field, { max })
    return clampText(value, max)
  }
  const source = isObject(input) ? input : {}
  if (!isObject(input)) problems.push('参数必须是对象')

  const goal = trim(source.goal)
  if (goal === '') problems.push('goal 不能为空')

  const acceptanceSource = Array.isArray(source.acceptance) ? source.acceptance : []
  if (acceptanceSource.length === 0) problems.push('acceptance 至少需要 1 条全局验收标准')
  if (acceptanceSource.length > MAX_ACCEPTANCE) problems.push(`acceptance 最多 ${MAX_ACCEPTANCE} 条`)
  const acceptance = []
  for (const [index, item] of acceptanceSource.entries()) {
    if (!isText(item)) {
      problems.push(`acceptance[${index}] 不能为空`)
      continue
    }
    acceptance.push(clamped(trim(item), MAX_ITEM, `acceptance[${index}]`))
  }

  const stagesSource = Array.isArray(source.stages) ? source.stages : []
  if (stagesSource.length < 2) problems.push('阶段数量至少为 2')
  if (stagesSource.length > maxStages) problems.push(`阶段数量最多为 ${maxStages}，请精简计划`)

  // Repair ids first so a dependency may still name a stage by the spelling
  // the Lead used for its id.
  const aliases = new Map()
  const stageIds = stagesSource.map(raw => {
    const original = isObject(raw) ? trim(raw.id) : ''
    if (ID_PATTERN.test(original)) return original
    const repaired = normalizeStageId(original)
    if (!ID_PATTERN.test(repaired)) return original
    if (!aliases.has(original)) aliases.set(original, repaired)
    return repaired
  })
  const declared = new Set(stageIds.filter(id => ID_PATTERN.test(id)))
  const resolveDependency = value => {
    if (declared.has(value)) return value
    if (aliases.has(value)) return aliases.get(value)
    const repaired = normalizeStageId(value)
    return declared.has(repaired) ? repaired : value
  }

  const ids = new Set()
  const stages = []
  for (const [index, raw] of stagesSource.entries()) {
    const label = `stages[${index}]`
    if (!isObject(raw)) {
      problems.push(`${label} 必须是对象`)
      continue
    }
    const id = stageIds[index]
    if (!ID_PATTERN.test(id)) {
      problems.push(`${label}.id "${id}" 必须匹配 [a-z][a-z0-9-]* 且不超过 32 字符`)
    } else if (ids.has(id)) {
      problems.push(`${label}.id "${id}" 重复`)
    } else {
      ids.add(id)
      if (id !== trim(raw.id)) warn('warnIdNormalized', `${label}.id`, { from: trim(raw.id), to: id })
    }

    const title = trim(raw.title)
    if (title === '') problems.push(`${label}.title 不能为空`)

    const description = trim(raw.description)
    if (description === '') problems.push(`${label}.description 不能为空（子代理看不到本对话）`)

    if (raw.summary !== undefined && raw.summary !== null && typeof raw.summary !== 'string') warn('warnIgnored', `${label}.summary`)
    const summary = typeof raw.summary === 'string' ? trim(raw.summary) : ''

    const stageAcceptanceSource = Array.isArray(raw.acceptance) ? raw.acceptance : []
    if (stageAcceptanceSource.length === 0) problems.push(`${label}.acceptance 至少需要 1 条`)
    if (stageAcceptanceSource.length > MAX_ACCEPTANCE) problems.push(`${label}.acceptance 最多 ${MAX_ACCEPTANCE} 条`)
    const stageAcceptance = []
    for (const [checkIndex, check] of stageAcceptanceSource.entries()) {
      if (!isText(check)) {
        problems.push(`${label}.acceptance[${checkIndex}] 不能为空`)
        continue
      }
      stageAcceptance.push(clamped(trim(check), MAX_ITEM, `${label}.acceptance[${checkIndex}]`))
    }

    const dependencySource = Array.isArray(raw.dependencies) ? raw.dependencies : []
    const dependencies = []
    const seenDeps = new Set()
    for (const [depIndex, dep] of dependencySource.entries()) {
      const field = `${label}.dependencies[${depIndex}]`
      const written = trim(dep)
      if (written === '') {
        warn('warnDependencyDropped', field)
        continue
      }
      const value = resolveDependency(written)
      if (value !== written) warn('warnIdNormalized', field, { from: written, to: value })
      if (seenDeps.has(value)) {
        warn('warnDependencyDuplicate', field, { dependency: value })
        continue
      }
      seenDeps.add(value)
      if (value === id) problems.push(`${label} 不能依赖自身`)
      dependencies.push(value)
    }

    if (raw.writeScope !== undefined && typeof raw.writeScope !== 'string') {
      problems.push(`${label}.writeScope 必须是字符串`)
    }
    // A malformed scope is accepted, but the Lead learns that the stage will
    // take the globally exclusive lease instead of running in parallel.
    let writeScope = trim(raw.writeScope)
    let readOnly = raw.readOnly === true
    if (writeScope.toLowerCase() === READ_ONLY_SCOPE) {
      writeScope = ''
      readOnly = true
    } else if (readOnly && writeScope !== '') {
      readOnly = false
      warn('warnReadOnlyConflict', `${label}.writeScope`, { scope: clampText(writeScope, 80) })
    }
    if (writeScope.length > MAX_WRITE_SCOPE) {
      warn('warnScopeExclusive', `${label}.writeScope`, { scope: clampText(writeScope, 80) })
      writeScope = ''
    } else if (!readOnly && writeScope === '') {
      warn('warnScopeMissing', `${label}.writeScope`)
    } else if (!readOnly && normalizedWriteScope(writeScope) === null) {
      warn('warnScopeExclusive', `${label}.writeScope`, { scope: clampText(writeScope, 80) })
    }
    const role = trim(raw.role)

    stages.push({
      id,
      title: clamped(title, MAX_TITLE, `${label}.title`),
      description: clamped(description, MAX_DESCRIPTION, `${label}.description`),
      ...(summary === '' ? {} : { summary: clamped(summary, MAX_SUMMARY, `${label}.summary`) }),
      acceptance: stageAcceptance,
      dependencies,
      ...(writeScope === '' ? {} : { writeScope }),
      ...(readOnly ? { readOnly: true } : {}),
      ...(role === '' ? {} : { role: clamped(role, MAX_ROLE, `${label}.role`) }),
    })
  }

  for (const stage of stages) {
    for (const dep of stage.dependencies) {
      if (!ids.has(dep)) problems.push(`阶段 "${stage.id}" 依赖未声明的阶段 "${dep}"`)
    }
  }
  const cycle = findCycle(stages)
  if (cycle !== undefined) problems.push(`阶段依赖存在环：${cycle.join(' -> ')}`)

  return {
    plan: {
      goal: clamped(goal, MAX_GOAL, 'goal'),
      acceptance,
      stages,
    },
    problems,
    warnings,
  }
}

/** Convenience wrapper returning only the problem list. */
export function validatePlan(input, options = {}) {
  return normalizePlan(input, options).problems
}

/**
 * Validate the user's selected stages and routes for a start decision.
 * @param {readonly object[]} planStages stages of the proposed plan
 * @param {readonly object[]} choices `{id, selected, route}` entries
 * @returns {{choices: object[], problems: string[]}}
 */
export function normalizeChoices(planStages, choices) {
  const problems = []
  const byId = new Map(planStages.map(stage => [stage.id, stage]))
  if (!Array.isArray(choices) || choices.length === 0) {
    return { choices: [], problems: ['stages 不能为空'] }
  }
  const seen = new Set()
  const normalized = []
  for (const raw of choices) {
    if (!isObject(raw)) {
      problems.push('stages 的每一项必须是对象')
      continue
    }
    const id = trim(raw.id)
    if (!byId.has(id)) {
      problems.push(`未知阶段 "${id}"`)
      continue
    }
    if (seen.has(id)) {
      problems.push(`阶段 "${id}" 重复`)
      continue
    }
    seen.add(id)
    const selected = raw.selected !== false
    const route = normalizeRoute(raw.route, problems, `阶段 "${id}" 的模型`)
    normalized.push({ id, selected, route })
  }
  const selected = normalized.filter(choice => choice.selected)
  if (selected.length === 0) problems.push('至少需要勾选 1 个阶段')
  const selectedIds = new Set(selected.map(choice => choice.id))
  for (const choice of selected) {
    const stage = byId.get(choice.id)
    for (const dep of stage.dependencies ?? []) {
      if (byId.has(dep) && !selectedIds.has(dep)) {
        problems.push(`阶段 "${choice.id}" 依赖未勾选的阶段 "${dep}"`)
      }
    }
  }
  return { choices: normalized, problems }
}

/** Merge a normalized choice list back into full stage specs for a confirmed plan. */
export function confirmedStages(planStages, choices) {
  const choiceById = new Map(choices.map(choice => [choice.id, choice]))
  return planStages.map(stage => ({
    ...stage,
    selected: choiceById.get(stage.id)?.selected ?? false,
    route: choiceById.get(stage.id)?.route ?? null,
  }))
}

/** Whether a confirmed stage was appended by `retestStage`. */
export function isRetestStage(stage) {
  return /^retest-\d+$/.test(stage?.id ?? '') && stage.role === 'test'
}

/**
 * Normalize user-entered retest checks: trimmed, clamped, de-duplicated and
 * capped at MAX_ACCEPTANCE items. `dropped` counts the items over the cap.
 */
export function retestChecks(extraChecks) {
  const unique = [...new Set((Array.isArray(extraChecks) ? extraChecks : [])
    .map(check => clampText(check, MAX_ITEM)).filter(check => check !== ''))]
  return { checks: unique.slice(0, MAX_ACCEPTANCE), dropped: Math.max(0, unique.length - MAX_ACCEPTANCE) }
}

/** Build one retest stage appended to an existing confirmed plan. */
export function retestStage(existingStages, extraChecks) {
  const ids = new Set(existingStages.map(stage => stage.id))
  let n = 1
  while (ids.has(`retest-${n}`)) n += 1
  const id = `retest-${n}`
  const { checks } = retestChecks(extraChecks)
  return {
    id,
    title: `补测 ${n}`,
    description: `用户追加的补测项：\n- ${checks.join('\n- ')}\n只验证这些检查项，不要重做已交付的功能。`,
    acceptance: checks,
    dependencies: [],
    role: 'test',
  }
}
