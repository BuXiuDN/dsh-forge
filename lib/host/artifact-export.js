/** Session-event observation and task-record (artifact) export. */

import { RECORD, NS } from '../events.js'
import { forgeProjectionDefinition } from '../projection.js'
import { errorText } from './shared.js'

export class ArtifactExportHost {
  observeSessionEvent(session, event) {
    // appendPluginRecord returns only a sequence number. The publication
    // supplies the exact immutable envelope, including its committed time.
    if (Object.values(RECORD).includes(event?.type) && event.type !== RECORD.artifacts) {
      this.exportArtifacts(session, event)
    }
    if ([RECORD.mode, RECORD.planConfirmed, RECORD.planDecision, RECORD.summaryDecision, RECORD.planProposed, RECORD.stageAction].includes(event?.type)) {
      this.cancelFallbackQuestions(session.id)
    }
    try {
      this.scheduleAttentionFallback(session, event)
    } catch (error) {
      this.ctx.logger.warn('forge-mode: attention fallback scheduling failed %o', error)
    }
    if (event?.type === 'turn/end' && event.data?.reason?.kind === 'aborted') {
      this.scheduler.abortSession(session)
    }
  }

  /** Snapshot synchronously, then write/append outside publication's guard. */
  exportArtifacts(session, event) {
    if (this.pluginAbort.signal.aborted || session.header?.origin === 'subagent' || this.artifactStore === undefined || this.store.get().artifacts?.enabled === false) return
    const snapshot = this.safeState(session)
    if (snapshot === null) return
    if (snapshot.plan === null || (event.data?.planId && event.data.planId !== snapshot.plan.planId)) return
    const artifacts = this.store.get().artifacts
    const task = Promise.resolve().then(async () => {
      const result = await this.artifactStore.writeSnapshot({
        workspace: session.header?.cwd, sessionId: session.id, state: snapshot, event, artifacts,
      })
      if (this.pluginAbort.signal.aborted) return
      this.recordArtifactResult(session, snapshot.plan.planId, result)
    }).catch(error => this.ctx.logger.warn('forge-mode: artifact export failed %o', error))
    this.exportTasks ??= new Set()
    this.exportTasks.add(task)
    void task.then(() => this.exportTasks.delete(task), () => this.exportTasks.delete(task))
  }

  /** User-requested recovery; reads only the official detached log observation. */
  async exportCurrentPlan(agent) {
    if (!this.isRoot(agent) || this.pluginAbort.signal.aborted) return { kind: 'error', text: this.hostText(agent, 'rootOnly') }
    const session = agent.session
    const current = this.safeState(session)
    if (!current?.plan) return { kind: 'error', text: this.hostText(agent, 'exportNoPlan') }
    const artifacts = this.store.get().artifacts
    if (artifacts?.enabled === false) return { kind: 'error', text: this.hostText(agent, 'exportDisabled') }
    const planId = current.plan.planId
    // Join hot exports first; never make manual replay a hot-path dependency.
    await Promise.allSettled([...(this.exportTasks ?? [])])
    if (this.pluginAbort.signal.aborted) return { kind: 'error', text: this.hostText(agent, 'rootOnly') }
    let replayed = 0
    let historyAvailable = false
    const task = (async () => {
      const query = this.ctx.get('sessionQuery')
      let events
      if (typeof query?.readSession === 'function') {
        try {
          const observation = await query.readSession(session.id)
          if (!Array.isArray(observation?.events)) throw new Error('Invalid session log observation')
          events = observation.events
          historyAvailable = events.some(event => event.type === RECORD.planProposed && event.data?.planId === planId)
        } catch (error) { this.ctx.logger.warn('forge-mode: export history unavailable %o', error) }
      }
      const inputs = []
      if (events) {
        let folded = forgeProjectionDefinition.init()
        for (const event of events) {
          folded = forgeProjectionDefinition.apply(folded, event)
          if (folded.plan?.planId !== planId || event.ignorable !== true || !event.type?.startsWith(NS)) continue
          replayed += 1
          inputs.push(this.artifactStore.writeSnapshot({ workspace: session.header?.cwd, sessionId: session.id, state: folded, event, artifacts }))
        }
      }
      // A newer hot event may have arrived while the detached log was read.
      // Finish with its current immutable state rather than a stale replay view.
      const latest = this.safeState(session)
      if (latest?.plan?.planId !== planId) return { kind: 'error', text: this.hostText(agent, 'exportChanged') }
      inputs.push(this.artifactStore.writeSnapshot({ workspace: session.header?.cwd, sessionId: session.id, state: latest, artifacts }))
      const results = [...await Promise.all(inputs), ...await this.artifactStore.flush()]
      const failure = results.find(result => !result.ok)
      const result = failure ?? [...results].reverse().find(result => result.directory) ?? { ok: true }
      this.recordArtifactResult(session, planId, result)
      if (failure) return { kind: 'error', text: failure.error ?? this.hostText(agent, 'docFailed') }
      const directory = result.directory ?? latest.artifacts?.directory ?? ''
      return { kind: 'success', text: this.hostText(agent, historyAvailable ? 'exportReplayed' : 'exportSnapshotOnly', { directory, count: replayed }) }
    })().catch(error => ({ kind: 'error', text: errorText(error) }))
    this.exportTasks ??= new Set()
    this.exportTasks.add(task)
    try { return await task } finally { this.exportTasks.delete(task) }
  }

  recordArtifactResult(session, planId, result) {
    if (this.pluginAbort.signal.aborted || result?.disabled) return
    const current = this.safeState(session)
    if (!current || current.plan?.planId !== planId) return
    const directory = result.directory ?? current.artifacts?.directory ?? ''
    const error = result.ok ? '' : result.error ?? this.hostText(null, 'docFailed')
    if (current.artifacts?.directory === directory && (current.artifacts?.error ?? '') === error) return
    this.append(session, RECORD.artifacts, { planId, directory, error, at: Date.now() })
    if (!result.ok) this.ctx.logger.warn('forge-mode: %s', error)
  }
}
