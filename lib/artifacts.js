/** Human-readable, redacted Forge records; journal is durable before views. */
import fs from 'node:fs/promises'
import path from 'node:path'
import { atomic, directory, readJSON, acquireLock, safeFile } from './artifact-files.js'
import { appendEvent, loadJournal, eventKey, invalidateJournal } from './artifact-journal.js'
import { redactText, redactValue } from './redaction.js'

const queues = new Map()
let submission = 0
const list = value => Array.isArray(value) ? value : []
const text = value => redactText(String(value ?? ''))
const bullets = values => list(values).map(value => `- ${text(value)}`).join('\n') || '- 无'
const routeText = route => route ? [route.provider, route.model, route.reasoningEffort].filter(Boolean).map(text).join(' / ') : '继承当前模型'
const stamp = value => Number.isFinite(value) && value > 0 ? new Date(value).toISOString() : '未记录'
function stagesOf(state) { return state.plan?.confirmed?.stages ?? state.plan?.stages ?? [] }

export function buildPlanMarkdown(state, meta = {}) {
  const plan = state.plan ?? {}
  const sections = [`# Forge 阶段计划\n\n${text(plan.goal)}`, `计划：${text(plan.planId)}\n\n会话：${text(meta.sessionId)}\n\n提出时间：${stamp(plan.proposedAt)}`, `## 全局验收\n\n${bullets(plan.confirmed?.acceptance ?? plan.acceptance)}`]
  for (const stage of stagesOf(state)) sections.push(`## ${text(stage.id)} · ${text(stage.title)}\n\n${text(stage.description)}\n\n选择：${stage.selected === false ? '未选择' : stage.selected === true ? '已选择' : '待确认'}\n\n模型：${routeText(stage.route)}\n\n依赖：${list(stage.dependencies).map(text).join(', ') || '无'}\n\n写入范围：${text(stage.writeScope) || '未指定'}\n\n### 验收标准\n\n${bullets(stage.acceptance)}`)
  sections.push('> 本目录是脱敏后的任务导出视图；建议将 docs/forge-runs/ 加入项目 .gitignore。完整事件见 events.ndjson，兼容 JSON 在快照刷新后更新。')
  return `${sections.join('\n\n')}\n`
}
export function buildSummaryMarkdown(state, meta = {}) {
  const summary = state.summary
  if (!summary) return `# Forge 任务小结\n\n计划：${text(state.plan?.planId)}\n\n尚未生成最终小结。\n`
  const sections = [`# Forge 任务小结\n\n${text(state.plan?.goal)}`, `计划：${text(summary.planId)}\n\n会话：${text(meta.sessionId)}\n\n生成时间：${stamp(summary.at)}\n\n检查：${summary.checks?.passed ?? 0}/${summary.checks?.total ?? 0} 通过\n\n决策：${text(state.decided?.decision) || '待处理'}${state.decided?.note ? `\n\n决策说明：${text(state.decided.note)}` : ''}`]
  for (const delivery of list(summary.delivered)) sections.push(`## ${text(delivery.stageId)} · ${text(delivery.title)}\n\n${text(delivery.summary)}`)
  sections.push(`## 检查结果\n\n${bullets(list(summary.checks?.items).map(check => `[${check.status === 'passed' ? 'x' : ' '}] ${text(check.stageId)} · ${text(check.text)}（${text(check.status)} / ${text(check.source)}）`))}`)
  sections.push(`## 遗留问题\n\n${bullets(summary.leftovers)}`)
  if (list(summary.resolvedNotes).length > 0) sections.push(`## 已恢复说明\n\n${bullets(summary.resolvedNotes)}`)
  return `${sections.join('\n\n')}\n`
}
export function buildStageMarkdown(stage, run) {
  const reason = run.reasonCode ? `原因码：${text(run.reasonCode)}\n\n` : ''
  const failure = run.failureCode ? `失败分类：${text(run.failureCode)}\n\n` : ''
  const timing = Number.isSafeInteger(run.durationMs) ? `耗时：${run.durationMs} ms\n\n` : ''
  return `# ${text(stage?.id ?? run.stageId)} · ${text(stage?.title)}\n\n状态：${text(run.status)}\n\n${reason}${failure}${timing}尝试：${run.attempt ?? 0}\n\n期望模型：${routeText(run.expectedRoute ?? run.route ?? stage?.route)}\n\n实际模型：${run.actualRoute ? routeText(run.actualRoute) : '尚未核验'}\n\n子会话：${text(run.childSessionId) || '无'}\n\n更新时间：${stamp(run.at ?? run.startedAt)}\n\n## 阶段说明\n\n${text(stage?.description)}\n\n## 交付报告\n\n${list(run.delivered).map(text).join('\n\n') || '暂无交付'}\n\n## 检查结果\n\n${bullets(list(run.checks).map(check => `[${check.status === 'passed' ? 'x' : ' '}] ${text(check.text)}（${text(check.status)}）`))}\n\n## 遗留问题\n\n${bullets(run.leftovers)}\n\n## 诊断\n\n${text(run.stopReason)}\n\n${text(run.diagnostic) || '无'}\n\n完整结构数据见 ../state.json 与 ../events.ndjson。\n`
}
function component(value, name) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/.test(value) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(value)) throw new Error(`Invalid ${name}`)
  return value
}
const processHeader = state => `# Forge 执行过程\n\n计划：${text(state.plan?.planId)}\n\n按事件顺序追加；最新状态见 state.json，完整脱敏事件见 events.ndjson。\n`
function processEntry(event) {
  const data = event.data ?? {}
  return `\n## ${text(event.seq ?? '')} · ${text(event.type)}\n\n时间：${stamp(event.time ?? data.at ?? data.proposedAt)}\n\n${data.stageId ? `阶段：${text(data.stageId)}\n\n` : ''}${data.status ? `状态：${text(data.status)}\n\n` : ''}${data.reasonCode ? `原因码：${text(data.reasonCode)}\n\n` : ''}${text(data.feedback ?? data.note ?? data.diagnostic ?? '')}\n`
}
function exportState(state) {
  // Transcript archives and Host scheduling maps duplicate history; the source
  // session remains authoritative. Never clone or mutate that large history.
  return redactValue(Object.fromEntries(['active', 'entered', 'plan', 'runs', 'summary', 'decided', 'failure', 'artifacts'].filter(key => key in state).map(key => [key, state[key]])))
}
function artifactParts(config = {}) {
  const value = config.dir ?? 'docs/forge-runs'
  if (typeof value !== 'string' || value.length > 500 || !value || path.isAbsolute(value) || path.win32.isAbsolute(value)) throw new Error('Artifact directory must be relative to the workspace')
  const parts = value.replace(/\\/g, '/').split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || /[<>:"|?*\x00-\x1f]/u.test(part) || /[. ]$/u.test(part) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) throw new Error('Invalid artifact directory component')
  return parts
}
const forceEvent = event => !event || /\/(?:stage-settled|stage-model-check|stage-retry-scheduled|summary|summary-decision|plan-decision)$/.test(event.type ?? '') || event.type?.endsWith('/mode') && event.data?.active === false

export class ForgeArtifactStore {
  constructor({ debounceMs = 500, onDeferredResult = null } = {}) { this.pending = new Set(); this.entries = new Map(); this.debounceMs = debounceMs; this.onDeferredResult = onDeferredResult }

  writeSnapshot(input) {
    try {
      if (!input || typeof input !== 'object' || !input.state) throw new Error('Missing artifact snapshot')
      if (input.artifacts?.enabled === false) return Promise.resolve({ ok: true, disabled: true })
      const parts = artifactParts(input.artifacts)
      const planId = component(input.state.plan?.planId, 'planId')
      if (typeof input.workspace !== 'string' || !path.isAbsolute(input.workspace)) throw new Error('Missing absolute session workspace')
      if (typeof input.sessionId !== 'string' || !input.sessionId) throw new Error('Missing session owner')
      if (input.event?.data?.planId && input.event.data.planId !== planId) throw new Error('Event does not belong to this plan')
      const key = `${path.resolve(input.workspace).toLowerCase()}\0${parts.join('/')}\0${planId}`
      let entry = this.entries.get(key)
      if (!entry) { entry = { key, records: new Map(), latest: null, dirty: true, materialized: false, timer: null }; this.entries.set(key, entry) }
      if (entry.latest && entry.latest.sessionId !== input.sessionId) throw new Error('Plan directory belongs to a different session')
      // Projection states are immutable. Capture the precise reference now;
      // only the small event is cloned/redacted on the synchronous hot path.
      const event = input.event ? redactValue(structuredClone(input.event)) : undefined
      const snapshot = { workspace: input.workspace, sessionId: input.sessionId, state: input.state, event, parts, ordinal: ++submission }
      entry.latest = snapshot
      entry.dirty = true
      if (event) entry.records.set(eventKey(event), snapshot)
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
      const forced = forceEvent(event)
      return this.enqueue(entry, forced).then(result => {
        if (result.ok && entry.dirty) {
          if (entry.timer) clearTimeout(entry.timer)
          entry.timer = setTimeout(() => {
            entry.timer = null
            void this.enqueue(entry, true).then(result => {
              const latest = entry.latest
              return this.onDeferredResult?.(result, { sessionId: latest.sessionId, planId: latest.state.plan.planId, workspace: latest.workspace })
            }).catch(() => { /* Consumer callback cannot break the export queue. */ })
          }, this.debounceMs)
          entry.timer.unref?.()
        }
        return result
      })
    } catch (error) { return Promise.resolve({ ok: false, error: text(error.message) }) }
  }

  enqueue(entry, force) {
    const snapshot = entry.latest
    const previous = queues.get(entry.key) ?? Promise.resolve()
    const task = previous.catch(() => {}).then(() => this.write(entry, force, snapshot)).catch(error => ({ ok: false, error: `Forge 文档写入失败：${text(error.message)}` }))
    queues.set(entry.key, task)
    this.pending.add(task)
    const cleanup = () => { this.pending.delete(task); if (queues.get(entry.key) === task) queues.delete(entry.key) }
    task.then(cleanup, cleanup)
    return task
  }

  async flush() {
    for (const entry of this.entries.values()) if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
    await Promise.all([...this.pending])
    return Promise.all([...this.entries.values()].filter(entry => entry.dirty || entry.records.size).map(entry => this.enqueue(entry, true)))
  }

  async write(entry, forced, snapshot) {
    const { workspace, sessionId, state } = snapshot
    const planId = component(state.plan.planId, 'planId')
    const root = await fs.realpath(workspace)
    if (!(await fs.stat(root)).isDirectory()) throw new Error('Workspace is not a directory')
    let parent = root
    for (const part of snapshot.parts) parent = await directory(parent, part)
    const target = await directory(parent, planId)
    const release = await acquireLock(target)
    let originalError
    try {
      const ownerFile = path.join(target, 'owner.json')
      const owner = await readJSON(ownerFile, null)
      if (owner && owner.sessionId !== sessionId) throw new Error('Plan directory belongs to a different session')
      if (!owner) await atomic(ownerFile, `${JSON.stringify({ sessionId, planId, workspace: root }, null, 2)}\n`)
      const journal = await loadJournal(target)
      const processFile = path.join(target, 'process.md')
      const processExists = await safeFile(processFile)
      if (journal.processDirty || !processExists) {
        await atomic(processFile, processHeader(state) + journal.events.map(processEntry).join(''))
        journal.processDirty = false
      }
      const records = [...entry.records.values()].filter(record => record.ordinal <= snapshot.ordinal)
      for (const record of records) {
        const appended = await appendEvent(target, journal, record.event)
        if (appended) {
          try { await fs.appendFile(processFile, processEntry(record.event), 'utf8') } catch (error) { journal.processDirty = true; throw error }
        }
        // Per-attempt reports are durable before the scheduler can overwrite
        // that attempt. They do not require rewriting unrelated stage reports.
        if (record.event.type?.endsWith('/stage-settled') && record.event.data) {
          const projected = record.state.runs?.[record.event.data.stageId]
          const run = projected?.attempt === record.event.data.attempt ? { ...projected, ...record.event.data } : record.event.data
          await this.stageReport(target, record.state, run)
        }
        if (record.event.type?.endsWith('/summary') && record.state.summary) {
          const summaries = await directory(target, 'summaries')
          const sequence = Number.isSafeInteger(record.event.seq) && record.event.seq >= 0 ? record.event.seq : record.state.summary.at
          component(String(sequence), 'summary sequence')
          await atomic(path.join(summaries, `${sequence}.md`), buildSummaryMarkdown(record.state, { sessionId }), true)
        }
        entry.records.delete(eventKey(record.event))
      }
      if (forced || !entry.materialized) {
        const current = exportState(state)
        await atomic(path.join(target, 'events.json'), `${JSON.stringify(journal.events, null, 2)}\n`, true)
        await atomic(path.join(target, 'plan.md'), buildPlanMarkdown(current, { sessionId }), true)
        await atomic(path.join(target, 'state.json'), `${JSON.stringify({ sessionId, state: current }, null, 2)}\n`, true)
        if (current.summary) await atomic(path.join(target, 'summary.md'), buildSummaryMarkdown(current, { sessionId }), true)
        for (const [stageId, run] of Object.entries(current.runs ?? {})) await this.stageReport(target, current, { ...run, stageId })
        entry.materialized = true
        // A later queued input can arrive during awaits. Never clear its dirty flag.
        entry.dirty = entry.latest !== snapshot
      }
      return { ok: true, directory: target, deferred: entry.dirty }
    } catch (error) { originalError = error; invalidateJournal(target); throw error }
    finally {
      try { await release() } catch (error) {
        if (!originalError) throw new Error(`Artifact lock release failed: ${error.message}`)
        // Preserve the original failure instead of masking its useful cause.
      }
    }
  }

  async stageReport(target, state, run) {
    component(run.stageId, 'stageId')
    const attempt = Number.isSafeInteger(run.attempt) && run.attempt >= 0 ? run.attempt : 0
    const stages = await directory(target, 'stages')
    await atomic(path.join(stages, `${run.stageId}-attempt-${attempt}.md`), buildStageMarkdown(stagesOf(state).find(item => item.id === run.stageId), run), true)
  }
}
