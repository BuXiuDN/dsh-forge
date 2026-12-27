/**
 * Meaningful execution notices and the all-settled summary in the Lead chat.
 */

import { RECORD, nudgeKey, stageAttention } from '../events.js'
import { allSettledMessage } from '../prompt.js'
import { allSelectedTerminal, selectedStages, statusOf } from '../scheduler.js'
import { buildSummary, summaryClosesRound } from '../summary.js'

// Bounded retries for an all-settled notice whose delivery failed (the Lead
// may be between turns, or the agent was briefly unavailable).
export const NUDGE_RETRY_DELAYS = [2_000, 10_000, 30_000]

const STAGE_NOTICE_KEYS = Object.freeze({
  waiting_model: 'stageNoticeModel',
  failed: 'stageNoticeFailed',
  interrupted: 'stageNoticeInterrupted',
  no_report: 'stageNoticeNoReport',
  failed_checks: 'stageNoticeFailedChecks',
  result_unknown: 'stageNoticeUncertain',
  child_error_without_report: 'stageNoticeChildErrorWithoutReport',
})

export class NudgeHost {
  /** Coalesce issue records from the same publication batch before reading the current run. */
  scheduleStageNotices(session, event) {
    if (session.header?.origin === 'subagent'
      || (event?.type !== RECORD.stageSettled && event?.type !== RECORD.stageModelCheck)) return
    const { planId, stageId } = event.data ?? {}
    if (!planId || !stageId) return
    let queue = this.stageNoticeQueues.get(session)
    if (queue?.planId !== planId) {
      queue = { planId, pending: new Set(), sent: new Map() }
      this.stageNoticeQueues.set(session, queue)
    }
    const scheduled = queue.pending.size > 0
    queue.pending.add(stageId)
    if (scheduled) return
    queueMicrotask(() => {
      if (this.stageNoticeQueues.get(session) !== queue || this.pluginAbort.signal.aborted) return
      const stageIds = [...queue.pending]
      queue.pending.clear()
      try {
        this.sendStageNotices(session, queue, stageIds)
      } catch (error) {
        this.ctx.logger.warn('forge-mode: stage notice failed %o', error)
      }
    })
  }

  sendStageNotices(session, queue, stageIds) {
    const agent = this.ctx.agents.get(session.id)
    if (agent === undefined || !this.isLive(agent)) return
    const state = this.safeState(session)
    const plan = state?.plan
    if (state?.active !== true || plan?.planId !== queue.planId || plan.closed || plan.stopped || !plan.confirmed) return
    const runs = state.runs ?? {}
    const gate = this.store.get().gateOnFailedChecks === true
    // The all-settled notice already includes the issues in a completed round.
    if (allSelectedTerminal(plan.confirmed, runs, { gate })) return
    const notices = []
    for (const stage of selectedStages(plan.confirmed)) {
      if (!stageIds.includes(stage.id)) continue
      const run = runs[stage.id]
      if (run === undefined || run.attentionAcknowledged === true) continue
      const kind = stageAttention(run) ?? run.status
      const key = STAGE_NOTICE_KEYS[run.reasonCode] ?? STAGE_NOTICE_KEYS[kind]
      const signature = JSON.stringify([run.attempt, run.at, kind])
      if (key === undefined || queue.sent.get(stage.id) === signature) continue
      notices.push({ stageId: stage.id, signature, text: this.hostText(agent, key, { title: stage.title }) })
    }
    if (notices.length === 0) return
    const lines = notices.map(notice => notice.text)
    const collapsed = lines.length === 1 ? lines[0] : this.hostText(agent, 'stageNoticeBatch', { count: lines.length })
    const body = [`[Forge] ${lines.join('\n')}`, '', this.hostText(agent, 'stageNoticeInstruction')].join('\n')
    if (!this.steer(agent, body, `Forge · ${collapsed}`)) return
    for (const notice of notices) queue.sent.set(notice.stageId, notice.signature)
  }

  /**
   * A user retry or skip starts a new execution round, so its end is announced
   * once more. The round is a durable record so a reload keeps it; pending
   * retries of the previous round are dropped.
   */
  resetNudge(session, planId) {
    try {
      const state = this.state(session)
      const plan = state.plan
      if (plan === null || plan.planId !== planId) return
      this.clearNudgeRetry(session, planId)
      const round = (state.nudgeRounds?.[planId] ?? 0) + 1
      this.append(session, RECORD.nudgeRound, { planId, round, at: Date.now() })
      // The next round must be able to announce its own end even when the
      // scheduler run is reused for a retry/skip.
      this.scheduler.resetRound?.(session, planId)
    } catch (error) {
      this.ctx.logger.warn('forge-mode: failed to start a nudge round %o', error)
    }
  }

  /** Drop a pending all-settled retry timer for one plan. */
  clearNudgeRetry(session, planId) {
    const key = `${session.id}:${planId}`
    const entry = this.nudgeRetryTimers.get(key)
    if (entry === undefined) return
    clearTimeout(entry.timer)
    this.fallbackTimers.delete(entry.timer)
    this.nudgeRetryTimers.delete(key)
  }

  /**
   * Schedule the next bounded retry of a failed all-settled delivery.
   * @param retry - retries already attempted for this plan.
   */
  scheduleNudgeRetry(agent, planId, retry) {
    if (retry >= this.nudgeRetryDelays.length) {
      const state = this.safeState(agent.session)
      const eligible = state && this.nudgeEligible(state, planId, agent.session)
      if (!eligible || state.nudgeFailure?.key === eligible.key) return
      // P1-8: after the Host summary exists the Lead wake is optional
      // enrichment. A failed delivery must not turn the actionable summary
      // into a blocking failure (or invite a wake that rebuilds it).
      if (state.summary?.source === 'host' && state.decided === null) {
        this.ctx.logger.warn('forge-mode: optional Lead wake exhausted for %s; the Host summary stays actionable', planId)
        return
      }
      this.ctx.logger.warn('forge-mode: all-settled delivery exhausted for %s; use /forge wake', planId)
      this.append(agent.session, RECORD.nudgeExhausted, {
        planId, revision: eligible.plan.revision, round: eligible.round, at: Date.now(),
        reason: this.hostText(agent, 'nudgeExhausted'),
      })
      return
    }
    const session = agent.session
    const key = `${session.id}:${planId}`
    this.clearNudgeRetry(session, planId)
    const delay = this.nudgeRetryDelays[retry]
    const timer = setTimeout(() => {
      const current = this.nudgeRetryTimers.get(key)
      if (current?.timer !== timer) return
      this.nudgeRetryTimers.delete(key)
      this.fallbackTimers.delete(timer)
      if (this.pluginAbort.signal.aborted) return
      this.nudgeSummary(agent, planId, retry + 1)
    }, delay)
    timer.unref?.()
    this.fallbackTimers.add(timer)
    this.nudgeRetryTimers.set(key, { timer, retry })
  }

  /** Whether one plan's all-settled notice is eligible (and not yet sent). */
  nudgeEligible(state, planId, session) {
    const plan = state.plan
    const confirmed = plan?.confirmed
    if (plan === null || plan.planId !== planId || confirmed === null || confirmed === undefined) return null
    if (state.active !== true || plan.closed === true) return null
    // A summary exists and the user did not ask for a retest: the Lead
    // already reported, so nothing is pending and no wake-up is sent. A retest
    // appends a new plan-confirmed record (revision + 1), which gives its round
    // a fresh key, so its end is announced exactly once.
    // An undecided Host summary still gets its (optional) enrichment notice;
    // once the user decided it, nothing is pending either.
    if (state.decided !== null && state.decided.decision !== 'retest') return null
    if (state.summary !== null && state.summary.source !== 'host' && state.decided?.decision !== 'retest') return null
    if (!allSelectedTerminal(confirmed, state.runs ?? {}, { gate: this.store.get().gateOnFailedChecks === true })) return null
    // A stage being restarted (manual retry, model confirmation) is not done.
    if (session !== undefined && this.scheduler.anyBusy?.(session, selectedStages(confirmed).map(stage => stage.id))) return null
    const round = state.nudgeRounds?.[planId] ?? 0
    const key = nudgeKey(planId, plan.revision, round)
    if (state.nudged?.[key] === true || state.nudgeFailure?.key === key) return null
    return { plan, confirmed, round, key }
  }

  /**
   * Once every selected stage settled, write the Host summary of this round
   * (`source: 'host'`, built from the stage reports) so the summary card is
   * actionable without a Lead turn. Written once per round: it is skipped
   * while a summary of the round exists, and a retry/skip round drops the
   * stale undecided one (projection `nudge-round`). Never throws.
   * @returns whether a summary was written.
   */
  writeHostSummary(agent, planId) {
    try {
      const state = this.safeState(agent.session)
      const plan = state?.plan
      const confirmed = plan?.confirmed
      if (!state || plan === null || plan.planId !== planId || confirmed === null || confirmed === undefined) return false
      if (state.active !== true || plan.closed === true) return false
      if (state.summary !== null && state.decided?.decision !== 'retest') return false
      // An unhandled needs_attention stage (gate on) or a stage still being
      // restarted keeps the round open: no summary yet.
      if (!allSelectedTerminal(confirmed, state.runs ?? {}, { gate: this.store.get().gateOnFailedChecks === true })) return false
      if (this.scheduler.anyBusy?.(agent.session, selectedStages(confirmed).map(stage => stage.id))) return false
      const round = state.nudgeRounds?.[planId] ?? 0
      const callId = `host:${planId}:${plan.revision}:${round}`
      // A retry/skip of an undecided Lead-enriched summary drops it from the
      // projection but keeps it as `priorSummary`, so the Lead's enrichment
      // still carries into this round's Host summary.
      const prior = state.summary ?? state.priorSummary ?? null
      const summary = buildSummary(plan, confirmed, state.runs ?? {}, {}, callId, prior, { source: 'host' })
      this.append(agent.session, RECORD.summary, summary)
      this.scheduleSummaryFallback(agent, planId)
      return true
    } catch (error) {
      this.ctx.logger.warn('forge-mode: failed to write the Host summary %o', error)
      return false
    }
  }

  /** Localized labels for the expanded all-settled body (the summary is separate). */
  settledCopy(agent, summary) {
    return {
      head: this.hostText(agent, 'settledHead', {
        passed: summary?.checks?.passed ?? 0,
        total: summary?.checks?.total ?? 0,
      }),
      noSummaryHead: this.hostText(agent, 'settledHeadNoSummary'),
      totals: this.hostText(agent, 'settledTotals'),
      results: this.hostText(agent, 'settledResults'),
      acceptance: this.hostText(agent, 'settledAcceptance'),
      notPassed: this.hostText(agent, 'settledNotPassed'),
      evidence: this.hostText(agent, 'settledEvidence'),
      leftovers: this.hostText(agent, 'settledLeftovers'),
      diagnostic: this.hostText(agent, 'settledDiagnostic'),
      uncertain: this.hostText(agent, 'settledUncertain'),
      childErrorWithoutReport: this.hostText(agent, 'settledChildErrorWithoutReport'),
      review: this.hostText(agent, 'settledReview'),
      instruction: this.hostText(agent, 'settledInstruction'),
    }
  }

  /**
   * Send the all-settled notice once per plan revision and round. A failed
   * delivery is not recorded and is retried with backoff; a successful one is
   * recorded durably (`plugin:dsh-forge-mode/nudged`) so reloads stay quiet.
   */
  nudgeSummary(agent, planId, retry = 0) {
    const session = agent.session
    // The summary card must not wait for the Lead: write the Host summary
    // first, then (optionally) wake the Lead to enrich it.
    this.writeHostSummary(agent, planId)
    const state = this.safeState(session)
    if (state === null) return
    const eligible = this.nudgeEligible(state, planId, session)
    if (eligible === null) {
      this.clearNudgeRetry(session, planId)
      return
    }
    const { plan, confirmed, round, key } = eligible
    const stages = selectedStages(confirmed)
    const runs = state.runs ?? {}
    const statuses = new Map()
    const results = Object.fromEntries(stages.map(stage => [stage.id, {
      ...runs[stage.id], status: statusOf(confirmed, runs, stage.id, statuses),
    }]))
    const hostSummary = state.summary?.source === 'host' && state.decided === null ? state.summary : null
    if (!this.steer(
      agent,
      allSettledMessage(plan, stages, results, hostSummary, this.settledCopy(agent, hostSummary)),
      hostSummary === null
        ? this.hostText(agent, 'noticeAllSettled', { count: stages.length })
        : this.hostText(agent, 'noticeSummaryReady', {
            completed: hostSummary.stats.completed, count: stages.length,
            passed: hostSummary.checks.passed, total: hostSummary.checks.total,
          }),
    )) {
      this.scheduleNudgeRetry(agent, planId, retry)
      return
    }
    this.clearNudgeRetry(session, planId)
    this.deliveredThisProcess.add(`${session.id}:${planId}`)
    try {
      this.append(session, RECORD.nudged, { planId, revision: plan.revision, round, at: Date.now() })
    } catch (error) {
      this.ctx.logger.warn('forge-mode: failed to record the all-settled notice %o', error)
    }
  }

  /**
   * After a reload/resume, announce a plan that was already all-terminal when
   * the session was closed. The durable nudge key keeps it to once per round.
   * When the notice WAS delivered but the Lead was killed before producing the
   * summary (`nudged` recorded, summary missing), the reload starts a fresh
   * round so the Lead is woken exactly once more; without this the stale key
   * would suppress the wake-up forever and the summary would never be produced.
   */
  resumeNudge(agent) {
    if (!this.isRoot(agent)) return
    // A request queued before the process stopped is delivered once the round
    // is decided; doing it here makes the queue survive a reload (UX-2.2).
    try {
      this.deliverQueuedRequests(agent)
    } catch (error) {
      this.ctx.logger.warn('forge-mode: queued request delivery failed %o', error)
    }
    const state = this.safeState(agent.session)
    if (state === null) return
    const plan = state.plan
    if (plan === null || plan.confirmed === null || plan.confirmed === undefined) return
    // Delivered-but-unconsumed: redeliver once per process, per plan.
    const deliveredKey = nudgeKey(plan.planId, plan.revision, state.nudgeRounds?.[plan.planId] ?? 0)
    const processKey = `${agent.session.id}:${plan.planId}`
    const pendingSummary = state.summary === null
      && (state.decided?.decision ?? null) === null
      && !this.deliveredThisProcess.has(processKey)
    if (pendingSummary) {
      try {
        this.resumeRedelivered.add(processKey)
        if (state.nudged?.[deliveredKey] === true) {
          // The stale key would suppress the wake-up: start a fresh round.
          this.resetNudge(agent.session, plan.planId)
        }
      } catch (error) {
        this.ctx.logger.warn('forge-mode: resume redelivery round failed %o', error)
        return
      }
    }
    this.nudgeSummary(agent, plan.planId)
  }

  async wakeSummary(agent, planId) {
    if (!this.isLive(agent)) return { status: 'refused', reason: this.hostText(agent, 'liveRoot') }
    const state = this.safeState(agent.session)
    if (!state || state.plan?.planId !== planId || !state.active || state.plan.closed
      || !state.plan.confirmed || !allSelectedTerminal(state.plan.confirmed, state.runs ?? {}, { gate: this.store.get().gateOnFailedChecks === true })
      || summaryClosesRound(state)
      // A Lead-enriched undecided summary is already written: there is nothing
      // to wake (an undecided Host summary is the only wake target).
      || (state.summary !== null && state.summary.source !== 'host' && state.decided === null)) {
      return { status: 'settled', reason: this.hostText(agent, 'wakeUnavailable') }
    }
    // A stage being restarted: nudgeSummary would refuse silently.
    if (this.scheduler.anyBusy?.(agent.session, selectedStages(state.plan.confirmed).map(stage => stage.id))) {
      return { status: 'settled', reason: this.hostText(agent, 'starting') }
    }
    this.resetNudge(agent.session, planId)
    this.nudgeSummary(agent, planId)
    return { status: 'accepted', kind: 'wake-summary' }
  }
}
