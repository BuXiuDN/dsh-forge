/** Reusable, run-independent subset of a Host plan-confirmed record. */
import {
  findCycle, ID_PATTERN, MAX_ACCEPTANCE, MAX_DESCRIPTION, MAX_ITEM, MAX_ROLE, MAX_SUMMARY, MAX_TITLE, MAX_WRITE_SCOPE,
} from './plan.js'
import { redactText } from './redaction.js'

export const MAX_TEMPLATE_NAME = 80
// Normal proposals cap at 12; a confirmed plan can gain manual retest stages.
export const MAX_TEMPLATE_STAGES = 32

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const sensitiveValues = sessionIds => [...new Set(sessionIds.filter(id => typeof id === 'string' && id !== ''))]
  .sort((a, b) => b.length - a.length)

function boundedText(value, max, field) {
  // Check before trimming and redacting to keep work on caller input bounded.
  if (typeof value !== 'string' || value.length > max || !value.trim()) {
    throw new Error(`Template ${field} must be non-empty text of at most ${max} characters`)
  }
  return value.trim()
}

function safeText(value, max, field, sessionIds, structural = false) {
  const text = boundedText(value, max, field)
  let clean = redactText(text)
  for (const id of sessionIds) clean = clean.replaceAll(id, '[REDACTED]')
  if (clean !== text && structural) throw new Error(`Template ${field} contains sensitive text`)
  // If a short secret's replacement expands a max-length field, refuse it
  // instead of silently truncating an acceptance criterion or the redaction.
  return boundedText(clean, max, field)
}

export function normalizeTemplateName(name, { sessionIds = [] } = {}) {
  const text = safeText(name, MAX_TEMPLATE_NAME, 'name', sensitiveValues(sessionIds), true).normalize('NFC')
  if (/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(text)) throw new Error('Template name must fit on one line without control characters')
  return safeText(text, MAX_TEMPLATE_NAME, 'name', sensitiveValues(sessionIds), true)
}

/**
 * Pass state.plan.confirmed, not the proposed plan, the projection envelope,
 * or client-supplied stage data. The caller separately authorizes the save from
 * an accepted summary and may supply known session IDs for prose redaction.
 */
export function templateFromConfirmedPlan(confirmed, { sessionIds = [] } = {}) {
  if (!isObject(confirmed) || !Array.isArray(confirmed.stages)) throw new Error('Template requires a confirmed plan')
  const { stages: source } = confirmed
  if (source.length < 2 || source.length > MAX_TEMPLATE_STAGES) {
    throw new Error(`Template requires between 2 and ${MAX_TEMPLATE_STAGES} stages`)
  }
  const idsToRedact = sensitiveValues(sessionIds)
  const prose = (value, max, field) => safeText(value, max, field, idsToRedact)
  const structure = (value, max, field) => safeText(value, max, field, idsToRedact, true)
  const checks = (items, field) => {
    if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ACCEPTANCE) {
      throw new Error(`Template ${field} requires between 1 and ${MAX_ACCEPTANCE} items`)
    }
    return Array.from(items, item => prose(item, MAX_ITEM, field))
  }
  const stageId = value => {
    if (typeof value !== 'string' || value.length > 32 || !ID_PATTERN.test(value)) throw new Error('Template stage id is invalid')
    return structure(value, 32, 'stage id')
  }

  const acceptance = checks(confirmed.acceptance, 'acceptance')
  const stages = Array.from(source, stage => {
    if (!isObject(stage) || typeof stage.selected !== 'boolean') throw new Error('Template requires confirmed stage selections')
    if (!Array.isArray(stage.dependencies) || stage.dependencies.length >= source.length) {
      throw new Error('Template stage dependencies are invalid')
    }
    if (stage.readOnly === true && stage.writeScope !== undefined) throw new Error('Template read-only stage has a write scope')
    return {
      id: stageId(stage.id),
      title: prose(stage.title, MAX_TITLE, 'stage title'),
      description: prose(stage.description, MAX_DESCRIPTION, 'stage description'),
      ...(stage.summary === undefined ? {} : { summary: prose(stage.summary, MAX_SUMMARY, 'stage summary') }),
      acceptance: checks(stage.acceptance, 'stage acceptance'),
      dependencies: Array.from(stage.dependencies, stageId),
      ...(stage.writeScope === undefined ? {} : { writeScope: structure(stage.writeScope, MAX_WRITE_SCOPE, 'stage write scope') }),
      ...(stage.readOnly === true ? { readOnly: true } : {}),
      ...(stage.role === undefined ? {} : { role: structure(stage.role, MAX_ROLE, 'stage role') }),
      selected: stage.selected,
    }
  })
  const byId = new Map(stages.map(stage => [stage.id, stage]))
  if (byId.size !== stages.length || !stages.some(stage => stage.selected)) {
    throw new Error('Template requires unique stage ids and at least one selected stage')
  }
  for (const stage of stages) {
    if (new Set(stage.dependencies).size !== stage.dependencies.length || stage.dependencies.some(id => {
      const dependency = byId.get(id)
      return !dependency || (stage.selected && !dependency.selected)
    })) throw new Error('Template stage dependencies are invalid')
  }
  if (findCycle(stages) !== undefined) throw new Error('Template stage dependencies contain a cycle')
  return { acceptance, stages }
}
