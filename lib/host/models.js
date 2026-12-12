/** Current model route, route preflight and the model catalog for the Client. */

import { normalizeRoute } from '../plan.js'
import { route as modelRoute } from '../schema.js'
import { isObject, errorText } from './shared.js'

export class ModelCatalogHost {
  currentRoute(agent) {
    try {
      const selected = modelRoute(agent.model?.current?.())
      if (selected !== null) return selected
      const header = agent.session.requestHeader?.()?.config
      const options = agent.options ?? {}
      const provider = header?.provider ?? options.provider
      const model = header?.model ?? options.model
      const reasoningEffort = header?.reasoningEffort ?? options.reasoningEffort
      if (typeof provider !== 'string' || provider === '' || typeof model !== 'string' || model === '') return null
      return { provider, model, ...(typeof reasoningEffort === 'string' && reasoningEffort !== '' ? { reasoningEffort } : {}) }
    } catch {
      return null
    }
  }

  async preflightOne(route) {
    if (route === null || route === undefined) return { ok: true }
    const llm = this.ctx.get('llm')
    if (llm === undefined) return { ok: false, reason: this.hostText(null, 'routingUnavailable') }
    try {
      await llm.resolveCallConfig({
        provider: route.provider,
        model: route.model,
        ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
      }, AbortSignal.timeout(15000))
      return { ok: true }
    } catch (error) {
      return { ok: false, reason: errorText(error) }
    }
  }

  async preflight(agent, routes) {
    if (!Array.isArray(routes)) return { results: [] }
    const results = []
    for (const [index, raw] of routes.entries()) {
      if (raw === null || raw === undefined) {
        results.push({ ok: true })
        continue
      }
      if (!isObject(raw)) {
        results.push({ ok: false, reason: this.hostText(agent, 'routeObject', { index }) })
        continue
      }
      const problems = []
      const route = normalizeRoute(raw, problems, `routes[${index}]`)
      if (problems.length > 0) {
        results.push({ ok: false, reason: problems.join('；') })
        continue
      }
      results.push(await this.preflightOne(route))
    }
    return { results }
  }

  async models(agent) {
    const current = this.currentRoute(agent)
    const llm = this.ctx.get('llm')
    if (llm === undefined) return { current, providers: [], unsupported: true }
    let providers = []
    try {
      providers = llm.listProviders().map(provider => ({ id: provider.id, name: provider.name ?? provider.id, models: [] }))
    } catch (error) {
      return { current, providers: [], unsupported: true, error: errorText(error) }
    }
    for (const provider of providers) {
      try {
        const models = await llm.listModels(provider.id)
        provider.models = models.slice(0, 200).map(model => ({
          id: model.id,
          name: model.name ?? model.id,
          ...(typeof model.description === 'string' && model.description !== '' ? { description: model.description } : {}),
        }))
      } catch (error) {
        provider.error = errorText(error)
      }
    }
    return { current, providers }
  }

  async modelInfo(agent, provider, model) {
    const llm = this.ctx.get('llm')
    if (llm === undefined) return { efforts: [], defaultEffort: null, error: this.hostText(agent, 'routingUnavailable') }
    try {
      const info = await llm.resolveModelInfo(provider, model, AbortSignal.timeout(15000))
      const reasoning = info?.reasoning
      return {
        efforts: Array.isArray(reasoning?.efforts)
          ? reasoning.efforts.map(effort => ({
              id: effort.id,
              name: effort.name ?? effort.id,
              ...(typeof effort.description === 'string' && effort.description !== '' ? { description: effort.description } : {}),
            }))
          : [],
        defaultEffort: typeof reasoning?.defaultEffort === 'string' ? reasoning.defaultEffort : null,
      }
    } catch (error) {
      return { efforts: [], defaultEffort: null, error: errorText(error) }
    }
  }
}
