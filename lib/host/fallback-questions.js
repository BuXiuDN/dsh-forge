/** Text fallbacks through `userQuestions` when no Client card is present. */

import { RECORD, stageAttention } from '../events.js'
import { stageById } from '../plan.js'
import { blockedBy, selectedStages, statusOf } from '../scheduler.js'

const TEXT_FALLBACK_MS = 30_000

export class FallbackQuestionHost {
  /* ------------------------------------------------------- text fallbacks */

  schedule(timer) {
    timer.unref?.()
    this.fallbackTimers.add(timer)
    return timer
  }

  /** Schedule once per session/key, so repeated events do not stack timers. */
  scheduleOnce(agent, key, callback) {
    this.fallbackSchedules ??= new Map()
    const full = `${agent.session.id}:${key}`
    if (this.fallbackSchedules.has(full)) return
    const timer = setTimeout(() => {
      this.fallbackSchedules.delete(full)
      this.fallbackTimers.delete(timer)
      callback()
    }, TEXT_FALLBACK_MS)
    this.schedule(timer)
    this.fallbackSchedules.set(full, timer)
  }

  scheduleTextFallback(agent, planId) {
    if (this.clientCount(agent.session.id) > 0) return
    this.scheduleOnce(agent, `stages:${planId}`, () => { void this.askStages(agent, planId) })
  }

  async askStages(agent, planId) {
    if (this.clientCount(agent.session.id) > 0) return
    const state = this.safeState(agent.session)
    if (state === null) return
    const plan = state.plan
    if (plan === null || plan.planId !== planId || plan.confirmed !== null || plan.closed) return
    const questions = this.ctx.get('userQuestions')
    if (questions === undefined) {
      this.ctx.logger.warn('forge-mode: no userQuestions channel for the text fallback')
      return
    }
    try {
      const answer = await questions.ask({
        questions: [{
          id: 'forge-stages',
          header: this.hostText(agent, 'planTitle'),
          question: this.hostText(agent, 'selectStages'),
          detail: this.planMarkdown(plan),
          options: plan.stages.map(stage => ({ label: stage.id, description: stage.title })),
          multiSelect: true,
        }],
        agent,
        signal: this.questionSignal(agent, 'plan'),
      })
      const item = answer.answers.find(entry => entry.id === 'forge-stages')
      if (this.clientCount(agent.session.id) > 0) return
      const latest = this.state(agent.session).plan
      if (latest === null || latest.planId !== planId || latest.confirmed !== null || latest.closed) return
      const selected = new Set(item?.selected ?? [])
      if (selected.size === 0) {
        await this.decide(agent, planId, { kind: 'cancel' })
        return
      }
      // Pull in dependencies so the Host's consistency check accepts the selection.
      const addDependencies = id => {
        const stage = stageById(plan.stages, id)
        for (const dep of stage?.dependencies ?? []) {
          if (selected.has(dep)) continue
          selected.add(dep)
          addDependencies(dep)
        }
      }
      for (const id of [...selected]) addDependencies(id)
      const stages = plan.stages.map(stage => ({ id: stage.id, selected: selected.has(stage.id), route: null }))
      await this.decide(agent, planId, { kind: 'start', stages, acceptance: plan.acceptance })
    } catch (error) {
      if (error?.code !== 'ASK_CANCELLED') this.ctx.logger.warn('forge-mode: stage question failed %o', error)
    }
  }

  scheduleSummaryFallback(agent, planId) {
    if (this.clientCount(agent.session.id) > 0) return
    this.scheduleOnce(agent, `summary:${planId}`, () => { void this.askSummary(agent, planId) })
  }

  async askSummary(agent, planId) {
    if (this.clientCount(agent.session.id) > 0) return
    const state = this.safeState(agent.session)
    if (state === null) return
    if (state.summary === null || state.summary.planId !== planId || state.decided !== null) return
    const questions = this.ctx.get('userQuestions')
    if (questions === undefined) return
    const signal = this.questionSignal(agent, 'summary')
    try {
      let lastChoice = ''
      // A retest/rework without a note is not silently ignored (P1-9): ask
      // again with a specific hint instead of dropping the decision.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const answer = await questions.ask({
          questions: [{
            id: 'forge-summary',
            header: this.hostText(agent, 'summaryTitle'),
            question: attempt === 0
              ? this.hostText(agent, 'summaryQuestion')
              : this.hostText(agent, lastChoice === this.hostText(agent, 'retest') ? 'summaryRetestNeedNote' : 'summaryReworkNeedNote'),
            detail: this.summaryMarkdown(state.summary, agent),
            options: [
              { label: this.hostText(agent, 'accept'), description: this.hostText(agent, 'acceptHint') },
              { label: this.hostText(agent, 'retest'), description: this.hostText(agent, 'retestHint') },
              { label: this.hostText(agent, 'rework'), description: this.hostText(agent, 'reworkHint') },
            ],
            multiSelect: false,
          }],
          agent,
          signal,
        })
        if (this.clientCount(agent.session.id) > 0) return
        const latest = this.state(agent.session)
        if (latest.summary === null || latest.summary.planId !== planId || latest.decided !== null) return
        const item = answer.answers.find(entry => entry.id === 'forge-summary')
        const choice = item?.selected?.[0] ?? ''
        const custom = String(item?.custom ?? '').trim()
        if (choice === this.hostText(agent, 'accept')) {
          await this.summaryDecision(agent, planId, { kind: 'accepted' })
          return
        }
        if (choice === this.hostText(agent, 'retest')) {
          if (custom === '') {
            lastChoice = choice
            if (attempt < 2) continue
            return
          }
          await this.summaryDecision(agent, planId, {
            kind: 'retest', extraChecks: custom.split('\n').map(line => line.trim()).filter(Boolean),
          })
          return
        }
        if (choice === this.hostText(agent, 'rework')) {
          if (custom === '') {
            lastChoice = choice
            if (attempt < 2) continue
            return
          }
          await this.summaryDecision(agent, planId, { kind: 'rework', note: custom })
          return
        }
        return
      }
    } catch (error) {
      if (error?.code !== 'ASK_CANCELLED') this.ctx.logger.warn('forge-mode: summary question failed %o', error)
    }
  }

  /* ------------------------------------------------- state-driven fallback */

  /**
   * A state that needs the user's decision and has no Client card: schedule
   * one text question (P1-9). The question is asked for the session that owns
   * the state, never for another session whose Client is online.
   */
  scheduleAttentionFallback(session, event) {
    if (event === null || typeof event !== 'object') return
    if (![RECORD.stageSettled, RECORD.stageModelCheck, RECORD.nudgeExhausted].includes(event.type)) return
    if (session.header?.origin === 'subagent') return
    if (this.clientCount(session.id) > 0) return
    const agent = this.ctx.agents.get(session.id)
    if (agent === undefined || !this.isLive(agent)) return
    const state = this.safeState(session)
    if (state === null || state.active !== true || state.plan === null || state.plan.closed === true) return
    // A nudge failure with an actionable summary is the summary question;
    // without a summary it is its own "wake or stop" question.
    if (event.type === RECORD.nudgeExhausted && state.summary !== null && state.decided === null) {
      this.scheduleSummaryFallback(agent, state.plan.planId)
      return
    }
    if (this.attentionTarget(state) === null) return
    this.scheduleOnce(agent, 'attention', () => { void this.askAttention(agent) })
  }

  /** Ask about the first stage (or nudge failure) that needs a decision. */
  async askAttention(agent) {
    if (this.clientCount(agent.session.id) > 0) return
    const state = this.safeState(agent.session)
    if (state === null || state.active !== true) return
    const target = this.attentionTarget(state)
    if (target === null) return
    if (target.kind === 'nudge') return this.askNudgeAttention(agent, state, target)
    return this.askStageAttention(agent, state, target)
  }

  /** The first actionable state, or null. */
  attentionTarget(state) {
    const plan = state.plan
    const confirmed = plan?.confirmed
    if (plan === null || plan.closed === true || confirmed === null || confirmed === undefined) return null
    const runs = state.runs ?? {}
    const stages = selectedStages(confirmed)
    for (const stage of stages) {
      if (runs[stage.id]?.status === 'waiting_model') {
        return { kind: 'waiting', planId: plan.planId, stage, run: runs[stage.id] }
      }
    }
    const blocked = stages.filter(stage => statusOf(confirmed, runs, stage.id) === 'blocked')
    for (const stage of stages) {
      const status = statusOf(confirmed, runs, stage.id)
      if (status === 'failed' || status === 'interrupted') {
        return { kind: 'failed', planId: plan.planId, stage, run: runs[stage.id], blocked: blocked.map(item => item.id) }
      }
    }
    for (const stage of stages) {
      if (statusOf(confirmed, runs, stage.id) === 'needs_attention') {
        return { kind: 'attention', planId: plan.planId, stage, run: runs[stage.id], blocked: blocked.map(item => item.id) }
      }
    }
    if (blocked.length > 0) {
      const stage = blocked[0]
      const blockerId = blockedBy(confirmed, runs, stage.id)
      const blocker = confirmed.stages.find(candidate => candidate.id === blockerId) ?? stage
      return { kind: 'failed', planId: plan.planId, stage: blocker, run: runs[blocker.id], blocked: blocked.map(item => item.id) }
    }
    if (state.nudgeFailure !== null && state.summary === null) {
      return { kind: 'nudge', planId: plan.planId }
    }
    return null
  }

  async askStageAttention(agent, state, target) {
    const questions = this.ctx.get('userQuestions')
    if (questions === undefined) return
    const options = this.attentionOptions(agent, target)
    if (options.length === 0) return
    const signal = this.questionSignal(agent, 'attention')
    try {
      const answer = await questions.ask({
        questions: [{
          id: 'forge-attention',
          header: this.hostText(agent, 'fallbackAttentionTitle'),
          question: this.attentionQuestion(agent, target),
          detail: this.attentionMarkdown(agent, state, target),
          options,
          multiSelect: false,
        }],
        agent,
        signal,
      })
      if (this.clientCount(agent.session.id) > 0) return
      const latest = this.safeState(agent.session)
      if (latest === null) return
      const current = this.attentionTarget(latest)
      if (current === null || current.kind !== target.kind || current.stage?.id !== target.stage?.id) return
      const item = answer.answers.find(entry => entry.id === 'forge-attention')
      const choice = item?.selected?.[0] ?? ''
      const custom = String(item?.custom ?? '').trim()
      await this.applyAttentionChoice(agent, latest, current, choice, custom)
    } catch (error) {
      if (error?.code !== 'ASK_CANCELLED') this.ctx.logger.warn('forge-mode: attention question failed %o', error)
    }
  }

  attentionOptions(agent, target) {
    if (target.kind === 'waiting') {
      const options = []
      if (target.run?.actualRoute !== null && target.run?.actualRoute !== undefined && target.run?.modelCheck !== 'unavailable') {
        options.push({ label: this.hostText(agent, 'fallbackAcceptModel') })
      }
      if (target.run?.expectedRoute !== null && target.run?.expectedRoute !== undefined) {
        options.push({ label: this.hostText(agent, 'fallbackRetryModel') })
      }
      options.push({ label: this.hostText(agent, 'fallbackSkip') }, { label: this.hostText(agent, 'fallbackStop') })
      return options
    }
    if (target.kind === 'failed') {
      return [
        { label: this.hostText(agent, 'fallbackRetry') },
        { label: this.hostText(agent, 'fallbackSkip') },
        { label: this.hostText(agent, 'fallbackStop') },
      ]
    }
    return [
      { label: this.hostText(agent, 'fallbackContinue') },
      { label: this.hostText(agent, 'fallbackRetry') },
      { label: this.hostText(agent, 'fallbackSkip') },
      { label: this.hostText(agent, 'fallbackStop') },
    ]
  }

  attentionQuestion(agent, target) {
    const stage = target.stage.title === target.stage.id ? target.stage.id : `${target.stage.title}（${target.stage.id}）`
    if (target.kind === 'waiting') {
      if (target.run?.modelCheck === 'unavailable' || target.run?.actualRoute === null || target.run?.actualRoute === undefined) {
        return this.hostText(agent, 'fallbackWaitingUnavailable', { stage })
      }
      return this.hostText(agent, 'fallbackWaiting', {
        stage, actual: this.routeLabel(target.run.actualRoute), expected: this.routeLabel(target.run.expectedRoute),
      })
    }
    if (target.kind === 'failed') {
      const reason = target.run?.diagnostic ?? target.run?.stopReason ?? ''
      return this.hostText(agent, 'fallbackFailed', { stage, reason })
    }
    return this.hostText(agent, 'fallbackAttention', { stage })
  }

  routeLabel(route) {
    if (route === null || route === undefined) return '-'
    return [route.provider, route.model, route.reasoningEffort].filter(Boolean).join('/')
  }

  attentionMarkdown(agent, state, target) {
    const lines = []
    if (target.stage !== undefined) {
      lines.push(`## ${target.stage.title} (${target.stage.id})`)
      lines.push(target.stage.description ?? '')
    }
    if (target.kind === 'waiting') {
      lines.push(this.hostText(agent, 'fallbackWaiting', {
        stage: target.stage.id, actual: this.routeLabel(target.run?.actualRoute), expected: this.routeLabel(target.run?.expectedRoute),
      }))
    }
    if (target.kind === 'failed') {
      if (target.run?.diagnostic !== undefined) lines.push(target.run.diagnostic)
      if (target.blocked?.length > 0) lines.push(this.hostText(agent, 'fallbackBlocked', { stages: target.blocked.join(', ') }))
    }
    if (target.kind === 'attention') {
      if (stageAttention(target.run) === 'no_report') lines.push(this.hostText(agent, 'fallbackNoReport'))
      const failed = (target.run?.checks ?? []).filter(check => check.status === 'failed').map(check => check.text).filter(Boolean)
      if (failed.length > 0) lines.push(this.hostText(agent, 'fallbackFailedChecks', { checks: failed.join('; ') }))
    }
    return lines.filter(line => line !== '').join('\n')
  }

  async applyAttentionChoice(agent, state, target, choice, custom) {
    const planId = target.planId
    const stageId = target.stage.id
    const accept = this.hostText(agent, 'fallbackAcceptModel')
    const retry = this.hostText(agent, 'fallbackRetry')
    const skip = this.hostText(agent, 'fallbackSkip')
    const stop = this.hostText(agent, 'fallbackStop')
    const continuePast = this.hostText(agent, 'fallbackContinue')
    const retryModel = this.hostText(agent, 'fallbackRetryModel')
    if (choice === stop) {
      await this.stageAction(agent, planId, '*', 'stop')
      return
    }
    if (choice === skip) {
      await this.stageAction(agent, planId, stageId, 'skip')
      return
    }
    if (target.kind === 'waiting') {
      if (choice === accept) {
        await this.stageAction(agent, planId, stageId, 'accept-model', target.run.actualRoute)
        return
      }
      if (choice === retryModel) {
        const route = target.run?.expectedRoute ?? target.stage.expectedRoute ?? target.stage.route ?? null
        await this.stageAction(agent, planId, stageId, 'retry-model', route)
      }
      return
    }
    if (choice === continuePast) {
      await this.stageAction(agent, planId, stageId, 'continue')
      return
    }
    if (choice === retry) {
      await this.stageAction(agent, planId, stageId, 'retry', null, custom)
    }
  }

  async askNudgeAttention(agent, state, target) {
    const questions = this.ctx.get('userQuestions')
    if (questions === undefined) return
    const signal = this.questionSignal(agent, 'attention')
    try {
      const answer = await questions.ask({
        questions: [{
          id: 'forge-attention',
          header: this.hostText(agent, 'fallbackAttentionTitle'),
          question: this.hostText(agent, 'fallbackNudge'),
          detail: state.nudgeFailure?.reason ?? '',
          options: [
            { label: this.hostText(agent, 'fallbackWake') },
            { label: this.hostText(agent, 'fallbackStop') },
          ],
          multiSelect: false,
        }],
        agent,
        signal,
      })
      if (this.clientCount(agent.session.id) > 0) return
      const item = answer.answers.find(entry => entry.id === 'forge-attention')
      const choice = item?.selected?.[0] ?? ''
      if (choice === this.hostText(agent, 'fallbackWake')) {
        await this.wakeSummary(agent, target.planId)
      } else if (choice === this.hostText(agent, 'fallbackStop')) {
        await this.stageAction(agent, target.planId, '*', 'stop')
      }
    } catch (error) {
      if (error?.code !== 'ASK_CANCELLED') this.ctx.logger.warn('forge-mode: nudge question failed %o', error)
    }
  }

  planMarkdown(plan) {
    return [
      `## ${plan.goal}`,
      '',
      this.hostText(null, 'acceptance'),
      ...plan.acceptance.map(item => `- ${item}`),
      '',
      ...plan.stages.map(stage => `### ${stage.id} · ${stage.title}\n${stage.description}`),
    ].join('\n')
  }

  summaryMarkdown(summary, agent = undefined) {
    const checks = summary.checks?.items ?? []
    const extras = summary.extraChecks?.items ?? []
    const notes = item => {
      const parts = []
      if (item.reason) parts.push(this.hostText(agent, 'checkReason', { reason: item.reason }))
      if (item.evidence) parts.push(this.hostText(agent, 'checkEvidence', { evidence: item.evidence }))
      return parts.length === 0 ? '' : ` (${parts.join('; ')})`
    }
    const itemLine = item => Number.isSafeInteger(item.index)
      ? this.hostText(agent, 'checkItem', { index: item.index, status: item.status, text: item.text })
      : this.hostText(agent, 'checkItemNoIndex', { status: item.status, text: item.text })
    const lines = [
      this.hostText(agent, 'checksLine', { passed: summary.checks?.passed ?? 0, total: summary.checks?.total ?? 0 }),
      '',
      ...checks.map(item => `- ${itemLine(item)}${notes(item)}`),
    ]
    if (extras.length > 0) {
      lines.push(
        '',
        this.hostText(agent, 'extraChecksLine', { passed: summary.extraChecks?.passed ?? 0, total: summary.extraChecks?.total ?? extras.length }),
        ...extras.map(item => `- ${itemLine(item)}${notes(item)}`),
      )
    }
    if (summary.commentary !== undefined && summary.commentary !== '') {
      lines.push('', this.hostText(agent, 'commentaryTitle'), summary.commentary)
    }
    lines.push('', this.hostText(agent, 'leftovers'),
      ...(summary.leftovers.length === 0 ? [this.hostText(agent, 'none')] : summary.leftovers.map(item => `- ${item}`)))
    if (summary.resolvedNotes?.length > 0) {
      lines.push('', this.hostText(agent, 'resolvedNotesTitle'), ...summary.resolvedNotes.map(item => `- ${item}`))
    }
    return lines.join('\n')
  }

  cancelFallbackQuestions(sessionId) {
    for (const [key, controller] of this.fallbackQuestions ?? []) {
      if (sessionId === undefined || key.startsWith(sessionId + ':')) {
        controller.abort()
        this.fallbackQuestions.delete(key)
      }
    }
    this.cancelFallbackTimers(sessionId)
  }

  cancelFallbackTimers(sessionId) {
    for (const [key, timer] of this.fallbackSchedules ?? []) {
      if (sessionId === undefined || key.startsWith(sessionId + ':')) {
        clearTimeout(timer)
        this.fallbackTimers.delete(timer)
        this.fallbackSchedules.delete(key)
      }
    }
  }

  questionSignal(agent, kind) {
    this.fallbackQuestions ??= new Map()
    const key = agent.session.id + ':' + kind
    this.fallbackQuestions.get(key)?.abort()
    const controller = new AbortController()
    this.fallbackQuestions.set(key, controller)
    return AbortSignal.any([controller.signal, this.pluginAbort.signal])
  }
}
