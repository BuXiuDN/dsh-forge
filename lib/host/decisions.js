/** Plan, summary and stage decisions coming from the Client cards. */

import { RECORD, planConfirmedData, stageSettledData } from '../events.js'
import { MAX_ACCEPTANCE, confirmedStages, isRetestStage, normalizeChoices, normalizePlan, normalizeRoute, retestChecks, retestStage, transitiveDependents } from '../plan.js'
import { planDecisionMessage, summaryDecisionMessage } from '../prompt.js'
import { rememberConfirmed } from '../memory.js'
import { route as modelRoute } from '../schema.js'
import { needsAttention } from '../scheduler.js'
import { sameModelRoute } from './model-guard.js'
import { summaryClosesRound } from '../summary.js'
import { errorText } from './shared.js'

/** Best-effort field path of a `normalizePlan` problem (for the card). */
function planProblemField(problem) {
  const match = /^(stages\[\d+\](?:\.[A-Za-z]+(?:\[\d+\])?)?|acceptance(?:\[\d+\])?|goal)(?=\s|:|：|$)/.exec(String(problem))
  return match?.[1] ?? 'plan'
}

/** Requested rework stages plus every selected dependent, in plan order. */
function expandReworkStages(stages, requested) {
  const selected = new Set(stages.filter(stage => stage.selected === true).map(stage => stage.id))
  const reset = new Set()
  for (const id of requested) {
    reset.add(id)
    for (const dependent of transitiveDependents(stages, id)) {
      if (selected.has(dependent)) reset.add(dependent)
    }
  }
  return stages.filter(stage => reset.has(stage.id)).map(stage => stage.id)
}

/** Stage ids owning failed summary checks (acceptance points and extras). */
function failedCheckOwners(summary) {
  const owners = new Set()
  for (const item of [...(summary?.checks?.items ?? []), ...(summary?.extraChecks?.items ?? [])]) {
    if (item?.status === 'failed' && typeof item.stageId === 'string' && item.stageId !== '') owners.add(item.stageId)
  }
  return [...owners]
}

/** Failed check lines used as the default "fix from this" feedback. */
function failedCheckLines(summary) {
  const lines = []
  for (const item of [...(summary?.checks?.items ?? []), ...(summary?.extraChecks?.items ?? [])]) {
    if (item?.status !== 'failed' || typeof item.text !== 'string' || item.text.trim() === '') continue
    lines.push(`- ${item.text.trim().slice(0, 300)}`)
    if (lines.length >= 20) break
  }
  return lines.join('\n')
}

/**
 * When a rework resets both working stages and a retest stage, the retest
 * must verify the fixed work afterwards, not in parallel: make it depend on
 * every reset working stage. Returns null when nothing needs rewiring.
 */
function rewireRetests(stages, stageIds) {
  const byId = new Map(stages.map(stage => [stage.id, stage]))
  const work = stageIds.filter(id => {
    const stage = byId.get(id)
    return stage !== undefined && !isRetestStage(stage)
  })
  const retests = stageIds.filter(id => {
    const stage = byId.get(id)
    return stage !== undefined && isRetestStage(stage)
  })
  if (work.length === 0 || retests.length === 0) return null
  return stages.map(stage => retests.includes(stage.id)
    ? { ...stage, dependencies: [...new Set([...(stage.dependencies ?? []), ...work])] }
    : stage)
}

/**
 * Start one in-plan rework: reset the chosen stages (the projection folds the
 * summary decision), keep the same planId, rewire a reset retest stage behind
 * the reset working stages, and start the next attempts with the feedback.
 */
function startInPlanRework(host, agent, planId, plan, stageIds, feedback, decision) {
  const confirmed = plan.confirmed
  const runs = host.state(agent.session).runs ?? {}
  const entries = []
  for (const stageId of stageIds) {
    const prior = runs[stageId]
    if (host.scheduler.isBusy(agent.session, stageId) || prior?.status === 'running') {
      return { status: 'refused', reason: host.hostText(agent, 'starting') }
    }
    const stage = confirmed.stages.find(item => item.id === stageId)
    entries.push({
      stageId,
      previous: prior,
      route: prior?.expectedRoute ?? prior?.route ?? stage?.expectedRoute ?? stage?.route ?? null,
      attempt: (prior?.attempt ?? 0) + 1,
      feedback,
    })
  }
  try {
    host.append(agent.session, RECORD.summaryDecision, {
      planId, decision, stageIds, feedback, at: Date.now(),
    })
  } catch (error) {
    return { status: 'refused', reason: errorText(error) }
  }
  const rewired = rewireRetests(confirmed.stages, stageIds)
  if (rewired !== null) {
    try {
      host.append(agent.session, RECORD.planConfirmed, planConfirmedData({
        planId, acceptance: confirmed.acceptance, stages: rewired, at: Date.now(),
      }))
    } catch (error) {
      host.ctx.logger.warn('forge-mode: failed to rewire the retest dependencies %o', error)
    }
  }
  host.scheduler.rework(agent, planId, entries)
  host.resetNudge(agent.session, planId)
  return { status: 'accepted', kind: decision }
}

export class DecisionHost {
  saveTemplate(agent, planId, summaryCallId, name) {
    const refuse = key => ({ status: 'refused', reason: this.hostText(agent, key) })
    if (!this.isLive(agent)) return refuse('liveRoot')
    const state = this.safeState(agent.session)
    if (!state?.plan?.confirmed || state.plan.planId !== planId || state.decided?.decision !== 'accepted'
      || !state.summary || state.summary.callId !== summaryCallId) return refuse('templateNeedsAccepted')
    if (typeof name !== 'string' || !name.trim() || /["\r\n]/.test(name)) return refuse('templateName')
    try {
      this.templates.save(name, state.plan.confirmed, {
        sessionIds: [agent.session.id, ...Object.values(state.runs ?? {}).map(run => run.childSessionId)],
      })
      return { status: 'accepted', kind: 'saved' }
    } catch (error) {
      this.ctx.logger.warn('forge-mode: could not save a plan template %o', error)
      return refuse('templateSaveFailed')
    }
  }

  /* -------------------------------------------------------------- remote */

  async decide(agent, planId, decision) {
    if (!this.isLive(agent)) return { status: 'refused', reason: this.hostText(agent, 'liveRoot') }
    let state
    try {
      state = this.state(agent.session)
    } catch (error) {
      return { status: 'refused', reason: errorText(error) }
    }
    const plan = state.plan
    if (plan === null || plan.planId !== planId) return { status: 'settled', reason: this.hostText(agent, 'noPlan') }
    if (decision?.kind === 'start' && plan.confirmed !== null) return { status: 'settled', reason: this.hostText(agent, 'confirmed') }
    if (decision?.kind === 'start' && plan.closed) return { status: 'settled', reason: this.hostText(agent, 'closed') }
    // Forge was switched off after the plan was proposed: the card may still
    // show "start", but no subagent may be launched from a closed mode.
    if (decision?.kind === 'start' && !this.active(agent.session)) {
      return { status: 'refused', reason: this.hostText(agent, 'offStart') }
    }
    const config = this.store.get()
    if (decision?.kind === 'start' && plan.proposedAt > 0
      && Date.now() - plan.proposedAt > config.planIdleMinutes * 60_000) {
      return { status: 'refused', reason: this.hostText(agent, 'stale') }
    }

    if (decision?.kind === 'start') {
      // Plan editing (product decision): the user may edit a stage title,
      // description and acceptance in the confirmation card. Validate those
      // fields here, then re-run the full plan validation before confirming.
      const edits = new Map()
      const fields = []
      const stageChoices = Array.isArray(decision.stages) ? decision.stages : []
      for (const [index, raw] of stageChoices.entries()) {
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
        const id = typeof raw.id === 'string' ? raw.id : ''
        if (!plan.stages.some(stage => stage.id === id)) continue
        const edit = {}
        if (raw.title !== undefined) {
          if (typeof raw.title !== 'string' || raw.title.trim() === '') fields.push({ field: `stages[${index}].title`, message: this.hostText(agent, 'editTitle') })
          else edit.title = raw.title
        }
        if (raw.description !== undefined) {
          if (typeof raw.description !== 'string' || raw.description.trim() === '') fields.push({ field: `stages[${index}].description`, message: this.hostText(agent, 'editDescription') })
          else edit.description = raw.description
        }
        if (raw.acceptance !== undefined) {
          const acceptance = Array.isArray(raw.acceptance) ? raw.acceptance : null
          if (acceptance === null || acceptance.length === 0 || acceptance.some(item => typeof item !== 'string' || item.trim() === '')) {
            fields.push({ field: `stages[${index}].acceptance`, message: this.hostText(agent, 'editAcceptance') })
          } else {
            edit.acceptance = acceptance.map(item => item.trim())
          }
        }
        if (Object.keys(edit).length > 0) edits.set(id, edit)
      }
      if (fields.length > 0) return { status: 'refused', reason: this.hostText(agent, 'invalidEdit'), fields }
      const editedStages = plan.stages.map(stage => edits.has(stage.id) ? { ...stage, ...edits.get(stage.id) } : stage)
      const acceptance = Array.isArray(decision.acceptance) && decision.acceptance.length > 0
        ? decision.acceptance.map(item => String(item)).filter(item => item.trim() !== '')
        : plan.acceptance
      let stagesInput = editedStages
      let acceptanceInput = acceptance
      let warnings = []
      if (edits.size > 0) {
        const validated = normalizePlan({ goal: plan.goal, acceptance, stages: editedStages }, { maxStages: config.maxStages })
        if (validated.problems.length > 0) {
          return {
            status: 'refused',
            reason: this.hostText(agent, 'invalidPlan', { problems: validated.problems.join('；') }),
            fields: validated.problems.map(problem => ({ field: planProblemField(problem), message: problem })),
          }
        }
        stagesInput = validated.plan.stages
        acceptanceInput = validated.plan.acceptance
        warnings = validated.warnings.map(item => this.hostText(agent, item.code, item))
      }
      const { choices, problems } = normalizeChoices(stagesInput, decision.stages)
      if (problems.length > 0) return { status: 'refused', reason: problems.join('；') }
      const selected = choices.filter(choice => choice.selected)
      const inherited = this.currentRoute(agent)
      for (const choice of selected) {
        const result = await this.preflightOne(choice.route)
        if (result.ok !== true) {
          return { status: 'refused', reason: this.hostText(agent, 'stageModelUnavailable', { stageId: choice.id, reason: result.reason ?? this.hostText(agent, 'modelUnavailable') }) }
        }
      }
      const latest = this.state(agent.session)
      if (!this.isLive(agent) || !this.active(agent.session) || latest.plan !== plan || plan.closed || plan.confirmed !== null) {
        return { status: 'settled', reason: this.hostText(agent, 'stateChanged') }
      }
      const stages = confirmedStages(stagesInput, choices).map(stage => ({
        ...stage, expectedRoute: stage.route ?? inherited,
      }))
      if (stages.some(stage => stage.selected && stage.expectedRoute === null)) {
        return { status: 'refused', reason: this.hostText(agent, 'noCurrentModel') }
      }
      try {
        this.append(agent.session, RECORD.planConfirmed, planConfirmedData({
          planId, acceptance: acceptanceInput, stages, at: Date.now(),
        }))
      } catch (error) {
        return { status: 'refused', reason: errorText(error) }
      }
      try {
        this.append(agent.session, RECORD.planDecision, { planId, kind: 'start', at: Date.now() })
      } catch (error) {
        this.ctx.logger.warn('forge-mode: failed to append start decision %o', error)
      }
      // UX-2.3: remember the confirmed route (per stage and per role) and the
      // acceptance the user confirmed. A config write failure must not undo a
      // confirmation the user already made.
      try {
        this.store.update({ memory: rememberConfirmed(config.memory, stages, Date.now(), { baselineStages: plan.stages }) })
      } catch (error) {
        this.ctx.logger.warn('forge-mode: failed to remember the confirmed stage choices %o', error)
      }
      this.scheduler.launch(agent, planId)
      this.steer(agent, planDecisionMessage('start', {
        count: selected.length,
      }), this.hostText(agent, 'noticePlanStart', { count: selected.length }))
      return { status: 'accepted', kind: 'start', ...(warnings.length === 0 ? {} : { warnings }) }
    }

    if (decision?.kind === 'replan') {
      const feedback = typeof decision.feedback === 'string' ? decision.feedback.trim() : ''
      if (!feedback) return { status: 'refused', reason: this.hostText(agent, 'replanFeedbackRequired') }
      try {
        this.append(agent.session, RECORD.planDecision, { planId, kind: 'replan', feedback, at: Date.now() })
      } catch (error) {
        return { status: 'refused', reason: errorText(error) }
      }
      this.steer(agent, planDecisionMessage('replan', { feedback }), this.hostText(agent, 'noticeReplan'))
      return { status: 'accepted', kind: 'replan' }
    }

    if (decision?.kind === 'cancel') {
      try {
        this.append(agent.session, RECORD.planDecision, { planId, kind: 'cancel', at: Date.now() })
      } catch (error) {
        return { status: 'refused', reason: errorText(error) }
      }
      this.steer(agent, planDecisionMessage('cancel'), this.hostText(agent, 'noticeCancel'))
      return { status: 'accepted', kind: 'cancel' }
    }

    if (decision?.kind === 'off') {
      try {
        this.append(agent.session, RECORD.planDecision, { planId, kind: 'off', at: Date.now() })
      } catch (error) {
        return { status: 'refused', reason: errorText(error) }
      }
      this.pendingRequests.delete(agent.session.id)
      this.set(agent, false)
      return { status: 'accepted', kind: 'off' }
    }

    return { status: 'refused', reason: this.hostText(agent, 'unknownDecision') }
  }

  async summaryDecision(agent, planId, decision) {
    if (!this.isLive(agent)) return { status: 'refused', reason: this.hostText(agent, 'liveRoot') }
    let state
    try {
      state = this.state(agent.session)
    } catch (error) {
      return { status: 'refused', reason: errorText(error) }
    }
    const plan = state.plan
    if (plan === null || plan.planId !== planId || state.summary === null) {
      return { status: 'settled', reason: this.hostText(agent, 'noSummary') }
    }
    if (state.decided !== null) return { status: 'settled', reason: this.hostText(agent, 'handled') }

    if (decision?.kind === 'accepted') {
      try {
        this.append(agent.session, RECORD.summaryDecision, { planId, decision: 'accepted', at: Date.now() })
      } catch (error) {
        return { status: 'refused', reason: errorText(error) }
      }
      // UX-2.2: a request queued during this round starts as soon as the
      // summary is accepted (a retest/rework keeps waiting for its own round).
      const delivered = this.deliverQueuedRequests(agent)
      return {
        status: 'accepted',
        kind: 'accepted',
        ...(delivered === null ? {} : { delivered: delivered.ok }),
        ...(delivered?.ok === false ? { warnings: [this.hostText(agent, 'cmdQueuedDeliveryFailed')] } : {}),
      }
    }

    if (decision?.kind === 'retest') {
      if (!this.active(agent.session)) {
        return { status: 'refused', reason: this.hostText(agent, 'offRetest') }
      }
      // Over the item cap is fixable: keep the first MAX_ACCEPTANCE checks and warn.
      const { checks: extraChecks, dropped } = retestChecks(decision.extraChecks)
      if (extraChecks.length === 0) return { status: 'refused', reason: this.hostText(agent, 'extraChecks') }
      const confirmed = plan.confirmed
      if (confirmed === null || confirmed === undefined) return { status: 'refused', reason: this.hostText(agent, 'noConfirmed') }
      // P1-7: the user may pick the retest model; null follows the session.
      const problems = []
      const requested = normalizeRoute(decision.route, problems, this.hostText(agent, 'retestModel'))
      if (problems.length > 0) return { status: 'refused', reason: problems.join('；') }
      if (requested !== null) {
        const preflight = await this.preflightOne(requested)
        if (preflight.ok !== true) return { status: 'refused', reason: preflight.reason ?? this.hostText(agent, 'modelUnavailable') }
        const latest = this.state(agent.session)
        if (!this.isLive(agent) || !this.active(agent.session) || latest.plan !== plan || latest.decided !== null) {
          return { status: 'settled', reason: this.hostText(agent, 'stateChanged') }
        }
      }
      const retest = retestStage(confirmed.stages, extraChecks)
      const stages = [...confirmed.stages, { ...retest, selected: true, route: requested, expectedRoute: requested ?? this.currentRoute(agent) }]
      try {
        this.append(agent.session, RECORD.planConfirmed, planConfirmedData({
          planId, acceptance: confirmed.acceptance, stages, at: Date.now(),
        }))
      } catch (error) {
        return { status: 'refused', reason: errorText(error) }
      }
      try {
        this.append(agent.session, RECORD.summaryDecision, {
          planId,
          decision: 'retest',
          extraChecks,
          ...(typeof decision.note === 'string' && decision.note.trim() !== '' ? { note: decision.note.trim() } : {}),
          at: Date.now(),
        })
      } catch (error) {
        this.ctx.logger.warn('forge-mode: failed to append retest decision %o', error)
      }
      this.scheduler.launch(agent, planId)
      return {
        status: 'accepted',
        kind: 'retest',
        ...(dropped === 0 ? {} : { warnings: [this.hostText(agent, 'warnRetestCapped', { max: MAX_ACCEPTANCE, dropped })] }),
      }
    }

    if (decision?.kind === 'rework') {
      const note = typeof decision.feedback === 'string' && decision.feedback.trim() !== ''
        ? decision.feedback.trim()
        : (typeof decision.note === 'string' ? decision.note.trim() : '')
      const requested = Array.isArray(decision.stageIds)
        ? [...new Set(decision.stageIds.map(item => String(item).trim()).filter(item => item !== ''))]
        : []
      if (requested.length === 0) {
        // No stage selection means "replan from scratch": only this path
        // involves the Lead.
        if (note === '') return { status: 'refused', reason: this.hostText(agent, 'reworkNote') }
        try {
          this.append(agent.session, RECORD.summaryDecision, { planId, decision: 'rework', note, at: Date.now() })
        } catch (error) {
          return { status: 'refused', reason: errorText(error) }
        }
        this.steer(agent, summaryDecisionMessage('rework', { note }), this.hostText(agent, 'noticeRework'))
        return { status: 'accepted', kind: 'rework' }
      }
      // In-plan revision (P1-7 batch 2): no new planId, no Lead turn.
      if (!this.active(agent.session)) return { status: 'refused', reason: this.hostText(agent, 'offRework') }
      if (note === '') return { status: 'refused', reason: this.hostText(agent, 'reworkNote') }
      const confirmed = plan.confirmed
      if (confirmed === null || confirmed === undefined) return { status: 'refused', reason: this.hostText(agent, 'noConfirmed') }
      const selected = new Set(confirmed.stages.filter(stage => stage.selected === true).map(stage => stage.id))
      const unknown = requested.filter(id => !selected.has(id))
      if (unknown.length > 0) {
        return { status: 'refused', reason: this.hostText(agent, 'invalidReworkStages', { stages: unknown.join(', ') }) }
      }
      const stageIds = expandReworkStages(confirmed.stages, requested)
      return startInPlanRework(this, agent, planId, plan, stageIds, note, 'rework')
    }

    if (decision?.kind === 'fix') {
      // "Fix from this" after failed checks: rework the stages owning them
      // (plus a failed retest stage, which then verifies the fixed work).
      if (!this.active(agent.session)) return { status: 'refused', reason: this.hostText(agent, 'offRework') }
      const confirmed = plan.confirmed
      if (confirmed === null || confirmed === undefined) return { status: 'refused', reason: this.hostText(agent, 'noConfirmed') }
      const failed = failedCheckOwners(state.summary)
      if (failed.length === 0) return { status: 'refused', reason: this.hostText(agent, 'fixNoFailures') }
      const selectedById = new Map(confirmed.stages.filter(stage => stage.selected === true).map(stage => [stage.id, stage]))
      const workOwners = failed.filter(id => {
        const stage = selectedById.get(id)
        return stage !== undefined && !isRetestStage(stage)
      })
      const work = workOwners.length > 0
        ? workOwners
        : [...selectedById.values()].filter(stage => !isRetestStage(stage)).map(stage => stage.id)
      if (work.length === 0) return { status: 'refused', reason: this.hostText(agent, 'fixNoStages') }
      const retests = failed.filter(id => {
        const stage = selectedById.get(id)
        return stage !== undefined && isRetestStage(stage)
      })
      const stageIds = expandReworkStages(confirmed.stages, [...new Set([...work, ...retests])])
      const feedback = typeof decision.feedback === 'string' && decision.feedback.trim() !== ''
        ? decision.feedback.trim()
        : this.hostText(agent, 'fixFeedback', { checks: failedCheckLines(state.summary) })
      try {
        this.append(agent.session, RECORD.summaryDecision, {
          planId, decision: 'fix', feedback, at: Date.now(),
        })
      } catch (error) {
        return { status: 'refused', reason: errorText(error) }
      }
      this.steer(agent, summaryDecisionMessage('rework', { note: feedback }), this.hostText(agent, 'noticeRework'))
      return { status: 'accepted', kind: 'fix' }
    }

    return { status: 'refused', reason: this.hostText(agent, 'unknownSummary') }
  }

  async stageAction(agent, planId, stageId, action, route, feedback) {
    if (!this.isLive(agent)) return { status: 'refused', reason: this.hostText(agent, 'liveRoot') }
    let state
    try {
      state = this.state(agent.session)
    } catch (error) {
      return { status: 'refused', reason: errorText(error) }
    }
    const plan = state.plan
    const confirmed = plan?.confirmed
    if (plan === null || plan.planId !== planId || confirmed === null || confirmed === undefined) {
      return { status: 'refused', reason: this.hostText(agent, 'missingPlan') }
    }
    // Only "stop" is allowed once the mode is off: retry/skip would restart
    // stage work from a mode the user switched off.
    if (action !== 'stop' && !this.active(agent.session)) {
      return { status: 'refused', reason: this.hostText(agent, 'offRetry') }
    }
    if (action === 'stop') {
      this.scheduler.stop(agent, planId)
      // Durable stop marker: restart reconciliation must not resume stages
      // the user stopped. A later retry or skip clears it.
      try {
        this.append(agent.session, RECORD.stageAction, {
          planId, stageId: typeof stageId === 'string' && stageId !== '' ? stageId : '*', action: 'stop', route: null, at: Date.now(),
        })
      } catch (error) {
        this.ctx.logger.warn('forge-mode: failed to record the stop %o', error)
      }
      return { status: 'accepted', kind: 'stop' }
    }
    const stage = confirmed.stages.find(candidate => candidate.id === stageId)
    if (stage === undefined || stage.selected !== true) return { status: 'refused', reason: this.hostText(agent, 'unselected') }
    const prior = state.runs?.[stageId]
    // An undecided Host summary does not end the round: the user may still
    // retry or skip a stage, and the Host rebuilds the summary afterwards.
    if (plan.closed || summaryClosesRound(state)) {
      return { status: 'refused', reason: this.hostText(agent, 'roundDone') }
    }
    if (action === 'accept-model' || action === 'retry-model') {
      if (prior?.status !== 'waiting_model') return { status: 'settled', reason: this.hostText(agent, 'notWaiting') }
      const actual = modelRoute(prior.actualRoute)
      const expected = modelRoute(prior.expectedRoute ?? stage.expectedRoute ?? stage.route)
      const supplied = modelRoute(route)
      if (action === 'accept-model' && (!sameModelRoute(actual, supplied) || !sameModelRoute(supplied, actual))) {
        return { status: 'refused', reason: this.hostText(agent, 'modelChanged') }
      }
      const requested = action === 'accept-model' ? actual : expected
      if (requested === null) return { status: 'refused', reason: this.hostText(agent, 'unverifiable') }
      if (this.scheduler.isBusy(agent.session, stageId)) return { status: 'refused', reason: this.hostText(agent, 'starting') }
      const result = await this.preflightOne(requested)
      if (!result.ok) return { status: 'refused', reason: result.reason ?? this.hostText(agent, 'modelUnavailable') }
      // Re-read after async preflight so stale cards/double clicks cannot
      // confirm a route for a newer activation.
      const latest = this.state(agent.session)
      if (!this.isLive(agent) || !this.active(agent.session) || latest.plan?.planId !== planId || latest.plan?.closed
        || latest.runs?.[stageId] !== prior || this.scheduler.isBusy(agent.session, stageId)) {
        return { status: 'settled', reason: this.hostText(agent, 'stageChanged') }
      }
      this.append(agent.session, RECORD.stageModelDecision, {
        planId, stageId, action, route: requested, expectedRoute: expected, actualRoute: actual,
        attempt: prior.attempt, autoRetries: prior.autoRetries ?? 0, at: Date.now(),
      })
      this.scheduler.retry(agent, planId, stageId, requested, Math.max(1, prior.attempt ?? 1))
      this.resetNudge(agent.session, planId)
      return { status: 'accepted', kind: action }
    }
    if (prior?.status === 'running' && this.scheduler.hasRun(agent.session)) {
      return { status: 'refused', reason: this.hostText(agent, 'running') }
    }
    if (this.scheduler.isBusy(agent.session, stageId)) {
      return { status: 'refused', reason: this.hostText(agent, 'starting') }
    }

    // P0-5: a needs_attention stage (completed with failed checks or without
    // a report) can be continued past, retried with feedback, or skipped.
    const attention = prior !== undefined && needsAttention(prior)
    if (action === 'continue') {
      if (!attention) return { status: 'settled', reason: this.hostText(agent, 'cannotContinue') }
      try {
        this.append(agent.session, RECORD.stageAction, { planId, stageId, action: 'continue', route: null, at: Date.now() })
      } catch (error) {
        return { status: 'refused', reason: errorText(error) }
      }
      // The gate is what holds dependents and the round. With it off the stage
      // is already terminal and the round already ended, so acknowledging the
      // attention is enough: resuming would only rebuild the Host summary and
      // wake the Lead again for no new work.
      if (this.store.get().gateOnFailedChecks === true) {
        this.scheduler.resume(agent, planId)
        this.resetNudge(agent.session, planId)
      }
      return { status: 'accepted', kind: 'continue' }
    }

    if (action === 'retry') {
      if (prior !== undefined && !attention && !['failed', 'interrupted', 'blocked', 'pending'].includes(prior.status)) {
        return { status: 'refused', reason: this.hostText(agent, 'cannotRetry') }
      }
      const note = typeof feedback === 'string' ? feedback.trim() : ''
      // UX-4.2: route semantics are explicit. null/'last' keeps the route the
      // stage used last (falling back to the session model), 'session' takes
      // the current session model, and an object is an explicit choice.
      const mode = route === 'last' || route === 'session' ? route : null
      const problems = []
      let explicit = null
      if (mode === null) {
        explicit = normalizeRoute(route, problems, this.hostText(agent, 'retryModel'))
        if (problems.length > 0) return { status: 'refused', reason: problems.join('；') }
      }
      let requested
      if (mode === 'session') {
        requested = this.currentRoute(agent)
        if (requested === null) return { status: 'refused', reason: this.hostText(agent, 'noCurrentModel') }
      } else if (mode === 'last' || route === null || route === undefined) {
        requested = prior?.expectedRoute ?? prior?.route ?? stage.expectedRoute ?? stage.route ?? this.currentRoute(agent)
      } else {
        requested = explicit
      }
      const preflight = await this.preflightOne(requested)
      if (preflight.ok !== true) return { status: 'refused', reason: preflight.reason ?? this.hostText(agent, 'modelUnavailable') }
      const latest = this.state(agent.session)
      if (!this.isLive(agent) || !this.active(agent.session) || latest.plan !== plan || latest.plan?.closed
        || latest.runs?.[stageId] !== prior || this.scheduler.isBusy(agent.session, stageId)
        || summaryClosesRound(latest)) {
        return { status: 'settled', reason: this.hostText(agent, 'stageChanged') }
      }
      const attempt = (prior?.attempt ?? 0) + 1
      if (attempt > this.store.get().maxRetries + 1) {
        return { status: 'refused', reason: this.hostText(agent, 'retryLimit', { stageId }) }
      }
      try {
        this.append(agent.session, RECORD.stageAction, {
          planId, stageId, action: 'retry', route: requested, ...(note === '' ? {} : { feedback: note }), at: Date.now(),
        })
      } catch (error) {
        return { status: 'refused', reason: errorText(error) }
      }
      this.scheduler.retry(agent, planId, stageId, requested, attempt,
        { previous: prior, feedback: note })
      this.resetNudge(agent.session, planId)
      return { status: 'accepted', kind: 'retry' }
    }

    if (action === 'skip') {
      if (prior !== undefined && !attention && !['failed', 'interrupted', 'blocked', 'pending'].includes(prior.status)) {
        return { status: 'refused', reason: this.hostText(agent, 'cannotSkip') }
      }
      try {
        this.append(agent.session, RECORD.stageAction, {
          planId, stageId, action: 'skip', route: null, at: Date.now(),
        })
        this.append(agent.session, RECORD.stageSettled, stageSettledData({
          planId,
          stageId,
          status: 'skipped',
          attempt: prior?.attempt ?? 0,
          route: prior?.route ?? null,
          stopReason: 'skipped',
          delivered: [],
          checks: [],
          leftovers: [this.hostText(agent, 'skipped')],
        }))
      } catch (error) {
        return { status: 'refused', reason: errorText(error) }
      }
      this.scheduler.resume(agent, planId)
      this.resetNudge(agent.session, planId)
      return { status: 'accepted', kind: 'skip' }
    }

    return { status: 'refused', reason: this.hostText(agent, 'unknownAction') }
  }

  /** Write leases still held by any session of this service, oldest first. */
  writeLeases() {
    return { leases: (this.scheduler.heldLeases?.() ?? []).map(lease => ({ ...lease })) }
  }

  /**
   * Force-release one write lease. Only on an explicit user confirmation
   * (`confirm === true`); the holder's child may still be writing. The holder
   * session gets a durable `stage-action` record (`release-lease`).
   */
  async releaseLease(agent, planId, stageId, confirm) {
    if (!this.isLive(agent)) return { status: 'refused', reason: this.hostText(agent, 'liveRoot') }
    if (confirm !== true) return { status: 'refused', reason: this.hostText(agent, 'leaseConfirm') }
    if (typeof planId !== 'string' || planId === '' || typeof stageId !== 'string' || stageId === '') {
      return { status: 'refused', reason: this.hostText(agent, 'leaseGone') }
    }
    const released = this.scheduler.forceReleaseLease?.(planId, stageId, { diagnostic: this.hostText(agent, 'leaseReleased') }) ?? null
    if (released === null) return { status: 'settled', reason: this.hostText(agent, 'leaseGone') }
    const holder = released.agent?.session
    if (holder !== undefined) {
      try {
        this.append(holder, RECORD.stageAction, { planId, stageId, action: 'release-lease', route: null, at: Date.now() })
      } catch (error) {
        this.ctx.logger.warn('forge-mode: failed to record the lease release %o', error)
      }
    }
    return { status: 'accepted', kind: 'release-lease' }
  }
}
