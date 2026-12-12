/** Shared empty-report rules for new summaries and historical log recovery. */
// Explicit empty-report placeholders only; never remove text merely because
// it starts with "无" or contains an otherwise valid issue description.
const EMPTY_LEFTOVERS = new Set([
  '无', '无遗留', '无遗留问题', '无遗留事项', '无遗留项',
  '没有遗留', '没有遗留问题', '没有遗留事项', '没有遗留项',
  '无待办', '无待办事项', '无待处理事项', '无未完成项',
  'none', 'no leftovers', 'no outstanding issues', 'n/a',
])
// Older summaries inserted this advisory for every multi-stage task, even
// serial read-only work. Do not carry that synthetic issue into a retest.
const LEGACY_PARALLEL_ADVISORY = '多个阶段共享同一工作目录并行修改，请审查最终 diff'


export function isEmptyLeftover(value) {
  const placeholder = String(value ?? "").trim().replace(/[。.!！]+$/u, "").trim().toLowerCase()
  return placeholder === "" || EMPTY_LEFTOVERS.has(placeholder) || placeholder === LEGACY_PARALLEL_ADVISORY
}

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const quoteTitle = title => (/[㐀-鿿豈-﫿]/u.test(title) ? `「${title}」` : `"${title}"`)

/**
 * Replace internal stage ids with stage titles in user-facing leftovers and
 * diagnostics (UX-4.3). Only unambiguous mentions are replaced:
 * - after a stage word: `阶段 impl-cart`, `stage "impl-cart"`;
 * - wrapped in double quotes, backticks or 「」: `"impl-cart"`, `` `test` ``;
 * - a bare id that has both a '-' segment and a digit (`api-v2`) and is not
 *   part of a path, file name or label (`src/api-v2.js` and `forge:api-v2`
 *   stay as they are). Common technical words (`e2e`, `i18n`, `follow-up`,
 *   `read-only`) are left alone even when they are stage ids.
 * A plain-word id such as `test` is left alone unless the context names it.
 *
 * Every replacement is computed in one pass over the original text, so a
 * title that itself contains another stage id is never rewritten again.
 */
export function titleStageIds(value, stages) {
  const input = String(value ?? '')
  const known = (Array.isArray(stages) ? stages : [])
    .filter(stage => typeof stage?.id === 'string' && stage.id !== ''
      && typeof stage?.title === 'string' && stage.title.trim() !== '' && stage.title.trim() !== stage.id)
    .sort((a, b) => b.id.length - a.id.length)
  if (known.length === 0) return input
  const titleById = new Map(known.map(stage => [stage.id, quoteTitle(stage.title.trim())]))
  const all = known.map(stage => escapeRegExp(stage.id)).join('|')
  const bare = known
    .filter(stage => stage.id.includes('-') && /\d/.test(stage.id))
    .map(stage => escapeRegExp(stage.id))
  const tail = '(?![\\w-]|\\.\\w)'
  const parts = [
    `(阶段|[Ss]tage)\\s*[\`"「“]?(${all})[\`"」”]?${tail}( ?)`,
    `[\`"「“](${all})[\`"」”]`,
  ]
  if (bare.length > 0) parts.push(`(?<![\\w./\\\\:@#-])(${bare.join('|')})${tail}(?![/\\\\])`)
  return input.replace(new RegExp(parts.join('|'), 'gu'), (match, word, stageId, space, quotedId, bareId) => {
    const id = word !== undefined ? stageId : quotedId !== undefined ? quotedId : bareId
    const title = titleById.get(id)
    if (title === undefined) return match
    if (word === undefined) return title
    return word === '阶段' ? `${word}${title}` : `${word} ${title}${space ?? ''}`
  })
}
