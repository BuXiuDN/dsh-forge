/** The `/forge` command, its subcommands and the no-Client text fallbacks. */

import { randomUUID } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { RECORD, planProposedData } from '../events.js'
import { memoryForPlan } from '../memory.js'
import { normalizePlan } from '../plan.js'
import { PACKAGE } from '../typert-spec.js'
import { selectedStages, statusOf } from '../scheduler.js'

const SUBCOMMANDS = new Set([
  'help', 'status', 'doctor', 'wake', 'export', 'off',
  'queue', 'replan', 'accept', 'retest', 'rework', 'use',
  'retry', 'skip', 'continue', 'stop', 'accept-model', 'retry-model',
])

const STAGE_COMMANDS = new Set(['retry', 'skip', 'continue', 'stop', 'accept-model', 'retry-model'])

export class CommandHost {
  registerCommands(ctx) {
    ctx.inject(['commands'], commandCtx => {
      commandCtx.commands.register({
        definitionId: PACKAGE,
        name: 'forge',
        description: this.hostText(null, 'commandDesc'),
        input: { hint: this.hostText(null, 'commandHint'), attachments: true },
        handler: ({ agent, rawInput, attachments, commandId }) => this.command(agent, rawInput.trim(), attachments, commandId),
      })
    })
  }

  command(agent, message, attachments = [], commandId) {
    const text = String(message ?? '').trim()
    const [, name, arg] = /^([^\s]*)([\s\S]*)$/.exec(text)
    if (SUBCOMMANDS.has(name)) return this.subcommand(agent, name, arg.trim(), attachments, commandId)
    return this.request(agent, text, attachments)
  }

  subcommand(agent, name, arg, attachments, commandId) {
    // Read-only diagnostics keep working in a subagent chat; every mutation
    // below checks the root session itself.
    if (['help', 'status', 'doctor', 'wake', 'export'].includes(name)) {
      if (attachments.length) return { kind: 'error', text: this.hostText(agent, 'offAttachments') }
      if (name === 'help') return { kind: 'success', text: this.hostText(agent, 'help') }
      if (name === 'export') return this.exportCurrentPlan(agent)
      if (name === 'doctor') return { kind: 'success', text: arg === '--json' ? this.doctorJson() : this.doctorText(agent) }
      if (name === 'status') return { kind: 'success', text: this.statusText(agent, this.safeState(agent.session)) }
      const state = this.safeState(agent.session)
      return this.wakeSummary(agent, state?.plan?.planId).then(result => ({
        kind: result.status === 'accepted' ? 'success' : 'error',
        text: result.status === 'accepted' ? this.hostText(agent, 'wakeRequested') : (result.reason ?? this.hostText(agent, 'wakeUnavailable')),
      }))
    }
    if (!this.isRoot(agent)) return { kind: 'error', text: this.hostText(agent, 'rootOnly') }
    if (name === 'use') return this.useTemplate(agent, arg, attachments, commandId)
    if (name === 'off') {
      if (attachments.length > 0) return { kind: 'error', text: this.hostText(agent, 'offAttachments') }
      this.pendingRequests.delete(agent.session.id)
      const outcome = this.set(agent, false)
      if (outcome === 'failed') return { kind: 'error', text: this.hostText(agent, 'offFailed') }
      return {
        kind: 'success',
        text: outcome === 'queued' ? this.hostText(agent, 'offQueued') : this.hostText(agent, 'offDone'),
      }
    }
    if (name === 'queue') return this.queueRequest(agent, arg, attachments)
    if (name === 'replan') return this.replanRequest(agent, arg, attachments)
    if (name === 'accept') return this.acceptSummary(agent)
    if (name === 'retest' || name === 'rework') return this.summaryCommand(agent, name, arg)
    if (STAGE_COMMANDS.has(name)) return this.stageCommand(agent, name, arg)
    return { kind: 'error', text: this.hostText(agent, 'cmdUnknown') }
  }

  /** Load a reusable plan as a local draft; no model call or stage launch. */
  useTemplate(agent, arg, attachments, commandId) {
    const fail = key => ({ kind: 'error', text: this.hostText(agent, key) })
    if (!this.isLive(agent)) return fail('liveRoot')
    const config = this.store.get()
    if (!config.enabled) return fail('disabled')
    if (attachments.length > 0) return fail('templateNoAttachments')
    if (typeof commandId !== 'string' || commandId === '') return fail('templateNeedsCommand')
    const pieces = /^("[^"\r\n]+"|[^\s"]+)(?:\s+([\s\S]*))?$/.exec(arg)
    if (pieces === null) return fail('templateUsage')
    const state = this.safeState(agent.session)
    if (state === null || this.roundRunning(state) || this.summaryPending(state)
      || (state.plan?.confirmed === null && !state.plan.closed) || this.pendingRequests.has(agent.session.id) || state.queuedRequest) return fail('existingPlan')
    if (this.ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq !== null) return fail('templateNeedsIdle')
    const name = pieces[1].replace(/^"|"$/g, '')
    try {
      const item = this.templates.get(name)
      if (item === null) return fail('templateNotFound')
      const goal = pieces[2]?.trim() || item.name
      const { plan, problems, warnings } = normalizePlan({ goal, acceptance: item.acceptance, stages: item.stages }, { maxStages: config.maxStages })
      if (problems.length) return fail('templateIncompatible')
      const result = this.set(agent, true)
      if (result === 'failed' || result === 'queued') return fail('onFailed')
      const planId = 'plan-' + randomUUID()
      this.append(agent.session, RECORD.planProposed, planProposedData({
        planId, callId: commandId, goal: plan.goal, acceptance: plan.acceptance, stages: plan.stages,
        template: { name: item.name, selected: item.stages.filter(stage => stage.selected).map(stage => stage.id) },
        warnings: warnings.map(warning => this.hostText(agent, warning.code, warning)),
        memory: memoryForPlan(config.memory, config.presets, plan.stages),
      }))
      this.scheduleTextFallback(agent, planId)
      return { kind: 'success', text: this.hostText(agent, 'templateDraftReady', { name: item.name }) }
    } catch (error) {
      this.ctx.logger.warn('forge-mode: could not load a plan template %o', error)
      return fail('templateUnavailable')
    }
  }

  /** A `/forge <task>` line: start normally, or offer the round actions. */
  request(agent, message, attachments) {
    if (!this.isRoot(agent)) return { kind: 'error', text: this.hostText(agent, 'rootOnly') }
    if (!this.store.get().enabled) return { kind: 'error', text: this.hostText(agent, 'disabled') }
    const state = this.safeState(agent.session)
    if (message !== '' || attachments.length > 0) {
      if (state !== null && this.summaryPending(state)) {
        this.pendingRequests.set(agent.session.id, { message, attachments })
        return {
          kind: 'success',
          text: [this.hostText(agent, 'summaryPendingReply'), this.hostText(agent, 'summaryPendingActions')].join('\n'),
        }
      }
      if (state !== null && this.roundRunning(state)) {
        this.pendingRequests.set(agent.session.id, { message, attachments })
        const counts = this.progressCounts(state)
        return {
          kind: 'success',
          text: [
            this.hostText(agent, 'runningReply', { goal: state.plan.goal, ...counts }),
            this.hostText(agent, 'runningActions'),
          ].join('\n'),
        }
      }
    }
    const outcome = this.set(agent, true)
    if (outcome === 'failed') return { kind: 'error', text: this.hostText(agent, 'onFailed') }
    if ((message !== '' || attachments.length > 0) && !this.deliverRequest(agent, message, attachments)) {
      return { kind: 'error', text: this.hostText(agent, 'cmdRequestNotDelivered') }
    }
    // The request is the first real requirement: a legacy Forge-marked title
    // must not stay on the session.
    if (message !== '') this.repairSessionTitle(agent.session, message)
    return {
      kind: 'success',
      text: outcome === 'queued' ? this.hostText(agent, 'onQueued') : this.hostText(agent, 'onDone'),
    }
  }

  /** `/forge queue`: durably queue the request for after this round. */
  queueRequest(agent, message, attachments = []) {
    const state = this.safeState(agent.session)
    if (state === null || !this.roundRunning(state)) {
      return { kind: 'error', text: this.hostText(agent, 'cmdQueueNeedsRunning') }
    }
    const pending = this.pendingRequests.get(agent.session.id)
    if (attachments.length > 0 || (message === '' && (pending?.attachments?.length ?? 0) > 0)) {
      return { kind: 'error', text: this.hostText(agent, 'cmdRoundAttachments') }
    }
    const text = message !== '' ? message : (pending?.message ?? '')
    if (text === '') {
      return { kind: 'error', text: this.hostText(agent, 'cmdNoPendingRequest') }
    }
    try {
      this.append(agent.session, RECORD.queuedRequest, {
        planId: state.plan.planId, message: text, at: Date.now(),
      })
    } catch (error) {
      this.ctx.logger.warn('forge-mode: failed to queue the request %o', error)
      return { kind: 'error', text: this.hostText(agent, 'cmdRequestNotQueued') }
    }
    this.pendingRequests.delete(agent.session.id)
    return { kind: 'success', text: this.hostText(agent, 'cmdQueued') }
  }

  /** `/forge replan`: stop the current plan and replan with the request. */
  async replanRequest(agent, message, attachments = []) {
    const state = this.safeState(agent.session)
    if (state === null || !this.roundRunning(state)) {
      return { kind: 'error', text: this.hostText(agent, 'cmdReplanNeedsRunning') }
    }
    const pending = this.pendingRequests.get(agent.session.id)
    if (attachments.length > 0 || (message === '' && (pending?.attachments?.length ?? 0) > 0)) {
      return { kind: 'error', text: this.hostText(agent, 'cmdRoundAttachments') }
    }
    const text = message !== '' ? message : (pending?.message ?? '')
    if (text === '') return { kind: 'error', text: this.hostText(agent, 'cmdNoPendingRequest') }
    const planId = state.plan.planId
    const stopped = await this.stageAction(agent, planId, '*', 'stop')
    if (stopped.status !== 'accepted') return { kind: 'error', text: stopped.reason ?? this.hostText(agent, 'cmdUnknown') }
    const result = await this.decide(agent, planId, { kind: 'replan', feedback: text })
    if (result.status === 'accepted') this.pendingRequests.delete(agent.session.id)
    return result.status === 'accepted'
      ? { kind: 'success', text: this.hostText(agent, 'cmdReplanStarted') }
      : { kind: 'error', text: result.reason ?? this.hostText(agent, 'cmdUnknown') }
  }

  /** `/forge accept`: accept the summary, then start a queued/pending request. */
  async acceptSummary(agent) {
    const state = this.safeState(agent.session)
    if (state === null || !this.summaryPending(state)) {
      return { kind: 'error', text: this.hostText(agent, 'cmdNoSummaryPending') }
    }
    const result = await this.summaryDecision(agent, state.plan.planId, { kind: 'accepted' })
    if (result.status !== 'accepted') return { kind: 'error', text: result.reason ?? this.hostText(agent, 'cmdUnknown') }
    if (result.delivered === false) {
      return {
        kind: 'success',
        text: [this.hostText(agent, 'cmdAccepted'), this.hostText(agent, 'cmdQueuedDeliveryFailed')].join('\n'),
      }
    }
    return {
      kind: 'success',
      text: result.delivered === true ? this.hostText(agent, 'cmdAcceptedAndStarted') : this.hostText(agent, 'cmdAccepted'),
    }
  }

  summaryCommand(agent, name, arg) {
    const state = this.safeState(agent.session)
    if (state === null || !this.summaryPending(state)) {
      return { kind: 'error', text: this.hostText(agent, 'cmdNoSummaryPending') }
    }
    if (arg === '') {
      return { kind: 'error', text: this.hostText(agent, name === 'retest' ? 'cmdUsageRetest' : 'cmdUsageRework') }
    }
    const decision = name === 'retest'
      ? { kind: 'retest', extraChecks: arg.split(/\r?\n/).map(line => line.trim()).filter(Boolean) }
      : { kind: 'rework', note: arg }
    return Promise.resolve(this.summaryDecision(agent, state.plan.planId, decision)).then(result => this.outcome(agent, result,
      name === 'retest' ? 'cmdRetestAccepted' : 'cmdReworkAccepted'))
  }

  stageCommand(agent, name, arg) {
    const state = this.safeState(agent.session)
    const confirmed = state?.plan?.confirmed
    if (state === null || confirmed === null || confirmed === undefined) {
      return { kind: 'error', text: this.hostText(agent, 'cmdNoPlan') }
    }
    if (name === 'stop') {
      return Promise.resolve(this.stageAction(agent, state.plan.planId, '*', 'stop'))
        .then(result => this.outcome(agent, result, 'cmdStopAccepted'))
    }
    const [stageId, ...rest] = arg.split(/\s+/)
    const note = rest.join(' ').trim()
    if (stageId === undefined || stageId === '') {
      return { kind: 'error', text: this.hostText(agent, 'cmdUsageStage', { command: name }) }
    }
    const stage = confirmed.stages.find(candidate => candidate.id === stageId)
    const run = state.runs?.[stageId]
    const action = name
    let route = null
    if (name === 'accept-model') route = run?.actualRoute ?? null
    if (name === 'retry-model') route = run?.expectedRoute ?? stage?.expectedRoute ?? stage?.route ?? null
    const success = {
      retry: 'cmdRetryAccepted', skip: 'cmdSkipAccepted', continue: 'cmdContinueAccepted',
      'accept-model': 'cmdAcceptModelAccepted', 'retry-model': 'cmdRetryModelAccepted',
    }[action]
    return Promise.resolve(this.stageAction(agent, state.plan.planId, stageId, action, route, name === 'retry' ? note : undefined))
      .then(result => this.outcome(agent, result, success, { stageId }))
  }

  outcome(agent, result, successKey, values = {}) {
    if (result.status === 'accepted') {
      const warnings = Array.isArray(result.warnings) && result.warnings.length > 0
        ? '\n' + result.warnings.map(item => `- ${item}`).join('\n')
        : ''
      return { kind: 'success', text: this.hostText(agent, successKey, values) + warnings }
    }
    return { kind: 'error', text: result.reason ?? this.hostText(agent, 'cmdUnknown') }
  }

  summaryPending(state) {
    return state.summary !== null && state.decided === null
  }

  /** A confirmed, open round that is still executing or waiting for its summary. */
  roundRunning(state) {
    const plan = state.plan
    if (plan === null || plan.closed || plan.confirmed === null || plan.confirmed === undefined) return false
    if (state.decided !== null && state.decided.decision !== 'retest') return false
    return true
  }

  progressCounts(state) {
    const confirmed = state.plan?.confirmed
    const counts = {
      total: 0, completed: 0, failed: 0, running: 0, waiting: 0,
      blocked: 0, attention: 0, pending: 0, skipped: 0,
    }
    for (const stage of selectedStages(confirmed)) {
      counts.total += 1
      const status = statusOf(confirmed, state.runs ?? {}, stage.id)
      if (status === 'completed') counts.completed += 1
      else if (status === 'failed' || status === 'interrupted') counts.failed += 1
      else if (status === 'running') counts.running += 1
      else if (status === 'waiting_model') counts.waiting += 1
      else if (status === 'blocked') counts.blocked += 1
      else if (status === 'needs_attention') counts.attention += 1
      else if (status === 'skipped') counts.skipped += 1
      else counts.pending += 1
    }
    return counts
  }

  progressText(state, agent) {
    const counts = this.progressCounts(state)
    const parts = [this.hostText(agent, 'statusProgress', counts)]
    const order = [
      ['failed', 'statusCountFailed'], ['running', 'statusCountRunning'],
      ['waiting', 'statusCountWaiting'], ['blocked', 'statusCountBlocked'],
      ['attention', 'statusCountAttention'], ['pending', 'statusCountPending'],
      ['skipped', 'statusCountSkipped'],
    ]
    for (const [key, localeKey] of order) {
      if (counts[key] > 0) parts.push(this.hostText(agent, localeKey, { count: counts[key] }))
    }
    return parts.join(this.hostText(agent, 'listSeparator'))
  }

  nextStep(agent, state) {
    if (state === null || state.active !== true) return this.hostText(agent, 'nextEnable')
    const plan = state.plan
    if (plan === null) return this.hostText(agent, 'nextDescribe')
    if (this.summaryPending(state)) return this.hostText(agent, 'nextSummary')
    if (plan.confirmed === null || plan.confirmed === undefined) return this.hostText(agent, 'nextConfirm')
    if (plan.closed) return this.hostText(agent, 'nextNewTask')
    const counts = this.progressCounts(state)
    if (counts.waiting > 0) return this.hostText(agent, 'nextWaitingModel')
    if (counts.failed > 0) return this.hostText(agent, 'nextFailed')
    if (counts.attention > 0) return this.hostText(agent, 'nextAttention')
    if (counts.running > 0 || counts.pending > 0) return this.hostText(agent, 'nextRunning')
    return this.hostText(agent, 'nextSettled')
  }

  statusText(agent, state) {
    const lines = [this.hostText(agent, 'statusHeader', {
      state: state?.active === true ? this.hostText(agent, 'statusOn') : this.hostText(agent, 'statusOff'),
    })]
    const plan = state?.plan ?? null
    if (plan === null) {
      lines.push(this.hostText(agent, 'statusNoPlan'))
    } else {
      const progress = plan.confirmed === null || plan.confirmed === undefined
        ? this.hostText(agent, 'statusProposed', { count: plan.stages.length })
        : this.progressText(state, agent)
      lines.push(this.hostText(agent, 'statusPlan', { goal: plan.goal, progress }))
      if (plan.closed === true) lines.push(this.hostText(agent, 'statusClosed'))
      else if (this.summaryPending(state)) lines.push(this.hostText(agent, 'statusSummaryPending'))
    }
    lines.push(this.hostText(agent, 'statusNext', { next: this.nextStep(agent, state) }))
    return lines.join('\n')
  }

  doctorText(agent) {
    const health = this.health()
    const mark = value => value === true ? '✓' : '✗'
    const lines = [
      this.hostText(agent, 'doctorHeader'),
      this.hostText(agent, 'doctorReady', { ready: mark(health.ready) }),
    ]
    const capabilities = [
      ['capProjection', health.capabilities?.projection],
      ['capAuthenticatedHttp', health.capabilities?.authenticatedHttp],
      ['capCommands', health.capabilities?.commands],
      ['capSubagents', health.capabilities?.subagents],
      ['capLlm', health.capabilities?.llm],
      ['capUserQuestions', health.userQuestions],
    ]
    for (const [key, value] of capabilities) {
      lines.push(this.hostText(agent, 'doctorCapability', { mark: mark(value), label: this.hostText(agent, key) }))
    }
    lines.push(this.hostText(agent, 'doctorRpc', { rpc: health.rpc }))
    if (health.warnings.length > 0) {
      lines.push(this.hostText(agent, 'doctorWarnings'))
      for (const warning of health.warnings) lines.push(`- ${warning}`)
    }
    lines.push(this.hostText(agent, 'doctorLeases'))
    const leases = this.writeLeases().leases
    if (leases.length === 0) lines.push(this.hostText(agent, 'doctorNoLeases'))
    else for (const lease of leases) lines.push(this.leaseText(agent, lease))
    lines.push(this.hostText(agent, 'doctorRawHint'))
    return lines.join('\n')
  }

  doctorJson() {
    return JSON.stringify({ ...this.health(), leases: this.writeLeases().leases }, null, 2)
  }

  leaseText(agent, lease) {
    const seconds = Math.max(0, Math.round((lease.heldMs ?? 0) / 1000))
    const state = lease.stopped === true
      ? this.hostText(agent, 'doctorLeaseStopped')
      : lease.running === true ? this.hostText(agent, 'doctorLeaseRunning') : ''
    return this.hostText(agent, 'doctorLease', {
      planId: lease.planId, stageId: lease.stageId, seconds, state,
    })
  }

  /** Steer a queued/new request as a real user message. */
  deliverRequest(agent, text, attachments = []) {
    if (text === '' && attachments.length === 0) return false
    try {
      agent.steer(createUserMessage({
        content: [
          ...attachments,
          ...(text === '' ? [] : [{ type: 'text', text }]),
        ],
        source: { kind: 'user' },
      }))
      return true
    } catch (error) {
      this.ctx.logger.warn('forge-mode: request delivery failed %o', error)
      return false
    }
  }

  /**
   * Deliver a request queued during the round once that round is decided.
   * A pending in-memory request (typed while the summary was pending) wins
   * over the durable queue, but both are sent together in one message.
   */
  deliverQueuedRequests(agent) {
    const state = this.safeState(agent.session)
    if (state === null || !this.active(agent.session)) return null
    const closed = state.decided?.decision === 'accepted'
      || (state.plan?.closed === true && state.decided === null)
    if (!closed) return null
    const queued = state.queuedRequest ?? null
    const pending = this.pendingRequests.get(agent.session.id) ?? null
    if (queued === null && pending === null) return null
    const text = [queued?.message, pending?.message].filter(item => typeof item === 'string' && item !== '').join('\n\n')
    if (!this.deliverRequest(agent, text, pending?.attachments ?? [])) return { ok: false }
    if (queued !== null) {
      try {
        this.append(agent.session, RECORD.queuedRequest, { planId: queued.planId, message: '', at: Date.now() })
      } catch (error) {
        this.ctx.logger.warn('forge-mode: failed to clear the queued request %o', error)
      }
    }
    this.pendingRequests.delete(agent.session.id)
    return { ok: true, text }
  }
}
