/** Client presence, config, health/transport diagnostics and the typert Remote registration. */

import { publicConfig } from '../store.js'
// `forgeDescriptors` is generated from ROUTE_TABLE in typert-spec.js — the same
// table the HTTP fallback (http-router.js) dispatches from.
import { PACKAGE, VERSION, forgeDescriptors } from '../typert-spec.js'

const CLIENT_TTL_MS = 60_000

export class RemoteHost {
  /** Whether a Client recently reported this exact session (P1-9). */
  clientOnline(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    const seen = this.clientSeen?.get(sessionId) ?? 0
    return Date.now() - seen < CLIENT_TTL_MS
  }

  /**
   * Online Clients. With a session id this answers "does this session have a
   * card?", which is what the text fallbacks need; without one it reports the
   * global count for health (a recent session-less hello counts as one).
   */
  clientCount(sessionId) {
    const now = Date.now()
    if (typeof sessionId === 'string' && sessionId !== '') {
      return this.clientOnline(sessionId) ? 1 : 0
    }
    const sessions = [...(this.clientSeen?.values() ?? [])].filter(at => now - at < CLIENT_TTL_MS).length
    return Math.max(sessions, now - this.clientSeenAt < CLIENT_TTL_MS ? 1 : 0)
  }

  config() {
    return publicConfig(this.store.get(), {
      configPath: this.store.file,
      ...(this.store.getError() === null ? {} : { configError: this.store.getError() }),
    })
  }

  updateConfig(patch) {
    const gateWasOn = this.store.get()?.gateOnFailedChecks === true
    this.store.update(patch)
    this.store.flush?.()
    // Turning the needs_attention gate off must release what it held: the
    // dependents were never queued, so nothing would resume them and the round
    // would stay open until a stage action or a restart.
    if (gateWasOn && this.store.get().gateOnFailedChecks !== true) {
      this.resumeAfterGateOff()
    }
    return this.config()
  }

  /** Resume every active, confirmed plan once the gate is switched off. */
  resumeAfterGateOff() {
    for (const agent of this.ctx.agents.list?.() ?? []) {
      try {
        if (!this.isRoot(agent)) continue
        const state = this.safeState(agent.session)
        const plan = state?.plan
        const confirmed = plan?.confirmed
        if (state === null || plan === null || plan === undefined || plan.closed || plan.stopped === true) continue
        if (confirmed === null || confirmed === undefined) continue
        if (state.summary !== null && state.decided?.decision !== 'retest') continue
        // `resume` also runs the drain's finish/all-settled check when no
        // stage is ready (everything was already terminal but the gate held
        // the round open).
        this.scheduler.resume(agent, plan.planId)
      } catch (error) {
        this.ctx.logger.warn('forge-mode: failed to release the gate for %s %o', agent?.session?.id, error)
      }
    }
  }

  hello(locale, sessionId) {
    if (typeof locale === 'string' && /^(zh|en)(?:-|$)/i.test(locale)) this.clientLocale = locale
    this.clientSeenAt = Date.now()
    // Presence is per session: a Client card open in another chat must not
    // suppress this session's text fallback (P1-9).
    if (typeof sessionId === 'string' && sessionId !== '') {
      this.clientSeen ??= new Map()
      this.clientSeen.set(sessionId, this.clientSeenAt)
      this.cancelFallbackQuestions(sessionId)
    }
    return { ok: true, version: VERSION, presenceIntervalMs: this.waitingForClient() ? 20000 : 45000 }
  }

  waitingForClient() {
    return (this.ctx.agents.list?.() ?? []).some(agent => {
      const state = this.safeState(agent.session)
      return state?.active === true && state.plan !== null && !state.plan.closed
        && (state.plan.confirmed === null || (state.summary !== null && state.decided === null))
    })
  }

  /**
   * Called by the Client over the typert namespace once a call has succeeded
   * there (or over HTTP after it fell back), so `health().rpc` reports the
   * transport really in use instead of a fixed value.
   */
  transport(mode) {
    this.noteTransport(mode)
    return { ok: true, rpc: this.health().rpc }
  }

  health() {
    const connection = this.ctx.get('connection')
    const authenticatedHttp = typeof connection?.requestRejection === 'function' || typeof connection?.admit === 'function'
    return {
      ok: true,
      ready: this.projection !== undefined && this.ctx.get('subagents') !== undefined && this.ctx.get('llm') !== undefined,
      capabilities: { projection: this.projection !== undefined, authenticatedHttp, commands: this.ctx.get('commands') !== undefined, subagents: this.ctx.get('subagents') !== undefined, llm: this.ctx.get('llm') !== undefined },
      warnings: [
        ...['subagents', 'llm', 'commands', 'connection'].filter(name => this.ctx.get(name) === undefined).map(name => this.hostText(null, 'missingService', { name })),
        ...(this.store.getError?.() ? [this.store.getError()] : []),
      ],
      retryPolicy: { totalRetryLimit: this.store.get().maxRetries, automaticRetryLimit: Math.min(2, this.store.get().maxRetries), sharedAttemptBudget: true },
      waitingForClient: this.waitingForClient(),
      version: VERSION,
      subagents: this.ctx.get('subagents') !== undefined,
      llm: this.ctx.get('llm') !== undefined,
      userQuestions: this.ctx.get('userQuestions') !== undefined,
      clients: this.clientCount(),
      // Transport the Client last reported in use, not a fixed claim: 'http'
      // until a typert call has succeeded in this process.
      rpc: this.clientTransport === 'typert' ? 'typert' : 'http',
    }
  }

  /** Record the Client transport for diagnostics; unknown values are ignored. */
  noteTransport(mode) {
    if (mode === 'typert' || mode === 'http') this.clientTransport = mode
  }

  registerTypert(ctx) {
    ctx.inject(['typert'], scope => {
      scope.effect(() => scope.typert.register({
        package: PACKAGE,
        face: 'host',
        schemas: [],
        model: { services: [], events: [], objects: [] },
        invocations: forgeDescriptors,
      }), 'forge-mode: typert')
    })
  }
}
