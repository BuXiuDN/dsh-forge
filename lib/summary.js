/**
 * Host-side task summary, written by the Host once every selected stage
 * settled (`source: 'host'`) and enriched by `forge_report_summary`
 * (`source: 'lead'`).
 *
 * The Host owns the pass/total count: every selected stage contributes one
 * check per numbered acceptance point (A1, A2…). The stage report is the
 * authority: its check for a point is found by `index`, then by text (see
 * checks.js); a point no stage check claims is judged `failed` by the Host
 * (`skipped` for a skipped stage) and keeps the acceptance text. A Lead check
 * may only fill such a missed point of a completed stage, or turn a passed
 * point into failed with a reason; it never upgrades a point. Checks outside
 * the acceptance points (unmatched stage checks, Lead extras, global checks)
 * go to `extraChecks` and never enter the stage pass rate.
 */

import { CHECK_STATUSES, summaryData, summaryLeftoversOf, truncate } from './events.js'
import { statusOf } from './scheduler.js'
import { isRetestStage } from './plan.js'
import { isEmptyLeftover, titleStageIds } from './leftovers.js'
import { acceptancePoints, checkIndex, matchChecks } from './checks.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const list = value => (Array.isArray(value) ? value : [])
const MAX_EXTRA_ITEMS = 100
const DELIVERY_FALLBACKS = Object.freeze({
  skipped: '已跳过', failed: '执行失败', interrupted: '已中断',
  blocked: '被阻塞', no_report: '交付未核实，阶段报告缺失',
})
// Pre-index summaries stored Lead checks as `model`.
const isLeadItem = item => item?.source !== 'stage' && item?.source !== 'host'

/**
 * Whether the user's summary decision closed the round. An undecided summary
 * (Host-written or Lead-enriched) only waits for optional enrichment and for
 * the user's decision, so stage retry/skip/continue stay available; a retest
 * keeps the round open until the retest round ends.
 */
export function summaryClosesRound(state) {
  if (state?.summary === null || state?.summary === undefined) return false
  if (state?.decided?.decision === 'retest') return false
  return state.decided !== null && state.decided !== undefined
}

function parseLeadChecks(raw, byId) {
  const checks = []
  for (const [position, item] of list(raw).entries()) {
    if (!isObject(item)) throw new Error(`checks[${position}] 必须是对象`)
    const stageId = String(item.stageId ?? '').trim()
    const textValue = String(item.text ?? '').trim()
    const status = String(item.status ?? '').trim()
    const index = checkIndex(item.index, textValue)
    const reason = String(item.reason ?? '').trim()
    if (textValue === '' && (index === null || stageId === '')) throw new Error(`checks[${position}].text 不能为空`)
    if (!CHECK_STATUSES.includes(status)) throw new Error(`checks[${position}].status 必须是 passed|failed|skipped`)
    if (stageId !== '' && !byId.has(stageId)) throw new Error(`checks[${position}] 引用了未选中的阶段 "${stageId}"`)
    checks.push({
      position,
      stageId,
      ...(index === null ? {} : { index }),
      text: truncate(textValue, 500),
      status,
      ...(reason === '' ? {} : { reason: truncate(reason, 1000) }),
    })
  }
  return checks
}

/**
 * Apply one Lead check to the stage-derived judgement of a point.
 * @returns the resulting item fields, or null when the Lead check is ignored.
 */
function applyLead(base, lead, completed) {
  if (lead.status === base.status) return null
  if (base.source === 'host' && completed) {
    return { status: lead.status, source: 'lead', ...(lead.reason === undefined ? {} : { reason: lead.reason }) }
  }
  if (base.status === 'passed' && lead.status === 'failed') {
    if (lead.reason === undefined) {
      if (lead.position === undefined) return null
      throw new Error(`checks[${lead.position}] 把阶段已通过的验收项改为 failed 时必须填写 reason`)
    }
    return { status: 'failed', source: 'lead', reason: lead.reason }
  }
  return null
}

/**
 * Build the summary record.
 * @param args - `forge_report_summary` arguments (`{}` for the Host summary);
 *   every field is optional.
 * @param priorSummary - the summary this one replaces or extends (retest);
 *   its deliveries, leftovers and Lead judgements are carried forward.
 * @param options.source - `host` or `lead`.
 * @param options.ignored - receives the Lead checks that were not applied
 *   (an upgrade of a stage-judged point, or a change to an unfinished stage).
 */
export function buildSummary(plan, confirmed, runs, args, callId, priorSummary = null, options = {}) {
  const source = options.source === 'host' ? 'host' : 'lead'
  const ignored = Array.isArray(options.ignored) ? options.ignored : []
  const input = isObject(args) ? args : {}
  const selected = confirmed.stages.filter(stage => stage.selected === true)
  const byId = new Map(selected.map(stage => [stage.id, stage]))
  // Only Lead-authored content is carried forward. A Host summary's deliveries
  // are synthetic fallbacks and its leftovers are rebuilt from the runs, so
  // carrying them would launder Host text as Lead content (and keep a stale
  // diagnostic after the stage was retried). Legacy summaries without a
  // `source` are Lead-authored.
  const priorIsLead = priorSummary !== null && priorSummary !== undefined && priorSummary.source !== 'host'
  const priorAt = Number.isSafeInteger(priorSummary?.at) ? priorSummary.at : 0
  // A stage that settled after the prior summary was judged has a new attempt:
  // its Lead judgements and curated delivery no longer describe the current run.
  const staleStage = stageId => {
    if (priorAt <= 0) return false
    const at = runs[stageId]?.at
    return Number.isSafeInteger(at) && at > priorAt
  }
  const priorLeadByStage = new Map()
  // The Host can carry Lead judgements into a new round. Check provenance
  // stays on each item even when the enclosing summary is Host-authored.
  for (const item of list(priorSummary?.checks?.items)) {
    if (!isLeadItem(item) || !Number.isSafeInteger(item.index) || item.stageId === '') continue
    const bucket = priorLeadByStage.get(item.stageId) ?? new Map()
    bucket.set(item.index, { index: item.index, text: item.text, status: item.status, ...(item.reason ? { reason: item.reason } : {}) })
    priorLeadByStage.set(item.stageId, bucket)
  }
  const priorDeliveredByStage = new Map()
  if (priorIsLead) {
    for (const item of list(priorSummary?.delivered)) {
      if (!priorDeliveredByStage.has(item.stageId)) priorDeliveredByStage.set(item.stageId, item)
    }
  }
  const leadChecks = parseLeadChecks(input.checks, byId)

  const items = []
  const extras = []
  const verifiedGlobalResults = new Set(leadChecks.filter(check => check.stageId === '' && check.status === 'passed' && check.reason)
    .map(check => check.text))
  for (const stage of selected) {
    const points = acceptancePoints(stage)
    const run = runs[stage.id]
    const completed = run?.status === 'completed'
    const stageMatch = matchChecks(points, list(run?.checks))
    const leadMatch = matchChecks(points, leadChecks.filter(check => check.stageId === stage.id))
    const priorLead = priorLeadByStage.get(stage.id) ?? new Map()
    const freshRetest = isRetestStage(stage) && completed && run.reportMissing !== true && staleStage(stage.id)
    points.forEach((textValue, position) => {
      const index = position + 1
      const reported = stageMatch.matched[position]
      const evidence = typeof reported?.evidence === 'string' && reported.evidence !== '' ? { evidence: reported.evidence } : {}
      const base = reported === null
        ? { status: run?.status === 'skipped' ? 'skipped' : 'failed', source: 'host' }
        : { status: reported.status, source: 'stage' }
      const lead = leadMatch.matched[position] ?? (staleStage(stage.id) ? null : priorLead.get(index)) ?? null
      const applied = lead === null ? null : applyLead(base, lead, completed)
      if (freshRetest && reported?.status === 'passed' && reported.evidence?.trim() && applied?.status !== 'failed') {
        verifiedGlobalResults.add(textValue)
      }
      if (lead !== null && applied === null && lead.position !== undefined && lead.status !== base.status) {
        ignored.push({ stageId: stage.id, index, text: textValue, status: lead.status })
      }
      items.push({ stageId: stage.id, index, text: textValue, ...(applied ?? base), ...evidence })
    })
    for (const check of stageMatch.unmatched) {
      extras.push({ stageId: stage.id, text: check.text, status: check.status, source: 'stage', ...(check.evidence ? { evidence: check.evidence } : {}) })
    }
    for (const check of leadMatch.unmatched) {
      extras.push({ stageId: stage.id, text: check.text, status: check.status, source: 'lead', ...(check.reason ? { reason: check.reason } : {}) })
    }
  }
  for (const check of leadChecks) {
    if (check.stageId !== '') continue
    extras.push({ stageId: '', text: check.text, status: check.status, source: 'lead', ...(check.reason ? { reason: check.reason } : {}) })
  }
  // Retain prior Lead extras unless repeated or a fresh, evidenced result
  // passes the exact same global criterion. Stage extras are rebuilt above.
  const seenExtra = new Set(extras.map(check => `${check.stageId}\u0000${check.text}\u0000${check.status}`))
  const priorExtras = [
    ...list(priorSummary?.extraChecks?.items),
    ...list(priorSummary?.checks?.items).filter(item => item.stageId === ''),
  ]
  for (const item of priorExtras) {
    if (!isLeadItem(item) || (item.stageId === '' && item.status === 'failed' && verifiedGlobalResults.has(item.text))) continue
    const key = `${item.stageId}\u0000${item.text}\u0000${item.status}`
    if (seenExtra.has(key)) continue
    seenExtra.add(key)
    extras.push({ stageId: item.stageId, text: item.text, status: item.status, source: 'lead', ...(item.reason ? { reason: item.reason } : {}) })
  }
  const finalExtras = extras.slice(0, MAX_EXTRA_ITEMS)
  const passed = items.filter(item => item.status === 'passed').length

  const delivered = []
  const leadDeliveries = new Map()
  for (const raw of list(input.delivered)) {
    if (!isObject(raw)) continue
    const stageId = String(raw.stageId ?? '').trim()
    const note = truncate(String(raw.summary ?? '').trim(), 16000)
    if (!byId.has(stageId) || note === '') continue
    const notes = leadDeliveries.get(stageId) ?? new Set()
    notes.add(note)
    leadDeliveries.set(stageId, notes)
  }
  const statuses = new Map()
  for (const stage of selected) {
    const run = runs[stage.id]
    const lead = leadDeliveries.get(stage.id)
    if (lead !== undefined && run?.reportMissing !== true) {
      delivered.push({ stageId: stage.id, title: stage.title, summary: truncate([...lead].join('\n\n'), 16000) })
      continue
    }
    const prior = staleStage(stage.id) ? undefined : priorDeliveredByStage.get(stage.id)
    if (prior !== undefined && prior.status === undefined && prior.summary?.trim() && run?.reportMissing !== true) {
      delivered.push({ stageId: stage.id, title: stage.title, summary: truncate(prior.summary, 16000) })
      continue
    }
    const summary = run?.reportMissing === true ? '' : (run?.delivered ?? []).join('\n\n').trim()
    if (summary !== '') {
      delivered.push({ stageId: stage.id, title: stage.title, summary: truncate(summary, 16000) })
      continue
    }
    // The text stays as the fallback for older Clients; `status` lets a new
    // Client localize the fallback instead of showing the Host's Chinese.
    const status = run?.reportMissing === true ? 'no_report' : statusOf(confirmed, runs, stage.id, statuses)
    delivered.push({
      stageId: stage.id, title: stage.title,
      summary: DELIVERY_FALLBACKS[status] ?? '未交付',
      status: Object.hasOwn(DELIVERY_FALLBACKS, status) ? status : 'not_delivered',
    })
  }

  const leftovers = []
  const leftoverReasons = []
  const seenLeftovers = new Set()
  // Leftovers are user-facing: name stages by title, not by internal id (UX-4.3).
  // Each line also keeps a structured origin so a Client can localize it.
  const addLeftover = (value, code = 'lead', stageId = '') => {
    const textValue = truncate(titleStageIds(value, confirmed.stages), 500)
    if (isEmptyLeftover(textValue) || seenLeftovers.has(textValue)) return
    seenLeftovers.add(textValue)
    leftovers.push(textValue)
    leftoverReasons.push({ code, ...(stageId === '' ? {} : { stageId }), text: textValue })
  }
  // Stage diagnostics, report gaps and blocked stages are rebuilt from the
  // current runs. Lead notes retain their original provenance across rounds.
  const priorNotes = summaryLeftoversOf(priorSummary)
  for (const item of priorNotes.leftoverReasons) {
    if (item.code === 'lead' && (item.stageId === undefined || (byId.has(item.stageId) && !staleStage(item.stageId)))) {
      addLeftover(item.text, item.code, item.stageId)
    }
  }
  for (const raw of list(input.leftovers)) {
    const value = String(raw ?? '').trim()
    if (value !== '') addLeftover(value, 'lead')
  }
  for (const stage of selected) {
    const run = runs[stage.id]
    if (run === undefined) {
      if (statusOf(confirmed, runs, stage.id) === 'blocked') {
        addLeftover(`阶段 ${stage.id} 被依赖阻塞，未执行。`, 'blocked', stage.id)
      }
      continue
    }
    const reportCode = run.reportMissing === true ? 'report_missing' : 'stage_report'
    for (const item of run.leftovers ?? []) addLeftover(item, reportCode, stage.id)
    if (run.diagnostic !== undefined) addLeftover(`阶段 ${stage.id}：${run.diagnostic}`, 'stage_diagnostic', stage.id)
    if (run.status === 'blocked') addLeftover(`阶段 ${stage.id} 被依赖阻塞，未执行。`, 'blocked', stage.id)
  }
  const completedCount = selected.filter(stage => runs[stage.id]?.status === 'completed').length

  return summaryData({
    planId: plan.planId,
    callId,
    delivered,
    source,
    checks: { passed, total: items.length, items },
    extraChecks: { items: finalExtras },
    commentary: source === 'lead' ? String(input.commentary ?? '') : '',
    leftovers,
    leftoverReasons,
    resolvedNotes: priorNotes.resolvedNotes,
    stats: {
      delivered: delivered.filter(item => runs[item.stageId]?.status === 'completed' && item.status === undefined).length,
      completed: completedCount,
      totalStages: selected.length,
      leftovers: leftovers.length,
    },
  })
}
