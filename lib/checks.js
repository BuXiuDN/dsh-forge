/**
 * Acceptance-point numbering and stage-check matching, shared by the stage
 * prompt, the all-settled notice and the Host summary.
 *
 * Every selected stage owns numbered acceptance points A1, A2… (a stage
 * without acceptance owns one point: its title). A stage report check names
 * its point by `index` (1-based, the number after "A"); a check without a
 * usable index falls back to an exact (whitespace/case-insensitive) text
 * match. A point no check claims stays unmatched and the summary judges it
 * `failed` on the Host's behalf; a check that claims no point is kept as an
 * extra check and never enters the stage pass rate.
 */

const POINT_PREFIX = /^\s*\[?A(\d{1,3})\]?\s*(?:[.:：)、\]-]\s*|\s+)/

/** Acceptance texts of one stage, in order (A1 = element 0). */
export function acceptancePoints(stage) {
  const acceptance = Array.isArray(stage?.acceptance) ? stage.acceptance.filter(item => String(item ?? '').trim() !== '') : []
  return acceptance.length > 0 ? acceptance : [String(stage?.title ?? '')]
}

/** Label of one acceptance point: `A<index>` with a 1-based index. */
export const pointLabel = index => `A${index}`

/**
 * Parse an acceptance index: 2, "2" or "A2" → 2; anything else → null.
 * The text may also start with the label ("A2: …") when no index is given.
 */
export function checkIndex(value, textValue = '') {
  if (Number.isSafeInteger(value) && value >= 1) return value
  if (typeof value === 'string') {
    const match = /^\s*A?(\d{1,3})\s*$/i.exec(value)
    if (match !== null && Number(match[1]) >= 1) return Number(match[1])
  }
  const prefix = POINT_PREFIX.exec(String(textValue ?? ''))
  return prefix !== null && Number(prefix[1]) >= 1 ? Number(prefix[1]) : null
}

/** Comparable form of a check or acceptance text (label prefix dropped). */
export function checkKey(value) {
  return String(value ?? '').replace(POINT_PREFIX, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * Match checks to the acceptance points of one stage.
 * @param points - acceptance texts (A1 = points[0]).
 * @param checks - entries with `text` and optional `index`.
 * @returns `matched[i]` is the check for point i+1 or null; `unmatched` keeps
 *   the remaining checks in their original order.
 */
export function matchChecks(points, checks) {
  const matched = points.map(() => null)
  const used = new Set()
  const list = Array.isArray(checks) ? checks : []
  list.forEach((check, position) => {
    const index = checkIndex(check?.index, check?.text)
    if (index === null || index > points.length || matched[index - 1] !== null) return
    matched[index - 1] = check
    used.add(position)
  })
  const keys = points.map(checkKey)
  list.forEach((check, position) => {
    if (used.has(position)) return
    const key = checkKey(check?.text)
    if (key === '') return
    const slot = keys.findIndex((candidate, index) => matched[index] === null && candidate === key)
    if (slot < 0) return
    matched[slot] = check
    used.add(position)
  })
  return { matched, unmatched: list.filter((_check, position) => !used.has(position)) }
}

/**
 * Acceptance points of one stage that its report did not pass, judged the way
 * the Host summary judges them: a missing check counts as failed (skipped
 * when the stage itself was skipped).
 */
export function unpassedPoints(stage, run, judgements = []) {
  const points = acceptancePoints(stage)
  const { matched } = matchChecks(points, run?.checks)
  const missing = run?.status === 'skipped' ? 'skipped' : 'failed'
  const result = []
  points.forEach((textValue, index) => {
    const check = judgements[index] ?? matched[index]
    const status = check?.status ?? missing
    if (status === 'passed') return
    result.push({
      point: pointLabel(index + 1),
      text: textValue,
      status,
      ...(check === null || check.source === 'host' ? { reported: false } : {}),
      ...(typeof check?.evidence === 'string' && check.evidence !== '' ? { evidence: check.evidence } : {}),
      ...(typeof check?.reason === 'string' && check.reason !== '' ? { reason: check.reason } : {}),
    })
  })
  return result
}
