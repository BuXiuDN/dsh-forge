/**
 * Host half of @buxiudn/dsh-forge.
 *
 * The service owns the `/forge` command, the `forge:policy` prompt section,
 * the `forge` Session projection, the two Forge tools, the subagent scheduler,
 * the typert Remote surface and a small same-origin HTTP fallback.
 *
 * Remote transport: the service is a `TypertRemoteService`, so the Gateway
 * finds the `typertRemote` binding it validates before every dispatch
 * (`dsh-api-gateway/src/index.ts` validateBinding). The same methods also
 * answer on the same-origin HTTP routes, which is the transport the Client
 * uses whenever the typert namespace is not reachable.
 *
 * This file is the composition root: the constructor, Cordis init and
 * shutdown live here; every other method is written in one `lib/host/*.js`
 * module and installed onto `ForgeModeService.prototype` below.
 */

import { Service } from '@deepseek-ai/cordis'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import { RECORD } from './events.js'
import { forgeProjectionDefinition } from './projection.js'
import { policyText } from './prompt.js'
import { ForgeScheduler } from './scheduler.js'
import { openConfig, openTemplateStore } from './store.js'
import { ForgeArtifactStore } from './artifacts.js'
import { VERSION } from './typert-spec.js'
import { installMethods } from './host/shared.js'
import { StateHost } from './host/state.js'
import { ArtifactExportHost } from './host/artifact-export.js'
import { ModelGuardHost } from './host/model-guard.js'
import { ModeHost } from './host/mode.js'
import { CommandHost } from './host/commands.js'
import { ToolHost } from './host/tools.js'
import { FallbackQuestionHost } from './host/fallback-questions.js'
import { DecisionHost } from './host/decisions.js'
import { ModelCatalogHost } from './host/models.js'
import { RemoteHost } from './host/remote.js'
import { NudgeHost, NUDGE_RETRY_DELAYS } from './host/nudge.js'
import { HttpHost } from './host/http-router.js'

export { sameModelRoute } from './host/model-guard.js'

export class ForgeModeService extends TypertRemoteService {
  static inject = ['tools', 'systemPrompt', 'sessionProjections', 'agents']

  /**
   * @param deps - optional collaborators; Cordis passes only (ctx, config), so
   * production always uses the defaults. Tests inject:
   *   - `store`: a config store with the `openConfig` shape, or
   *     `configOptions` forwarded to `openConfig` (e.g. `{ home, fs }`);
   *   - `artifactStore`: a `ForgeArtifactStore`-shaped writer;
   *   - `createScheduler(hooks)`: builds the scheduler from the hooks below;
   *   - `nudgeRetryDelays`: all-settled retry backoff in milliseconds.
   */
  constructor(ctx, config, deps = {}) {
    super(ctx, 'forgeMode')
    this.rawConfig = config ?? {}
    this.store = deps.store ?? openConfig(this.rawConfig, deps.configOptions)
    this.templates = deps.templates ?? openTemplateStore(deps.configOptions)
    this.pending = new WeakMap()
    this.projection = undefined
    this.clientSeenAt = 0
    // sessionId -> last Client presence (P1-9). A Client card open in another
    // chat must not suppress this session's text fallback.
    this.clientSeen = new Map()
    // UX-2.2: a request typed while a round is running, waiting for the user
    // to choose /forge queue or /forge replan. Durable queues live in records.
    this.pendingRequests = new Map()
    // Client transport last reported in use; 'http' until a typert call succeeds.
    this.clientTransport = 'http'
    // One all-settled wake-up per (plan, revision, round). The delivered keys
    // are folded from the session log (`plugin:dsh-forge-mode/nudged`), so a
    // reload never repeats a round's notice; the round counter is folded the
    // same way. This map only holds pending retry timers for failed sends.
    this.nudgeRetryTimers = new Map()
    this.nudgeRetryDelays = deps.nudgeRetryDelays ?? NUDGE_RETRY_DELAYS
    // One redelivery per (session, plan) per process: a notice that was
    // delivered but never consumed (killed before the summary) is re-woken
    // once on the next resume. `deliveredThisProcess` makes a same-process
    // second resume quiet even when no summary exists yet.
    this.resumeRedelivered = new Set()
    this.deliveredThisProcess = new Set()
    this.stageNoticeQueues = new WeakMap()
    this.pluginAbort = new AbortController()
    this.fallbackTimers = new Set()
    this.modelGuards = new Map()
    // Verified stage routes (key: provider/model/effort) with their check time.
    this.routeCache = new Map()
    this.fallbackQuestions = new Map()
    this.exportTasks = new Set()
    this.artifactStore = deps.artifactStore ?? new ForgeArtifactStore({ onDeferredResult: (result, meta) => {
      const agent = this.ctx.agents.get(meta.sessionId)
      if (agent) this.recordArtifactResult(agent.session, meta.planId, result)
    } })
    const createScheduler = deps.createScheduler ?? (hooks => new ForgeScheduler(hooks))
    this.scheduler = createScheduler({
      config: () => this.store.get(),
      state: session => this.state(session),
      append: (session, type, data) => this.append(session, type, data),
      checkRoute: (agent, stage, route) => this.checkStageRoute(agent, stage, route),
      startActivation: (spec, meta) => this.startGuardedActivation(spec, meta),
      nudge: (agent, planId) => this.nudgeSummary(agent, planId),
      onQueue: (agent, notice) => this.append(agent.session, RECORD.stageQueued, { ...notice, at: Date.now() }),
      isLive: agent => this.isLive(agent),
      logger: {
        warn: (...args) => this.ctx.logger.warn(...args),
        error: (...args) => this.ctx.logger.error(...args),
      },
    })
  }

  async [Service.init]() {
    const ctx = this.ctx
    this.projection = await ctx.sessionProjections.register(forgeProjectionDefinition)

    ctx.systemPrompt.section({
      name: 'forge:policy',
      order: 520,
      text: context => {
        try {
          if (context.agent === undefined || !this.isRoot(context.agent)) return ''
          return this.active(context.agent.session) ? policyText({ maxStages: this.store.get().maxStages }) : ''
        } catch {
          return ''
        }
      },
    })

    ctx.on('agent/pre-step', async (payload, next) => {
      const { agent, signal } = payload
      // This is before step/start, prepareCall and the model stream. A child
      // id is registered before startActivation can enqueue its first step.
      if (!this.checkChildModel(payload)) return { kind: 'reject' }
      const decision = await next()
      if (decision.kind === 'reject' || signal.aborted) return decision
      // The mode switch itself needs no transcript notice: the /forge command
      // line already renders as a banner in the Chat, so only the queued
      // state record is committed here.
      const pending = this.pending.get(agent.session)
      if (pending !== undefined) {
        try {
          if (pending.active !== this.loggedActive(agent.session)) {
            this.append(agent.session, RECORD.mode, { active: pending.active })
          }
          this.pending.delete(agent.session)
        } catch (error) {
          ctx.logger.warn('forge-mode: failed to apply pending mode at pre-step %o', error)
          return decision
        }
      }
      try {
        this.reconcileInterrupted(agent)
      } catch (error) {
        ctx.logger.warn('forge-mode: interrupted reconciliation failed %o', error)
      }
      return decision
    })

    ctx.on('agent/created', ({ agent }) => {
      // DSH completes this hook before the reserved child starts its first step.
      const guard = this.modelGuards.get(agent.id)
      if (guard?.parent !== undefined && !guard.signal.aborted && this.ctx.agents.get(agent.id) === agent
        && agent.session.id === agent.id && agent.session.header.origin === 'subagent') {
        guard.unregisterReport = this.registerStageReport(agent, agent.id, guard)
      }
      try {
        this.reconcileInterrupted(agent)
      } catch (error) {
        ctx.logger.warn('forge-mode: created-agent reconciliation failed %o', error)
      }
      // A resumed session whose plan was already all-terminal (settled before
      // the reload) gets its all-settled notice back once.
      try {
        this.resumeNudge(agent)
      } catch (error) {
        ctx.logger.warn('forge-mode: resume nudge failed %o', error)
      }
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.scheduler.abortSession(agent.session, { preserveWaits: this.pluginAbort.signal.aborted })
    })
    ctx.on('session/event', (session, event) => {
      try {
        this.observeUserMessageForTitle(session, event)
      } catch (error) {
        ctx.logger.warn('forge-mode: session title observation failed %o', error)
      }
      this.observeSessionEvent(session, event)
      this.scheduleStageNotices(session, event)
    })

    this.registerCommands(ctx)
    this.registerTools(ctx)
    this.registerTypert(ctx)
    this.registerHttp(ctx)

    for (const agent of ctx.agents.list()) {
      try {
        this.reconcileInterrupted(agent)
      } catch {
        /* the agent may be mid-creation */
      }
      try {
        this.resumeNudge(agent)
      } catch {
        /* the agent may be mid-creation */
      }
    }

    ctx.effect(() => () => this.shutdown(), 'forge-mode: cleanup')

    ctx.logger.info?.(`[forge-mode] host ready v${VERSION}`)
    console.log(`[forge-mode] host ready v${VERSION}`)
  }

  /** Cordis awaits async disposers: drain captured exports before unloading. */
  async shutdown() {
    this.pluginAbort.abort()
    this.cancelFallbackQuestions()
    for (const timer of this.fallbackTimers) clearTimeout(timer)
    this.fallbackTimers.clear()
    for (const entry of this.nudgeRetryTimers.values()) clearTimeout(entry.timer)
    this.nudgeRetryTimers.clear()
    this.scheduler.abortAll()
    this.modelGuards.clear()
    this.routeCache.clear()
    this.pendingRequests.clear()
    // Export work was captured synchronously before publication completed.
    // Aborting new business must not discard those final queued records.
    while (this.exportTasks?.size) await Promise.allSettled([...this.exportTasks])
    const results = await this.artifactStore.flush()
    for (const result of results ?? []) if (!result.ok) this.ctx.logger.warn('forge-mode: final artifact flush failed %s', result.error)
    if (this.store.close() === false) this.ctx.logger.warn('forge-mode: final config flush failed %s', this.store.getError?.())
  }
}

installMethods(ForgeModeService,
  StateHost,
  ArtifactExportHost,
  ModelGuardHost,
  ModeHost,
  CommandHost,
  ToolHost,
  FallbackQuestionHost,
  DecisionHost,
  ModelCatalogHost,
  RemoteHost,
  NudgeHost,
  HttpHost,
)
