/** Stage model-route verification and the per-activation child model guard. */

import { randomUUID } from 'node:crypto'
import { route as modelRoute } from '../schema.js'
import { errorText } from './shared.js'

// One stage route check waits at most this long for the llm service.
export const ROUTE_CHECK_TIMEOUT_MS = 5000
// A resolved route is reused for this long by later stage checks.
export const ROUTE_CACHE_TTL_MS = 30_000

// `LlmError.code` values of `resolveCallConfig` that name a wrong route, not
// a transient failure (dsh-llm: UNSUPPORTED_REASONING_EFFORT, NO_ADAPTER for
// an unknown provider, INVALID_MODEL_* for bad model metadata); the last two
// are common adapter codes for an unknown model.
export const ROUTE_ERROR_CODES = new Set([
  'UNSUPPORTED_REASONING_EFFORT', 'NO_ADAPTER', 'INVALID_MODEL_INFO', 'INVALID_MODEL_CONTEXT',
  'INVALID_MODEL_MAX_TOKENS', 'INVALID_MODEL_REASONING', 'MODEL_NOT_FOUND', 'UNKNOWN_MODEL',
])

/** Whether a route check failure is a deterministic route error (never retried). */
export function isRouteError(error) {
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return false
  const code = error?.code ?? error?.cause?.code
  return typeof code === 'string' && ROUTE_ERROR_CODES.has(code)
}

/** Missing actual selections are never treated as verified model routes. */
export function sameModelRoute(expected, actual) {
  return expected !== null && actual !== null && expected !== undefined && actual !== undefined
    && expected.provider === actual.provider && expected.model === actual.model
    && (expected.reasoningEffort === undefined || expected.reasoningEffort === actual.reasoningEffort)
}

export class ModelGuardHost {
  /**
   * Verify a stage route before its child starts. A failed result carries
   * `kind`: 'mismatch' (the route resolves elsewhere or is unknown; the user
   * decides) or 'unavailable' (the check could not run; the scheduler retries).
   * Verified routes are cached per route for ROUTE_CACHE_TTL_MS.
   */
  async checkStageRoute(agent, stage, requested) {
    const expectedRoute = modelRoute(requested ?? stage.expectedRoute ?? stage.route)
    if (expectedRoute === null) return { ok: false, kind: 'mismatch', expectedRoute, actualRoute: this.currentRoute(agent), reason: this.hostText(agent, 'missingExpected') }
    const llm = this.ctx.get('llm')
    if (llm === undefined) return { ok: false, kind: 'unavailable', expectedRoute, actualRoute: null, reason: this.hostText(agent, 'llmUnavailable') }
    const key = JSON.stringify([expectedRoute.provider, expectedRoute.model, expectedRoute.reasoningEffort ?? null])
    const cached = this.routeCache.get(key)
    let actualRoute
    if (cached !== undefined && Date.now() - cached.at < ROUTE_CACHE_TTL_MS) {
      actualRoute = cached.actualRoute
    } else {
      try {
        actualRoute = modelRoute(await llm.resolveCallConfig(expectedRoute, AbortSignal.timeout(ROUTE_CHECK_TIMEOUT_MS)))
      } catch (error) {
        // A deterministic route error (unsupported effort, unknown provider or
        // model) will not change on retry: the user decides, as for a mismatch.
        const kind = isRouteError(error) ? 'mismatch' : 'unavailable'
        return { ok: false, kind, expectedRoute, actualRoute: null, reason: errorText(error) }
      }
      // Only verified routes are reused: a mismatch is re-resolved after the
      // user's decision, never served from the cache.
      if (sameModelRoute(expectedRoute, actualRoute)) this.routeCache.set(key, { actualRoute, at: Date.now() })
    }
    const same = sameModelRoute(expectedRoute, actualRoute)
    return { ok: same, ...(same ? {} : { kind: 'mismatch', reason: this.hostText(agent, 'modelDiff') }), expectedRoute, actualRoute }
  }

  /** The guard is retained for every step of this activation, including fork. */
  checkChildModel({ agent, modelSelection }) {
    const guard = this.modelGuards?.get(agent.id)
    if (guard === undefined) return true
    const actualRoute = modelRoute(modelSelection)
    if (sameModelRoute(guard.expectedRoute, actualRoute)) {
      guard.actualRoute = actualRoute
      return true
    }
    guard.mismatch = { expectedRoute: guard.expectedRoute, actualRoute,
      reason: this.hostText(null, 'childModelDiff') }
    return false
  }

  async startGuardedActivation(spec, meta) {
    const subagents = this.ctx.get('subagents')
    if (subagents === undefined) throw new Error(this.hostText(null, 'subagentsUnavailable'))
    const childId = randomUUID()
    const capabilities = subagents.getProvider?.(spec.provider)?.capabilities
    const capturesReport = capabilities !== undefined && capabilities.outputSchema !== true
    const guard = { ...meta, expectedRoute: modelRoute(meta?.expectedRoute ?? spec.agentOptions), actualRoute: null,
      ...(capturesReport ? { parent: spec.parent, signal: spec.signal ?? this.pluginAbort.signal } : {}) }
    this.modelGuards.set(childId, guard)
    const cleanup = () => {
      this.modelGuards.delete(childId)
      if (guard.unregisterReport === undefined) return
      try { guard.unregisterReport() } catch (error) {
        this.ctx.logger.warn('forge-mode: failed to unregister the stage report tool %o', error)
      }
      guard.unregisterReport = undefined
    }
    const request = { ...spec, childId }
    if (capturesReport) delete request.outputSchema
    let activation
    try {
      activation = await subagents.startActivation(request)
    } catch (error) {
      cleanup()
      // The first step can pass the guard before the starter returns.
      // A rejection from there does not establish that no work ran.
      if (guard.actualRoute !== null) {
        throw Object.assign(new Error(errorText(error), { cause: error }), {
          code: 'FORGE_START_OUTCOME_UNKNOWN', childSessionId: childId,
        })
      }
      throw error
    }
    // Wrap the result, preserving the host's other fields and public handles.
    const result = Promise.resolve(activation.result).then(value => ({
      ...value,
      ...(capturesReport ? { structured: guard.signal.aborted || guard.disposed ? undefined : guard.report } : {}),
      actualRoute: guard.actualRoute,
      forgeWorkStarted: guard.actualRoute !== null,
      ...(guard.mismatch === undefined ? {} : { forgeModelMismatch: guard.mismatch }),
    }), error => {
      if (guard.mismatch !== undefined) return { stopReason: 'refusal', output: [], forgeModelMismatch: guard.mismatch }
      throw error
    }).finally(cleanup)
    return { ...activation, childId: activation.childId ?? childId, result,
      dispose: (...args) => {
        guard.disposed = true
        return activation.dispose?.(...args)
      } }
  }
}
