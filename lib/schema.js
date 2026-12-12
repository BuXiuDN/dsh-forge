/**
 * Minimal structural validators used by the Session projection and by the
 * hand-written typert codecs. DSH only calls `parse`/`safeParse` on these
 * objects, so a tiny dependency-free implementation is enough and keeps the
 * package importable from a plain `node --test` process.
 */

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string'

/** Wrap a `{ok, value|error}` function as a parse/safeParse schema. */
export function schema(validate) {
  const parse = value => {
    const result = validate(value)
    if (result.ok !== true) throw new TypeError(result.error ?? 'invalid value')
    return result.value
  }
  return {
    parse,
    safeParse(value) {
      const result = validate(value)
      return result.ok === true
        ? { success: true, data: result.value }
        : { success: false, error: new TypeError(result.error ?? 'invalid value') }
    },
  }
}

export function text(value, fallback = '') {
  return isText(value) ? value : fallback
}

export function object(value) {
  return isObject(value) ? value : {}
}

export function array(value) {
  return Array.isArray(value) ? value : []
}

export function bool(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback
}

export function int(value, fallback = 0) {
  return Number.isSafeInteger(value) ? value : fallback
}

export function number(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** Parse a route-like value: `null`/absent means inherit. */
export function route(value) {
  if (value === null || value === undefined) return null
  if (!isObject(value)) return null
  const provider = text(value.provider)
  const model = text(value.model)
  if (provider === '' || model === '') return null
  const reasoningEffort = text(value.reasoningEffort)
  return { provider, model, ...(reasoningEffort === '' ? {} : { reasoningEffort }) }
}

/** Build a schema that accepts an object and normalizes it with `normalize`. */
export function record(normalize) {
  return schema(value => {
    if (!isObject(value)) return { ok: false, error: 'record must be an object' }
    try {
      return { ok: true, value: normalize(value) }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }
  })
}
