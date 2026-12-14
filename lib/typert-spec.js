/**
 * Hand-written typert descriptors shared by the Host registration and the
 * Client `$mount` call. No generator and no imports: DSH's gateway only needs
 * `mode: 'strict'` codecs with a `create()` factory returning `{parse}`.
 */

import { schema } from './schema.js'

export const PACKAGE = '@kfz/dsh-forge-mode'
export const VERSION = '0.2.1'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const ok = value => ({ ok: true, value })
const bad = error => ({ ok: false, error })

function textField(value, field, allowEmpty = true) {
  if (typeof value !== 'string') return bad(`${field} must be a string`)
  if (!allowEmpty && value.trim() === '') return bad(`${field} must not be empty`)
  return ok(value)
}

function routeValue(value, field, nullable = true) {
  if (value === null || value === undefined) {
    return nullable ? ok(null) : bad(`${field} is required`)
  }
  if (!isObject(value)) return bad(`${field} must be an object`)
  if (value.provider !== undefined && typeof value.provider !== 'string') return bad(`${field}.provider must be a string`)
  if (value.model !== undefined && typeof value.model !== 'string') return bad(`${field}.model must be a string`)
  if (value.reasoningEffort !== undefined && typeof value.reasoningEffort !== 'string') return bad(`${field}.reasoningEffort must be a string`)
  return ok({
    ...(value.provider === undefined || value.provider === '' ? {} : { provider: value.provider }),
    ...(value.model === undefined || value.model === '' ? {} : { model: value.model }),
    ...(value.reasoningEffort === undefined || value.reasoningEffort === '' ? {} : { reasoningEffort: value.reasoningEffort }),
  })
}

/** Retry route: 'last' (default) | 'session' | route object | null. */
function retryRouteValue(value, field = 'route') {
  if (value === undefined || value === null) return ok(null)
  if (value === 'last' || value === 'session') return ok(value)
  return routeValue(value, field)
}

function validatePlanDecision(value) {
  if (!isObject(value)) return bad('decision must be an object')
  switch (value.kind) {
    case 'start': {
      if (!Array.isArray(value.stages)) return bad('decision.stages must be an array')
      if (!Array.isArray(value.acceptance)) return bad('decision.acceptance must be an array')
      const stages = []
      for (const [index, entry] of value.stages.entries()) {
        if (!isObject(entry)) return bad(`decision.stages[${index}] must be an object`)
        if (typeof entry.id !== 'string' || entry.id === '') return bad(`decision.stages[${index}].id is required`)
        const route = routeValue(entry.route, `decision.stages[${index}].route`)
        if (route.ok !== true) return route
        const edit = {}
        if (entry.title !== undefined) {
          if (typeof entry.title !== 'string') return bad(`decision.stages[${index}].title must be a string`)
          edit.title = entry.title
        }
        if (entry.description !== undefined) {
          if (typeof entry.description !== 'string') return bad(`decision.stages[${index}].description must be a string`)
          edit.description = entry.description
        }
        if (entry.acceptance !== undefined) {
          if (!Array.isArray(entry.acceptance) || entry.acceptance.some(item => typeof item !== 'string')) {
            return bad(`decision.stages[${index}].acceptance must be an array of strings`)
          }
          edit.acceptance = entry.acceptance
        }
        stages.push({ id: entry.id, selected: entry.selected !== false, route: route.value, ...edit })
      }
      if (value.acceptance.some(item => typeof item !== 'string')) return bad('decision.acceptance items must be strings')
      return ok({ kind: 'start', stages, acceptance: value.acceptance })
    }
    case 'replan': {
      if (value.feedback !== undefined && typeof value.feedback !== 'string') return bad('decision.feedback must be a string')
      return ok({ kind: 'replan', ...(value.feedback === undefined ? {} : { feedback: value.feedback }) })
    }
    case 'cancel':
      return ok({ kind: 'cancel' })
    case 'off':
      return ok({ kind: 'off' })
    default:
      return bad('decision.kind must be start|replan|cancel|off')
  }
}

function validateSummaryDecision(value) {
  if (!isObject(value)) return bad('decision must be an object')
  switch (value.kind) {
    case 'accepted':
      return ok({ kind: 'accepted' })
    case 'retest': {
      if (!Array.isArray(value.extraChecks) || value.extraChecks.length === 0) return bad('decision.extraChecks must be a non-empty array')
      if (value.extraChecks.some(item => typeof item !== 'string' || item.trim() === '')) return bad('decision.extraChecks items must be non-empty strings')
      const route = routeValue(value.route, 'decision.route')
      if (route.ok !== true) return route
      return ok({
        kind: 'retest',
        extraChecks: value.extraChecks,
        ...(typeof value.note === 'string' ? { note: value.note } : {}),
        ...(route.value === null ? {} : { route: route.value }),
      })
    }
    case 'rework': {
      const note = typeof value.note === 'string' ? value.note : undefined
      const feedback = typeof value.feedback === 'string' ? value.feedback : undefined
      if ((note === undefined || note.trim() === '') && (feedback === undefined || feedback.trim() === '')) {
        return bad('decision.note or decision.feedback is required for rework')
      }
      const stageIds = value.stageIds === undefined ? [] : value.stageIds
      if (!Array.isArray(stageIds) || stageIds.some(item => typeof item !== 'string' || item.trim() === '')) {
        return bad('decision.stageIds must be an array of stage ids')
      }
      return ok({
        kind: 'rework',
        ...(note === undefined ? {} : { note }),
        ...(feedback === undefined ? {} : { feedback }),
        ...(stageIds.length === 0 ? {} : { stageIds }),
      })
    }
    case 'fix': {
      if (value.feedback !== undefined && typeof value.feedback !== 'string') return bad('decision.feedback must be a string')
      return ok({ kind: 'fix', ...(value.feedback === undefined ? {} : { feedback: value.feedback }) })
    }
    default:
      return bad('decision.kind must be accepted|retest|rework|fix')
  }
}

function validateDecisionResult(value) {
  if (!isObject(value)) return bad('result must be an object')
  if (value.status === 'accepted') {
    const warnings = Array.isArray(value.warnings) ? value.warnings.map(String) : []
    return ok({ status: 'accepted', kind: String(value.kind ?? ''), ...(warnings.length === 0 ? {} : { warnings }) })
  }
  if (value.status === 'refused') {
    const fields = Array.isArray(value.fields)
      ? value.fields.filter(isObject).map(item => ({ field: String(item.field ?? ''), message: String(item.message ?? '') })).filter(item => item.field !== '')
      : []
    return ok({
      status: 'refused',
      reason: String(value.reason ?? ''),
      ...(fields.length === 0 ? {} : { fields }),
    })
  }
  if (value.status === 'settled') return ok({ status: 'settled', ...(value.reason === undefined ? {} : { reason: String(value.reason) }) })
  return bad('result.status must be accepted|refused|settled')
}

function validateModels(value) {
  if (!isObject(value)) return bad('models must be an object')
  const current = value.current === null || value.current === undefined ? null : value.current
  const providers = Array.isArray(value.providers)
    ? value.providers.map(provider => ({
        id: String(provider?.id ?? ''),
        name: String(provider?.name ?? provider?.id ?? ''),
        models: Array.isArray(provider?.models)
          ? provider.models.map(model => ({
              id: String(model?.id ?? ''),
              name: String(model?.name ?? model?.id ?? ''),
              ...(typeof model?.description === 'string' ? { description: model.description } : {}),
            }))
          : [],
        ...(typeof provider?.error === 'string' ? { error: provider.error } : {}),
      }))
    : []
  return ok({ current, providers, ...(value.unsupported === true ? { unsupported: true } : {}) })
}

function validateModelInfo(value) {
  if (!isObject(value)) return bad('modelInfo must be an object')
  return ok({
    efforts: Array.isArray(value.efforts)
      ? value.efforts.map(effort => ({
          id: String(effort?.id ?? ''),
          name: String(effort?.name ?? effort?.id ?? ''),
          ...(typeof effort?.description === 'string' ? { description: effort.description } : {}),
        }))
      : [],
    defaultEffort: typeof value.defaultEffort === 'string' ? value.defaultEffort : null,
    ...(typeof value.error === 'string' ? { error: value.error } : {}),
  })
}

function validatePreflight(value) {
  if (!isObject(value) || !Array.isArray(value.results)) return bad('preflight must carry a results array')
  return ok({
    results: value.results.map(result => ({
      ok: result?.ok === true,
      ...(typeof result?.reason === 'string' ? { reason: result.reason } : {}),
    })),
  })
}

function validateConfig(value) {
  if (!isObject(value)) return bad('config must be an object')
  return ok({
    version: Number(value.version ?? 2),
    enabled: value.enabled !== false,
    provider: value.provider === 'fork' ? 'fork' : 'spawn',
    maxParallel: Number(value.maxParallel ?? 4),
    maxStages: Number(value.maxStages ?? 12),
    maxRetries: Number(value.maxRetries ?? 2),
    autoRetry: value.autoRetry !== false,
    gateOnFailedChecks: value.gateOnFailedChecks === true,
    artifacts: { enabled: value.artifacts?.enabled === true, dir: String(value.artifacts?.dir ?? 'docs/forge-runs') },
    presets: Object.fromEntries(['economy', 'balanced', 'quality'].map(key => {
      const route = routeValue(value.presets?.[key], `presets.${key}`)
      const complete = route.ok === true && route.value !== null
        && typeof route.value.provider === 'string' && route.value.provider !== ''
        && typeof route.value.model === 'string' && route.value.model !== ''
      return [key, complete ? route.value : null]
    })),
    planIdleMinutes: Number(value.planIdleMinutes ?? 60),
    ...(typeof value.configPath === 'string' ? { configPath: value.configPath } : {}),
    ...(typeof value.configError === 'string' ? { configError: value.configError } : {}),
  })
}

function validateHealth(value) {
  if (!isObject(value)) return bad('health must be an object')
  return ok({
    ok: value.ok === true,
    ready: value.ready === true,
    capabilities: isObject(value.capabilities) ? Object.fromEntries(Object.entries(value.capabilities).map(([key, enabled]) => [key, enabled === true])) : {},
    warnings: Array.isArray(value.warnings) ? value.warnings.map(String) : [],
    retryPolicy: isObject(value.retryPolicy) ? { totalRetryLimit: Number(value.retryPolicy.totalRetryLimit ?? 0), automaticRetryLimit: Number(value.retryPolicy.automaticRetryLimit ?? 0), sharedAttemptBudget: value.retryPolicy.sharedAttemptBudget === true } : {},
    waitingForClient: value.waitingForClient === true,
    version: String(value.version ?? ''),
    subagents: value.subagents === true,
    llm: value.llm === true,
    userQuestions: value.userQuestions === true,
    clients: Number(value.clients ?? 0),
    ...(typeof value.rpc === 'string' ? { rpc: value.rpc } : {}),
  })
}

function validateTransportMode(value) {
  if (value !== 'typert' && value !== 'http') return bad('mode must be typert or http')
  return ok(value)
}

function validateAck(value) {
  if (!isObject(value)) return bad('ack must be an object')
  return ok({ ok: value.ok === true, rpc: value.rpc === 'typert' ? 'typert' : 'http' })
}

function validateHello(value) {
  if (!isObject(value)) return bad('hello must be an object')
  return ok({ ok: value.ok === true, version: String(value.version ?? ''), presenceIntervalMs: Math.max(10000, Math.min(45000, Number(value.presenceIntervalMs ?? 45000))) })
}

function validateWriteLeases(value) {
  if (!isObject(value) || !Array.isArray(value.leases)) return bad('writeLeases must carry a leases array')
  return ok({
    leases: value.leases.filter(isObject).map(lease => ({
      sessionId: String(lease.sessionId ?? ''),
      planId: String(lease.planId ?? ''),
      stageId: String(lease.stageId ?? ''),
      writeScope: typeof lease.writeScope === 'string' ? lease.writeScope : null,
      heldSince: Number(lease.heldSince ?? 0),
      heldMs: Number(lease.heldMs ?? 0),
      running: lease.running === true,
      stopped: lease.stopped === true,
      ...(typeof lease.childSessionId === 'string' ? { childSessionId: lease.childSessionId } : {}),
    })),
  })
}

function validateRoutes(value) {
  if (!Array.isArray(value)) return bad('routes must be an array')
  const routes = []
  for (const [index, entry] of value.entries()) {
    const route = routeValue(entry, `routes[${index}]`)
    if (route.ok !== true) return route
    routes.push(route.value)
  }
  return ok(routes)
}

function validateHistoryEntry(value) {
  if (!isObject(value)) return bad('historyEntry must be an object')
  return ok({ entry: isObject(value.entry) ? value.entry : null })
}

const codec = (typeSymbol, validate) => ({
  mode: 'strict',
  typeSymbol,
  create: () => schema(validate),
  jsonSchema: { type: 'object' },
})

const stringCodec = (typeSymbol, field) => codec(typeSymbol, value => textField(value, field))

const jsonParam = (name, valueCodec, description, extra = {}) => ({
  name,
  wire: name,
  description,
  source: 'json',
  codec: valueCodec,
  strictCodec: valueCodec,
  ...extra,
})

const agentParam = {
  name: 'agent',
  wire: 'agentId',
  description: 'live root agent resolved from the displayed Session.',
  source: 'lookup',
  lookup: 'agent',
  codec: stringCodec('@deepseek-ai/dsh-session/types#SessionId', 'agentId'),
  strictCodec: stringCodec('@deepseek-ai/dsh-session/types#SessionId', 'agentId'),
}

const scope = { context: 'agent', wire: 'agentId' }

const decideResult = codec(`${PACKAGE}#DecisionResult`, validateDecisionResult)

/**
 * One HTTP fallback route. `args` lists the Host method arguments in order;
 * `agent` is resolved from `sessionId` (query or body), `bodyPatch` reads the
 * config patch from `{ patch }` or the body itself, and `envelope` says whether
 * the response is `{ ok: true, value }` or the raw value.
 */
function httpRoute(method, path, args, options = {}) {
  return {
    method,
    path,
    args,
    envelope: options.envelope ?? 'value',
    ...(options.offline === undefined ? {} : { offline: options.offline }),
    ...(options.bodyPatch === true ? { bodyPatch: true } : {}),
  }
}

function routeEntry(endpoint, parameters, result, { scoped = false, http } = {}) {
  const [namespace, name] = endpoint.split('/')
  return {
    endpoint,
    namespace,
    method: name,
    service: namespace,
    invocation: { kind: 'direct' },
    ...(scoped ? { scope } : {}),
    parameters,
    result,
    http,
  }
}

/**
 * Single source of truth for the Host RPC surface: typert descriptors, the HTTP
 * fallback dispatcher and the Client-side contract test all read this table.
 */
export const ROUTE_TABLE = Object.freeze([
  routeEntry('forgeMode/decide', [
    agentParam,
    jsonParam('planId', stringCodec(`${PACKAGE}#planId`, 'planId'), 'proposed plan id'),
    jsonParam('decision', codec(`${PACKAGE}#PlanDecision`, validatePlanDecision), 'start | replan | cancel | off'),
  ], decideResult, { scoped: true, http: httpRoute('POST', '/decide', ['agent', 'planId', 'decision']) }),
  routeEntry('forgeMode/summaryDecision', [
    agentParam,
    jsonParam('planId', stringCodec(`${PACKAGE}#planId`, 'planId'), 'proposed plan id'),
    jsonParam('decision', codec(`${PACKAGE}#SummaryDecision`, validateSummaryDecision), 'accepted | retest | rework | fix'),
  ], decideResult, { scoped: true, http: httpRoute('POST', '/summary-decision', ['agent', 'planId', 'decision']) }),
  routeEntry('forgeMode/stageAction', [
    agentParam,
    jsonParam('planId', stringCodec(`${PACKAGE}#planId`, 'planId'), 'proposed plan id'),
    jsonParam('stageId', stringCodec(`${PACKAGE}#stageId`, 'stageId'), 'stage id'),
    jsonParam('action', stringCodec(`${PACKAGE}#stageAction`, 'action'), 'retry | skip | continue | stop | accept-model | retry-model'),
    jsonParam('route', codec(`${PACKAGE}#Route`, retryRouteValue), "optional retry route: 'last' (default) | 'session' | route object", { acceptsUndefined: true }),
    jsonParam('feedback', codec(`${PACKAGE}#feedback`, value => (value === undefined || value === null ? ok(undefined) : textField(value, 'feedback'))), 'optional retry feedback', { acceptsUndefined: true }),
  ], decideResult, { scoped: true, http: httpRoute('POST', '/stage-action', ['agent', 'planId', 'stageId', 'action', 'route', 'feedback']) }),
  routeEntry('forgeMode/models', [
    agentParam,
  ], codec(`${PACKAGE}#ModelsResult`, validateModels), { scoped: true, http: httpRoute('GET', '/models', ['agent']) }),
  routeEntry('forgeMode/modelInfo', [
    agentParam,
    jsonParam('provider', stringCodec(`${PACKAGE}#provider`, 'provider'), 'provider id'),
    jsonParam('model', stringCodec(`${PACKAGE}#model`, 'model'), 'model id'),
  ], codec(`${PACKAGE}#ModelInfoResult`, validateModelInfo), { scoped: true, http: httpRoute('GET', '/model-info', ['agent', 'provider', 'model']) }),
  routeEntry('forgeMode/preflight', [
    agentParam,
    jsonParam('routes', codec(`${PACKAGE}#Routes`, validateRoutes), 'routes to resolve'),
  ], codec(`${PACKAGE}#PreflightResult`, validatePreflight), { scoped: true, http: httpRoute('POST', '/preflight', ['agent', 'routes']) }),
  routeEntry('forgeMode/config', [], codec(`${PACKAGE}#ConfigView`, validateConfig), { http: httpRoute('GET', '/config', [], { envelope: 'raw' }) }),
  routeEntry('forgeMode/updateConfig', [
    jsonParam('patch', codec(`${PACKAGE}#ConfigPatch`, value => (isObject(value) ? ok(value) : bad('patch must be an object'))), 'config patch'),
  ], codec(`${PACKAGE}#ConfigView`, validateConfig), { http: httpRoute('POST', '/config', ['patch'], { envelope: 'raw', bodyPatch: true }) }),
  routeEntry('forgeMode/hello', [
    jsonParam('locale', stringCodec(`${PACKAGE}#locale`, 'locale'), 'explicit client language', { acceptsUndefined: true }),
    { ...jsonParam('sessionId', stringCodec(`${PACKAGE}#sessionId`, 'sessionId'), 'session whose Client card is online'), acceptsUndefined: true },
  ], codec(`${PACKAGE}#Hello`, validateHello), { http: httpRoute('POST', '/hello', ['locale', 'sessionId'], { envelope: 'raw' }) }),
  routeEntry('forgeMode/transport', [
    jsonParam('mode', codec(`${PACKAGE}#TransportMode`, validateTransportMode), 'typert | http'),
  ], codec(`${PACKAGE}#TransportAck`, validateAck), { http: httpRoute('POST', '/transport', ['mode']) }),
  routeEntry('forgeMode/wakeSummary', [agentParam, jsonParam('planId', stringCodec(`${PACKAGE}#planId`, 'planId'), 'current plan id')], decideResult, { scoped: true, http: httpRoute('POST', '/wake-summary', ['agent', 'planId'], { offline: 'refused' }) }),
  routeEntry('forgeMode/health', [], codec(`${PACKAGE}#Health`, validateHealth), { http: httpRoute('GET', '/health', [], { envelope: 'raw' }) }),
  routeEntry('forgeMode/writeLeases', [], codec(`${PACKAGE}#WriteLeases`, validateWriteLeases), { http: httpRoute('GET', '/write-leases', []) }),
  routeEntry('forgeMode/releaseLease', [
    agentParam,
    jsonParam('planId', stringCodec(`${PACKAGE}#planId`, 'planId'), 'plan id of the lease holder'),
    jsonParam('stageId', stringCodec(`${PACKAGE}#stageId`, 'stageId'), 'stage id of the lease holder'),
    jsonParam('confirm', codec(`${PACKAGE}#Confirm`, value => (typeof value === 'boolean' ? ok(value) : bad('confirm must be a boolean'))), 'true only after the user confirmed the release'),
  ], decideResult, { scoped: true, http: httpRoute('POST', '/release-lease', ['agent', 'planId', 'stageId', 'confirm'], { offline: 'refused' }) }),
  routeEntry('forgeMode/saveTemplate', [
    agentParam,
    jsonParam('planId', stringCodec(`${PACKAGE}#planId`, 'planId'), 'the accepted plan id'),
    jsonParam('summaryCallId', stringCodec(`${PACKAGE}#summaryCallId`, 'summaryCallId'), 'the accepted summary call id'),
    jsonParam('name', stringCodec(`${PACKAGE}#templateName`, 'name'), 'the user-created template name'),
  ], decideResult, { scoped: true, http: httpRoute('POST', '/save-template', ['agent', 'planId', 'summaryCallId', 'name'], { offline: 'refused' }) }),
  routeEntry('forgeMode/historyEntry', [
    agentParam,
    jsonParam('planId', stringCodec(`${PACKAGE}#planId`, 'planId'), 'archived plan id'),
    jsonParam('callId', stringCodec(`${PACKAGE}#callId`, 'callId'), 'archived plan or summary call id', { acceptsUndefined: true }),
  ], codec(`${PACKAGE}#HistoryEntry`, validateHistoryEntry), { scoped: true, http: httpRoute('GET', '/history', ['agent', 'planId', 'callId']) }),
])

/** Every Host descriptor registered under `ctx.typert`. */
export const forgeDescriptors = Object.freeze(ROUTE_TABLE.map(entry => ({
  id: `${PACKAGE}#${entry.endpoint}`,
  namespace: entry.namespace,
  method: entry.method,
  service: entry.service,
  invocation: entry.invocation,
  ...(entry.scope === undefined ? {} : { scope: entry.scope }),
  parameters: entry.parameters,
  result: entry.result,
})))

/** Contribution shape accepted by `ctx.remote.$mount` and the Host registry. */
export const forgeContribution = Object.freeze({
  package: PACKAGE,
  descriptors: forgeDescriptors,
})
