/** Session state reads, record appends, localized Host text and Forge notices. */

import { hostText } from '../host-locale.js'
import * as sessionApi from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { jsonSafe } from '../events.js'
import { historyEntryOf } from '../projection.js'
import { errorText } from './shared.js'

// DSH 0.3 split persistence out of dsh-session. Resolve the host writer once,
// before service registration, so append remains synchronous on both versions.
const { appendPluginRecord } = typeof sessionApi.appendPluginRecord === 'function'
  ? sessionApi
  : await import('@deepseek-ai/dsh-session-store')
if (typeof appendPluginRecord !== 'function') throw new Error('[forge-mode] DSH session store lacks appendPluginRecord')

export class StateHost {
  /* --------------------------------------------------------------- state */

  state(session) {
    if (this.projection === undefined) throw new Error('forge mode is not ready')
    return this.projection.stateOf(session)
  }

  hostText(agent, key, values) {
    const locale = agent?.options?.locale ?? agent?.session?.header?.locale ?? this.clientLocale ?? this.rawConfig?.locale ?? 'zh'
    return hostText(locale, key, values)
  }

  safeState(session) {
    try { return this.state(session) } catch (error) {
      this.ctx.logger.debug?.('forge-mode: state unavailable for %s: %s', session?.id, errorText(error))
      return null
    }
  }

  /**
   * Full archived card for the on-demand history RPC. The wire view keeps only
   * a compact copy; this reads the projection state (full text) for the card
   * the user opened.
   */
  historyEntry(agent, planId, callId) {
    const state = this.safeState(agent?.session)
    return { entry: state === null ? null : historyEntryOf(state, planId, callId) }
  }

  loggedActive(session) {
    return this.state(session).active
  }

  active(session) {
    const pending = this.pending.get(session)
    return pending?.active ?? this.loggedActive(session)
  }

  isRoot(agent) {
    return agent.session.header.origin !== 'subagent'
  }

  isLive(agent) {
    return this.ctx.agents.get(agent.id) === agent && this.isRoot(agent)
  }

  append(session, type, data) {
    const safe = jsonSafe(data)
    if (safe === null) throw new Error(this.hostText(null, 'invalidRecord', { type }))
    return appendPluginRecord(session, type, safe)
  }

  /**
   * Transcript summary of a Forge notice: one line, capped so a long stage
   * report does not turn the context row into a wall of text.
   */
  noticeSummary(text) {
    const line = String(text ?? '').replace(/\s+/g, ' ').trim()
    // Same bound as @deepseek-ai/dsh-llm boundContextSummary: 120 chars total.
    return line.length <= 120 ? line : `${line.slice(0, 119)}…`
  }

  /**
   * Steer a Forge status/result notice into the agent. The source is the
   * Forge notice (never 'user'): the Chat renders it on the context side and
   * the next model request still sees the user-role message. `summary` is the
   * collapsed one-line note the Chat shows without expanding the row.
   * @returns whether the message was accepted (an idle driver starts a turn,
   * a running one consumes it at its next step). A non-live agent or a throw
   * is a failed delivery, not a silent success.
   */
  steer(agent, text, summary) {
    if (!this.isLive(agent)) return false
    try {
      agent.steer(createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'forge-mode', form: 'notice', summary: this.noticeSummary(summary ?? text) },
      }))
      return true
    } catch (error) {
      this.ctx.logger.warn('forge-mode: steer failed %o', error)
      return false
    }
  }

  /**
   * Optional session-title service (dsh-session-title). Feature-detected: a
   * deployment without it keeps the Chat's own fallback title.
   */
  sessionTitles() {
    try {
      const titles = this.ctx.get?.('sessionTitle')
      return typeof titles?.get === 'function' && typeof titles.rename === 'function' ? titles : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Repair a title that came from a Forge notice ("[Forge] …") with the first
   * real requirement. Only an automatic (non-user) Forge-marked title is
   * replaced; a title the user pinned and a missing title are left to DSH.
   * @returns whether a rename was accepted.
   */
  repairSessionTitle(session, requirement) {
    try {
      if (session?.header?.origin === 'subagent') return false
      const titles = this.sessionTitles()
      if (titles === undefined) return false
      const current = titles.get(session)
      if (current === undefined || current.source?.kind === 'user' || !/^\s*\[Forge\]/i.test(String(current.title ?? ''))) return false
      const title = String(requirement ?? '').split(/\r?\n/).map(line => line.trim()).find(line => line !== '')
      if (title === undefined) return false
      titles.rename(session, title.slice(0, 60))
      return true
    } catch (error) {
      this.ctx.logger.warn('forge-mode: session title repair failed %o', error)
      return false
    }
  }

  /**
   * A real user message (source.kind 'user') is the first requirement the
   * session title may safely use. Repair a legacy Forge-marked title here so a
   * session created before the notice-source fix stops being called "[Forge] …".
   */
  observeUserMessageForTitle(session, event) {
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') return
    const text = (Array.isArray(event.data.content) ? event.data.content : [])
      .filter(block => block?.type === 'text')
      .map(block => block.text)
      .join('\n')
    this.repairSessionTitle(session, text)
  }
}
