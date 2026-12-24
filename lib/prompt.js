/**
 * Model-facing prompt text for Forge mode. Pure string builders only.
 */

import { acceptancePoints, pointLabel, unpassedPoints } from './checks.js'

/**
 * `forge:policy` section, order 520 (between PLAN_POLICY 500 and TEAM_POLICY
 * 600). The stage range follows the current `maxStages` setting.
 */
export function policyText({ maxStages = 12 } = {}) {
  const max = Number.isSafeInteger(maxStages) && maxStages > 1 ? maxStages : 12
  return `You are in Forge mode. You are the lead who plans, dispatches stages to subagents, and reports the result. Work through the stages instead of editing files yourself unless the user explicitly asks you to.

1. First understand the request by read-only inspection of the repository. Do not start implementing before the user confirms a plan.
2. Call forge_propose_stages with 2-${max} stages. Every stage description must be self-contained because the subagent does not see this conversation: state the goal, the files or areas involved, what to implement, how to verify it, and the stage's own acceptance points. Give each stage a short user-facing summary (at most 40 characters, no file lists). Use dependencies only where one stage genuinely needs another stage's output. Make forge_propose_stages the only and final tool call of your response.
3. The user selects stages and may choose a different provider/model per stage. Execution starts automatically after confirmation. Never re-dispatch the stages yourself with other subagent tools.
4. Do not wait for per-stage messages: the host runs every stage and, once all selected stages have settled, writes the task summary itself from the stage reports, so the user can accept, retest, or rework right away. You then receive one [Forge] message with each stage's status and its acceptance points (A1, A2…) that did not pass. You may call forge_report_summary once to enrich that summary with an overall commentary, delivery notes, leftovers, and optional checks. The stage report is authoritative: for an acceptance point the stage report did not cover, you may set any status; you may mark a point the stage reported passed as failed with a reason; you cannot upgrade a point the stage reported failed or skipped. Checks outside the acceptance points are counted separately. Then follow the user's decision: accepted completes this plan while Forge stays enabled for the next request; retest means the host runs a verification stage for the added checks and updates the summary; rework means propose a new plan that incorporates the feedback. Never turn Forge off unless the user explicitly asks.
5. If forge_propose_stages reports invalid input, fix the reported problems and call it again. If it accepts the plan with warnings, the plan is already submitted: do not call it again. If the user cancels, stop and wait for further instructions.
6. Declare writeScope as one literal workspace-relative path (for example src/cart.js) or one directory ending in /** (for example src/cart/**). Use writeScope "none" for a read-only stage that changes no files; it runs without a write lease. Shared files need dependencies. Missing, ambiguous, or overlapping scopes are serialized by the host. A scope is a scheduling hint and does not grant filesystem access.
7. Write user-facing text in the user's language. Keep stage ids short, lower-case, and stable.
8. In replies to the user, never mention tool names, the planId, or stage ids. Refer to stages by their titles.`
}

/** Policy text for the default `maxStages` (12). */
export const POLICY = policyText()

/** Structured stage report requested from every stage subagent. */
export const STAGE_REPORT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    delivered: { type: 'array', items: { type: 'string' }, description: 'Concise Markdown describing what this stage delivered, preserving useful lists and code formatting.' },
    checks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          // DSH's structured-output subset rejects `minimum`; checkIndex validates the value on receipt.
          index: { type: 'integer', description: 'Positive number of the acceptance point: 1 for A1, 2 for A2, and so on.' },
          text: { type: 'string', description: 'The acceptance point text.' },
          status: { type: 'string', enum: ['passed', 'failed', 'skipped'] },
          evidence: { type: 'string', description: 'Optional short evidence: command run, test name, or file and line.' },
        },
        required: ['index', 'text', 'status'],
      },
      description: 'Exactly one entry per numbered acceptance point (A1, A2…) of this stage.',
    },
    leftovers: { type: 'array', items: { type: 'string' }, description: 'Known gaps, conflicts, or access the stage could not obtain.' },
    files: { type: 'array', items: { type: 'string' }, description: 'Optional. Workspace-relative paths this stage created or changed.' },
    contracts: { type: 'array', items: { type: 'string' }, description: 'Optional. Interfaces later stages can rely on: exported functions and signatures, routes, schemas, config keys, commands.' },
  },
  required: ['delivered', 'checks', 'leftovers'],
})

const bullets = (label, items) => (items?.length ? [`${label}:`, ...items.map(item => `- ${item}`)] : [])

/** One upstream (or, for a retest, plan) stage result; files/contracts come first. */
function resultLines(item) {
  const lines = [`### ${item.title} (${item.status})`]
  if (item.childSessionId !== undefined) lines.push(`Child session: ${item.childSessionId}`)
  lines.push(...bullets('Files', item.files), ...bullets('Contracts', item.contracts))
  if (item.delivered) lines.push(item.files?.length || item.contracts?.length ? 'Delivered (abridged):' : 'Delivered:', item.delivered)
  lines.push(...bullets('Failed checks', item.failedChecks), ...bullets('Leftovers', item.leftovers))
  return lines
}

/**
 * Self-contained prompt for one stage subagent.
 * `upstream` holds the results of `stage.dependencies` (P0-1); `planResults`
 * the delivered work of every stage plus the failed summary checks (retest
 * stages, P1-7); `retry` the user's feedback and the previous attempt (P0-5).
 */
export function childPrompt({ goal, acceptance, stage, sharedCwdNote = true, upstream = [], planResults = null, retry = null }) {
  const lines = [
    'You are a Forge stage subagent. You cannot ask the human questions and cannot request approvals. If something needs access beyond your sandbox, state it in leftovers instead of retrying.',
    'Work visibly like a normal conversation: before and after meaningful file reads, commands, edits, or checks, send concise plain-text progress updates describing the operation and its result. Keep tool calls and their results as ordinary visible tool activity. Do not put operational details, findings, or the final summary only in hidden reasoning; summarize them in normal assistant messages without revealing private chain-of-thought.',
    '',
    `Overall goal: ${goal}`,
  ]
  if (acceptance.length > 0) {
    lines.push('', 'Global acceptance criteria:', ...acceptance.map(item => `- ${item}`))
  }
  lines.push(
    '',
    `Stage: ${stage.title}`,
    `Task: ${stage.description}`,
  )
  lines.push('', 'Stage acceptance (report each point by its number):',
    ...acceptancePoints(stage).map((item, index) => `${pointLabel(index + 1)}. ${item}`))
  if (stage.readOnly === true) {
    lines.push('', 'This stage is declared read-only: inspect, run checks, and report, but do not create, modify, or delete any file. It runs without a write lease alongside writing stages. Report any change you think is needed in leftovers.')
  } else {
    if (stage.writeScope !== undefined) {
      lines.push('', `Declared write scope (a scheduling hint, not filesystem permission): ${stage.writeScope}`)
    }
    lines.push('', 'Do not expand your declared write scope or change a shared file outside it. Report any required out-of-scope change in leftovers so the lead can schedule it separately. Existing sandbox permissions still apply.')
  }
  if (stage.role !== undefined) lines.push('', `Role hint: ${stage.role}`)
  if (upstream.length > 0) {
    lines.push('', 'Upstream results (stages this stage depends on). Build on them instead of re-discovering their work; prefer the listed files and contracts, and inspect the workspace or child session when you need more detail:')
    for (const item of upstream) lines.push('', ...resultLines(item))
  }
  if (planResults !== null && (planResults.stages.length > 0 || planResults.failedChecks.length > 0)) {
    lines.push('', 'Plan results so far (what every earlier stage delivered). Verify against this work; do not redo it:')
    for (const item of planResults.stages) lines.push('', ...resultLines(item))
    if (planResults.failedChecks.length > 0) lines.push('', ...bullets('Checks that failed in the last summary', planResults.failedChecks))
  }
  if (retry !== null) {
    lines.push('', 'This is a retry of the stage. Fix what the previous attempt left unresolved and keep what already works.')
    if (retry.feedback) lines.push('', 'User feedback for this retry:', retry.feedback)
    if (retry.delivered) lines.push('', 'Previous attempt delivered:', retry.delivered)
    lines.push(...(retry.failedChecks?.length ? ['', ...bullets('Previous failed checks', retry.failedChecks)] : []))
    lines.push(...(retry.leftovers?.length ? ['', ...bullets('Previous leftovers', retry.leftovers)] : []))
  }
  if (sharedCwdNote) {
    lines.push(
      '',
      'The working directory is shared with other stages running in parallel. Do not reformat or rewrite unrelated code. Keep edits within the declared write scope and report any required shared-file change outside it in leftovers.',
    )
  }
  lines.push(
    '',
    'Before the machine-readable report, send a concise plain-text completion message visible in the child conversation. Summarize what you did, the important files or behavior affected, the checks or commands you ran, and any remaining issue. The structured report is for Forge bookkeeping and does not replace this visible final response.',
    'Finish by producing the structured stage report with delivered[], checks[], and leftovers[]. Give exactly one check per numbered stage acceptance point: index (1 for A1, 2 for A2…), the point text, status passed|failed|skipped, and optional short evidence. Use skipped only for a point that does not apply. Return it as your structured output.',
  )
  lines.push('Optionally add files[] (paths you created or changed) and contracts[] (interfaces later stages can rely on); dependent stages receive them first.')
  return lines.join('\n')
}

/**
 * One-time follow-up when a stage finished without a structured report
 * (P0-5): ask only for the report, never for more work.
 */
export function reportFollowUpPrompt({ stage, output = '', childSessionId }) {
  return [
    'You are a Forge stage subagent. The previous subagent of this stage finished without returning the structured stage report. Your only task is to produce that report.',
    'Do not modify files and do not continue the work. Inspect the workspace read-only if you need to confirm what was done.',
    '',
    `Stage: ${stage.title}`,
    `Task: ${stage.description}`,
    '', 'Stage acceptance (report each point by its number):',
    ...acceptancePoints(stage).map((item, index) => `${pointLabel(index + 1)}. ${item}`),
    ...(childSessionId === undefined ? [] : ['', `Previous child session: ${childSessionId}`]),
    ...(output === '' ? [] : ['', 'Final text of the previous subagent:', output]),
    '',
    'First send a concise plain-text completion message visible in the child conversation summarizing what the previous attempt actually did and what remains unresolved; do not put that summary only in hidden reasoning.',
    'Return the structured stage report: delivered[], checks[] with exactly one entry per numbered acceptance point (index, the point text, status passed|failed|skipped, optional evidence), leftovers[], and optionally files[] and contracts[]. Mark a point passed only when you can confirm it.',
  ].join('\n')
}

/** Message that wakes the Lead after a plan decision. */
export function planDecisionMessage(kind, details = {}) {
  if (kind === 'start') {
    return `[Forge] 用户已确认执行 ${details.count ?? 0} 个阶段。Host 调度器已自动启动，不要自己用其它子代理工具重复派发。全部阶段结束后 Host 会直接生成任务小结并通知你一次，期间无需等待或轮询。`
  }
  if (kind === 'replan') {
    return `[Forge] 用户要求重新规划：${details.feedback ?? '（未填写说明）'}。请按反馈修正后再次调用 forge_propose_stages。`
  }
  if (kind === 'cancel') {
    return '[Forge] 用户取消了该阶段计划。等待用户进一步指示，不要执行任何阶段。'
  }
  return '[Forge] 用户关闭了 Forge 模式。'
}

const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (_match, name) => String(values[name] ?? ''))

/**
 * Default (Chinese) copy for the all-settled notice. Callers pass the same
 * keys through the host locale so the expanded body follows the user's
 * language; the collapsed notice summary is localized separately by `steer`.
 */
const SETTLED_COPY = Object.freeze({
  head: '[Forge] 所有已选阶段已结束，Host 已按阶段报告生成任务小结（验收通过 {passed}/{total}），用户现在就可以接受、补测或返工。',
  noSummaryHead: '[Forge] 所有已选阶段已结束。',
  results: '阶段结果：',
  acceptance: '验收：{passed}/{total} 通过',
  notPassed: '未通过 {point}：{text}',
  evidence: '（证据：{evidence}）',
  leftovers: '遗留：{items}',
  diagnostic: '诊断：{text}',
  instruction: '可以调用一次 forge_report_summary 补充整体评述（commentary）、交付说明与遗留问题；checks 可省略，只用于补充阶段报告漏掉的验收项（stageId + index），或把已通过的项改为 failed 并写明 reason，不能把未通过的项改为通过。机器可读的阶段数据在上面的 json 代码块中。没有补充时直接结束本回合，等待用户决定。',
})

/** Structured stage results carried by the all-settled notice (machine data). */
export function allSettledData(plan, stages, runs) {
  return stages.map(stage => {
    const run = runs[stage.id] ?? {}
    const points = acceptancePoints(stage)
    const unpassed = unpassedPoints(stage, run)
    return {
      id: stage.id,
      title: stage.title,
      status: run.status ?? 'pending',
      delivered: (run.delivered ?? []).slice(0, 3).map(value => String(value).slice(0, 800)),
      acceptance: { passed: points.length - unpassed.length, total: points.length },
      notPassed: unpassed.map(item => ({ ...item, text: String(item.text).slice(0, 500), ...(item.evidence === undefined ? {} : { evidence: String(item.evidence).slice(0, 300) }) })),
      leftovers: (run.leftovers ?? []).slice(0, 3),
      diagnostic: run.diagnostic ?? null,
    }
  })
}

/**
 * Message sent to the Lead once every selected stage settled. The Host summary
 * (when given) is already actionable; the Lead may only enrich it. Human text
 * comes first; the structured results follow in one fenced json block at the
 * end so a transcript bubble never opens with a JSON dump.
 */
export function allSettledMessage(plan, stages, runs, summary = null, copy = {}) {
  const labels = { ...SETTLED_COPY, ...copy }
  const results = allSettledData(plan, stages, runs)
  const head = summary === null
    ? labels.noSummaryHead
    : fill(labels.head, { passed: summary.checks?.passed ?? 0, total: summary.checks?.total ?? 0 })
  const lines = [head, '', labels.results]
  for (let index = 0; index < stages.length; index += 1) {
    const stage = stages[index]
    const result = results[index]
    lines.push(`### ${stage.title} (${result.status})`)
    lines.push(`- ${fill(labels.acceptance, result.acceptance)}`)
    for (const point of result.notPassed) {
      const evidence = point.evidence === undefined ? '' : fill(labels.evidence, { evidence: point.evidence })
      lines.push(`- ${fill(labels.notPassed, { point: point.point, text: point.text })}${evidence}`)
    }
    if (result.leftovers.length > 0) lines.push(`- ${fill(labels.leftovers, { items: result.leftovers.join('；') })}`)
    if (result.diagnostic !== null && result.diagnostic !== '') lines.push(`- ${fill(labels.diagnostic, { text: result.diagnostic })}`)
  }
  lines.push('', '```json', JSON.stringify({ planId: plan.planId, stages: results }), '```', '', labels.instruction)
  return lines.join('\n')
}

/**
 * Message that wakes the Lead after a summary decision. A retest has no
 * message: the Host starts the retest stage itself and the all-settled
 * notice of that round reports its result (P1-7).
 */
export function summaryDecisionMessage(decision, details = {}) {
  if (decision === 'rework') {
    return `[Forge] 用户要求返工：${details.note ?? '（未填写说明）'}。请据此重新调用 forge_propose_stages。`
  }
  return '[Forge] 用户接受了本次任务小结。本轮已结束，Forge 模式保持开启，等待用户提出下一个需求；不要自行开始新任务。'
}
