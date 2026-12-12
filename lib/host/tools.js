/** The `forge_propose_stages` and `forge_report_summary` tools. */

import { randomUUID } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { RECORD } from '../events.js'
import { memoryForPlan } from '../memory.js'
import { normalizePlan } from '../plan.js'
import { allSelectedTerminal } from '../scheduler.js'
import { buildSummary as buildSummaryData } from '../summary.js'

function newPlanId() {
  return `plan-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
}

export class ToolHost {
  /* --------------------------------------------------------------- tools */

  registerTools(ctx) {
    const visible = ({ agent }) => {
      try {
        return agent !== undefined && this.isRoot(agent) && this.active(agent.session)
      } catch {
        return false
      }
    }
    ctx.tools.register(defineTool({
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

    ctx.tools.register(defineTool({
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
        leftovers: { type: 'array', items: { type: 'string' } },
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
    if (agent === undefined || !this.active(agent.session)) throw new Error(this.hostText(null, 'summaryMode'))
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
    return { outcome: 'awaiting-user', passed: summary.checks.passed, total: summary.checks.total, ignored: ignored.length }
  }
}
