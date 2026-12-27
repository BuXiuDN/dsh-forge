/** Forge Lead tools and the scoped stage-report submission tool. */

import { randomUUID } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { RECORD, summaryCounts } from '../events.js'
import { memoryForPlan } from '../memory.js'
import { normalizePlan } from '../plan.js'
import { STAGE_REPORT_SCHEMA } from '../prompt.js'
import { allSelectedTerminal, normalizeReport } from '../scheduler.js'
import { buildSummary as buildSummaryData } from '../summary.js'

function newPlanId() {
  return `plan-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
}

function stageReportParameters() {
  const { delivered, checks, leftovers, files, contracts } = STAGE_REPORT_SCHEMA.properties
  const { required, properties, ...checkItem } = checks.items
  return {
    delivered: { ...delivered, required: true },
    checks: { ...checks, required: true, items: { ...checkItem,
      properties: { ...properties, ...Object.fromEntries(required.map(name => [name, { ...properties[name], required: true }])) },
    } },
    leftovers: { ...leftovers, required: true },
    files,
    contracts,
  }
}

export class ToolHost {
  /* --------------------------------------------------------------- tools */

  registerTools(ctx) {
    const definitions = []
    const register = (tool, options) => {
      if (typeof ctx.tools.include === 'function') definitions.push({ tool, when: options.when })
      else ctx.tools.register(tool, options)
    }
    const visible = ({ agent }) => {
      try {
        return agent !== undefined && this.isRoot(agent) && this.active(agent.session)
      } catch {
        return false
      }
    }
    register(defineTool({
      name: 'forge_propose_stages',
      description: this.hostText(null, 'proposeDescription'),
      parameters: {
        goal: { type: 'string', required: true, description: this.hostText(null, 'goalDescription') },
        acceptance: { type: 'array', required: true, items: { type: 'string' }, description: this.hostText(null, 'acceptanceDescription') },
        stages: {
          type: 'array',
          required: true,
          items: {
            type: 'object',
            additionalProperties: true,
            properties: {
              id: { type: 'string', required: true, description: this.hostText(null, 'idDescription') },
              title: { type: 'string', required: true },
              description: { type: 'string', required: true, description: this.hostText(null, 'stageDescription') },
              acceptance: { type: 'array', required: true, items: { type: 'string' } },
              dependencies: { type: 'array', items: { type: 'string' } },
              summary: { type: 'string', description: this.hostText(null, 'stageSummaryDescription') },
              writeScope: { type: 'string', description: this.hostText(null, 'scopeDescription') },
              role: { type: 'string', description: this.hostText(null, 'roleDescription') },
            },
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            planId: { type: 'string', required: true },
            stages: { type: 'number', required: true },
            status: { type: 'string', required: true },
            warnings: { type: 'array', items: { type: 'string' } },
            warningsTitle: { type: 'string' },
          },
        },
        presentationMeta: (_args, value) => ({ warnings: Array.isArray(value.warnings) ? value.warnings.length : 0 }),
        render: (_args, value) => [{
          type: 'text',
          text: [
            this.hostText(null, 'planSubmitted', value),
            ...(Array.isArray(value.warnings) && value.warnings.length > 0
              ? [value.warningsTitle ?? this.hostText(null, 'planWarnings'), ...value.warnings.map(item => `- ${item}`)]
              : []),
          ].join('\n'),
        }],
      },
      // User-facing card: stage titles only, no internal stage ids (UX-4.3).
      presentCall: args => ({
        card: 'generic',
        title: this.hostText(null, 'planTitle'),
        kind: 'other',
        content: [{
          type: 'text',
          text: `${args.goal ?? ''}\n\n${(Array.isArray(args.stages) ? args.stages : []).map(stage => `- ${stage.title ?? stage.id}`).join('\n')}`,
        }],
      }),
      // User-facing result card: stage count only, never the planId or the
      // Lead-directed warnings (UX-4.3). The model still sees the full render.
      presentResult: (args, result) => {
        const stages = Array.isArray(args?.stages) ? args.stages.length : 0
        const corrected = Number(result?.meta?.warnings) || 0
        return {
          card: 'generic',
          title: this.hostText(null, 'planTitle'),
          content: [{
            type: 'text',
            text: [
              this.hostText(null, 'planSubmittedUser', { stages }),
              ...(corrected > 0 ? [this.hostText(null, 'planAutoCorrected', { count: corrected })] : []),
            ].join('\n'),
          }],
        }
      },
      execute: (args, exec) => this.proposeStages(args, exec),
    }), { when: visible })

    register(defineTool({
      name: 'forge_report_summary',
      description: this.hostText(null, 'summaryDescription'),
      parameters: {
        delivered: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: true,
            properties: {
              stageId: { type: 'string', required: true },
              summary: { type: 'string', required: true },
            },
          },
        },
        checks: {
          type: 'array',
          description: this.hostText(null, 'summaryChecksDescription'),
          items: {
            type: 'object',
            additionalProperties: true,
            properties: {
              stageId: { type: 'string', required: true },
              index: { type: 'number', description: 'A1 = 1' },
              text: { type: 'string', required: true },
              status: { type: 'string', required: true, description: 'passed | failed | skipped' },
              reason: { type: 'string' },
            },
          },
        },
        leftovers: { type: 'array', items: { type: 'string' }, description: this.hostText(null, 'summaryLeftoversDescription') },
        commentary: { type: 'string', description: this.hostText(null, 'commentaryDescription') },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            outcome: { type: 'string', required: true },
            passed: { type: 'number', required: true },
            total: { type: 'number', required: true },
            extraFailed: { type: 'number', required: true },
            leftovers: { type: 'number', required: true },
            delivered: { type: 'number', required: true },
            completed: { type: 'number', required: true },
            totalStages: { type: 'number', required: true },
            ignored: { type: 'number' },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: this.hostText(null, 'summarySubmitted', value),
        }],
      },
      presentCall: () => ({
        card: 'generic',
        title: this.hostText(null, 'summaryTitle'),
        kind: 'other',
        content: [{ type: 'text', text: this.hostText(null, 'summaryLoading') }],
      }),
      presentResult: (_args, result) => ({ card: 'generic', title: this.hostText(null, 'summaryTitle'), content: result.content }),
      execute: (args, exec) => this.reportSummary(args, exec),
    }), {
      when: ({ agent }) => {
        try {
          if (agent === undefined || !this.isRoot(agent) || !this.active(agent.session)) return false
          const confirmed = this.state(agent.session).plan?.confirmed
          return confirmed !== null && confirmed !== undefined
        } catch {
          return false
        }
      },
    })
    // DSH 0.4 queries a scoped registry instead of accepting the old `when`
    // registration option. Unscoped lookup supplies the registry inventory.
    if (definitions.length > 0) {
      const getAll = scope => definitions.filter(entry => scope === undefined || entry.when({ agent: scope })).map(entry => entry.tool)
      ctx.tools.include({ getAll, get: (name, scope) => getAll(scope).find(tool => tool.name === name) })
    }
  }

  registerStageReport(agent, childId, guard) {
    // Commit only after the host's result policies accept the call. A nested
    // submission also waits for its enclosing tool's successful result.
    const staged = new Map()
    let nested
    const settled = () => guard.report !== undefined || nested !== undefined
    const removeTool = agent.ctx.tools.register(defineTool({
      name: 'forge_submit_stage_report',
      description: this.hostText(guard.parent, 'stageReportDescription'),
      parameters: stageReportParameters(),
      output: {
        schema: { type: 'boolean' },
        render: () => [{ type: 'text', text: this.hostText(guard.parent, 'stageReportRecorded') }],
      },
      execute: async (args, exec) => {
        const unavailable = () => new Error(this.hostText(guard.parent, 'stageReportUnavailable'))
        if (exec.agent !== agent || this.ctx.agents.get(childId) !== agent || agent.session.id !== childId
          || this.modelGuards.get(childId) !== guard || guard.disposed || guard.signal.aborted || exec.signal?.aborted
          || guard.actualRoute === null || guard.mismatch !== undefined || !this.isLive(guard.parent)) throw unavailable()
        const state = this.safeState(guard.parent.session)
        const plan = state?.plan
        const run = state?.runs?.[guard.stageId]
        const matchingRun = run?.status === 'running' && run.attempt === guard.attempt
          && (guard.reportFollowUp === true || run.childSessionId === childId)
        const starting = guard.reportFollowUp !== true && (run?.attempt ?? 0) < guard.attempt
        if (!state?.active || plan?.planId !== guard.planId || plan.closed || plan.stopped
          || !plan.confirmed?.stages.some(stage => stage.id === guard.stageId && stage.selected === true)
          || (!matchingRun && !starting)) throw unavailable()
        if (settled() || staged.size > 0) throw new Error(this.hostText(guard.parent, 'stageReportDuplicate'))
        const report = normalizeReport(args)
        if (!report?.checks.length) throw new Error(this.hostText(guard.parent, 'stageReportEmpty'))
        exec.concludeTurn()
        staged.set(exec, report)
        return true
      },
    }))
    const removeResult = agent.ctx.on('tools/result', (exec, result) => {
      const report = staged.get(exec)
      if (report !== undefined) {
        staged.delete(exec)
        if (result.isError || result.concludesTurn !== true) return
        if (exec.parent === undefined) guard.report = report
        else nested = { token: exec.parent.token, report }
      } else if (nested !== undefined && exec.token === nested.token) {
        if (!result.isError && result.concludesTurn === true) guard.report = nested.report
        nested = undefined
      }
    })
    const removeGuard = agent.ctx.tools.guard(() => settled() ? this.hostText(guard.parent, 'stageReportDuplicate') : undefined)
    return () => {
      staged.clear()
      removeGuard()
      removeResult()
      removeTool()
    }
  }

  async proposeStages(args, exec) {
    const agent = exec.agent
    if (agent === undefined || !this.active(agent.session)) throw new Error(this.hostText(null, 'proposeMode'))
    if (!this.isRoot(agent)) throw new Error(this.hostText(null, 'proposeRoot'))
    const config = this.store.get()
    if (!config.enabled) throw new Error(this.hostText(null, 'disabledShort'))
    const state = this.state(agent.session)
    const runs = state.runs ?? {}
    const running = Object.values(runs).some(run => run.status === 'running')
    const confirmed = state.plan?.confirmed
    const activePlan = confirmed !== null && confirmed !== undefined
      && state.plan.closed !== true && state.summary === null
    const retesting = state.decided?.decision === 'retest' && state.summary !== null
    if (running || retesting || (activePlan && !allSelectedTerminal(confirmed, runs, { gate: config.gateOnFailedChecks === true }))) {
      throw new Error(this.hostText(null, 'existingPlan'))
    }
    const { plan, problems, warnings } = normalizePlan(args, { maxStages: config.maxStages })
    if (problems.length > 0) {
      throw new Error(this.hostText(agent, 'invalidPlan', { problems: problems.join('; ') }))
    }
    // Fixable issues were auto-corrected; report them to the Lead. The header
    // uses the agent's locale too, so one render never mixes two languages.
    const warningText = warnings.map(item => this.hostText(agent, item.code, item))
    const warningsTitle = warningText.length === 0 ? null : this.hostText(agent, 'planWarnings')
    const planId = newPlanId()
    this.append(agent.session, RECORD.planProposed, {
      planId,
      callId: exec.callId,
      goal: plan.goal,
      acceptance: plan.acceptance,
      stages: plan.stages,
      // Localized so the Client projection can show what the Host corrected.
      ...(warningText.length === 0 ? {} : { warnings: warningText }),
      // UX-2.3: expose remembered routes/acceptance and the preset routes so
      // the Client can prefill the confirmation card.
      memory: memoryForPlan(config.memory, config.presets, plan.stages),
      proposedAt: Date.now(),
    })
    this.scheduleTextFallback(agent, planId)
    // The plan goal is the first real requirement; repair a legacy Forge title.
    this.repairSessionTitle(agent.session, plan.goal)
    return {
      planId,
      stages: plan.stages.length,
      status: 'awaiting-user',
      ...(warningText.length === 0 ? {} : { warnings: warningText, warningsTitle }),
    }
  }

  async reportSummary(args, exec) {
    const agent = exec.agent
    if (agent === undefined || !this.isRoot(agent) || !this.active(agent.session)) throw new Error(this.hostText(null, 'summaryMode'))
    const state = this.state(agent.session)
    const plan = state.plan
    const confirmed = plan?.confirmed
    if (confirmed === null || confirmed === undefined) throw new Error(this.hostText(null, 'noConfirmedStages'))
    // A stage restarted by the user (retry being started) is not settled yet.
    if (!allSelectedTerminal(confirmed, state.runs ?? {}, { gate: this.store.get().gateOnFailedChecks === true })
      || this.scheduler.anyBusy?.(agent.session, confirmed.stages.filter(stage => stage.selected === true).map(stage => stage.id))) {
      throw new Error(this.hostText(null, 'unsettled'))
    }
    // The Host summary is already actionable; once the user decided this
    // round, a late enrichment must not reopen it.
    if (state.decided !== null && state.decided.decision !== 'retest') {
      throw new Error(this.hostText(agent, 'summaryDecided'))
    }
    const ignored = []
    const summary = buildSummaryData(plan, confirmed, state.runs ?? {}, args, exec.callId, state.summary, { source: 'lead', ignored })
    this.append(agent.session, RECORD.summary, summary)
    this.scheduleSummaryFallback(agent, plan.planId)
    return { outcome: 'awaiting-user', ...summaryCounts(summary), ignored: ignored.length }
  }
}
