/** Forge mode switching, closing the open plan and interrupted-run reconciliation. */

import { RECORD, stageSettledData } from '../events.js'
import { allSelectedTerminal, isReady, selectedStages } from '../scheduler.js'

export class ModeHost {
  /* ---------------------------------------------------------------- mode */

  stopScheduler(agent) {
    try {
      const planId = this.state(agent.session).plan?.planId
      if (planId !== undefined) this.scheduler.stop(agent, planId)
    } catch {
      /* the projection may not be ready */
    }
  }

  set(agent, active) {
    try {
      return this.setInner(agent, active)
    } catch (error) {
      this.ctx.logger.warn('forge-mode: mode switch failed %o', error)
      return 'failed'
    }
  }

  /**
   * Close the plan that is still in play once Forge mode is switched off, so
   * no card keeps offering actions that would relaunch subagents:
   *   - proposed but not confirmed: "start" must go away;
   *   - confirmed but not finished (stages pending/running, or no summary
   *     yet): the caller already stopped the scheduler, the plan is closed
   *     and the closing decision is recorded.
   * A finished plan (summary decided) keeps its records untouched.
   */
  closeOpenPlan(agent) {
    const session = agent.session
    const state = this.safeState(session)
    if (state === null) return
    const plan = state.plan
    if (plan === null || plan.closed === true) return
    if (plan.confirmed === null) {
      // proposed: close it below
    } else if (plan.confirmed === undefined) {
      return
    } else if (state.decided !== null || (state.summary !== null && allSelectedTerminal(plan.confirmed, state.runs ?? {}))) {
      return // finished: nothing in play
    }
    try {
      this.append(session, RECORD.planDecision, { planId: plan.planId, kind: 'off', at: Date.now() })
    } catch (error) {
      this.ctx.logger.warn('forge-mode: failed to close the open plan %o', error)
    }
  }

  setInner(agent, active) {
    const session = agent.session
    const pending = this.pending.get(session)
    const target = pending?.active ?? this.loggedActive(session)
    if (active === target) return 'noop'
    if (active === false) {
      this.stopScheduler(agent)
      this.closeOpenPlan(agent)
    }
    const openTurn = this.ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== null
    if (openTurn) {
      this.pending.set(session, { active })
      return this.loggedActive(session) === active ? 'cancelled' : 'queued'
    }
    if (active === this.loggedActive(session)) {
      this.pending.delete(session)
      return 'cancelled'
    }
    this.append(session, RECORD.mode, { active })
    this.pending.delete(session)
    return 'committed'
  }

  reconcileInterrupted(agent) {
    if (!this.isRoot(agent)) return
    const session = agent.session
    if (this.scheduler.hasRun(session)) return
    const state = this.safeState(session)
    if (state === null) return
    const confirmed = state.plan?.confirmed
    if (confirmed === null || confirmed === undefined) return
    if (!this.active(session) || state.plan.closed) return
    // A restart closes an orphaned child as interrupted. A pending start or
    // an already scheduled safe retry can continue when the plan is open.
    const stopped = state.plan.stopped === true
    for (const stage of confirmed.stages) {
      if (stage.selected !== true) continue
      const run = state.runs?.[stage.id]
      if (!stopped && (run?.status === 'retry_wait' || (run?.status === 'interrupted' && run.stopReason === 'interrupted'))) {
        this.scheduler.scheduleRecovery?.(agent, confirmed.planId, stage.id)
        continue
      }
      if (run?.status !== 'running' && !(stopped && run?.status === 'retry_wait')) continue
      try {
        this.append(session, RECORD.stageSettled, stageSettledData({
          planId: confirmed.planId,
          stageId: stage.id,
          status: 'interrupted',
          attempt: run.attempt ?? 1,
          route: run.route ?? null,
          expectedRoute: run.expectedRoute ?? stage.expectedRoute ?? run.route,
          actualRoute: run.actualRoute,
          autoRetries: run.autoRetries ?? 0,
          childSessionId: run.childSessionId,
          stopReason: stopped ? 'aborted' : 'interrupted',
          reasonCode: stopped ? 'restarted_stopped' : 'restarted',
          diagnostic: this.hostText(agent, stopped ? 'restartedStopped' : 'restarted'),
          delivered: [],
          checks: [],
          leftovers: [],
        }))
        if (!stopped) this.scheduler.scheduleRecovery?.(agent, confirmed.planId, stage.id)
      } catch (error) {
        this.ctx.logger.warn('forge-mode: failed to mark interrupted %o', error)
      }
    }
    this.resumeReadyStages(agent, confirmed.planId)
  }

  /**
   * Fallback after the recoveries above: a confirmed, open, not stopped plan
   * whose only work left is ready pending stages (persisted while a start was
   * in its route check, capacity or write queue when DSH stopped) would never
   * continue on its own. Resume it when no run is active.
   */
  resumeReadyStages(agent, planId) {
    const session = agent.session
    if (this.scheduler.hasRun(session)) return
    const state = this.safeState(session)
    const plan = state?.plan
    const confirmed = plan?.confirmed
    if (confirmed === null || confirmed === undefined || plan.planId !== planId) return
    if (!this.active(session) || plan.closed || plan.stopped === true) return
    if (state.summary !== null && state.decided?.decision !== 'retest') return
    const runs = state.runs ?? {}
    // With the needs_attention gate on, dependents of an unhandled stage are
    // not ready: they wait for the user, not for a restart.
    const gate = this.store.get().gateOnFailedChecks === true
    if (!selectedStages(confirmed).some(stage => isReady(confirmed, runs, stage.id, { gate }))) return
    this.scheduler.resume(agent, planId)
  }
}
