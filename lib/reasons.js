/**
 * Structured reason codes for stage outcomes (W4-C).
 *
 * The Host keeps writing the human-readable `diagnostic` text as a fallback for
 * older Clients; new Clients localize from these codes instead. `failureCode`
 * classifies a failed attempt into the UX-4.1 buckets so the card can show a
 * plain-language explanation and a next step without parsing English/Chinese
 * error text.
 */

/** UX-4.1 failure buckets, most specific first. */
export const FAILURE_CODES = Object.freeze([
  'sandbox_readonly',
  'permission',
  'network',
  'model',
  'timeout',
  'unknown',
])

/**
 * Why an attempt ended, independent of locale. `user_stopped` covers both the
 * stop button and a disposed session; `lease_released` is a user-confirmed
 * force release; `restarted*` comes from restart reconciliation.
 */
export const REASON_CODES = Object.freeze([
  'user_stopped',
  'restarted',
  'restarted_stopped',
  'lease_released',
  'report_missing',
  'model_mismatch',
  'route_unavailable',
  'error',
  'interrupted',
  'result_unknown',
  'report_received_after_error',
  'child_error_without_report',
])

const text = value => (typeof value === 'string' ? value : '')

/**
 * Classify a failed/interrupted attempt. Order matters: a read-only sandbox
 * error often also reads as "permission denied", and a model mismatch can
 * mention a timeout, so the specific buckets win. A user stop is not a failure.
 */
export function classifyFailure(run) {
  const status = text(run?.status)
  const stopReason = text(run?.stopReason)
  if (status !== 'failed' && status !== 'interrupted') return null
  if (status === 'interrupted' && (stopReason === 'aborted' || stopReason === 'interrupted')) return null
  const haystack = `${stopReason}\n${text(run?.diagnostic)}`
  if (/MODEL_MISMATCH|model.{0,20}(?:mismatch|not found|unavailable)|NO_ADAPTER|UNSUPPORTED_(?:PROVIDER|CAPABILITY|REASONING)|UNKNOWN_MODEL/i.test(haystack)) return 'model'
  if (/timeout|timed out|ETIMEDOUT|TimeoutError|AbortError|deadline exceeded/i.test(haystack)) return 'timeout'
  if (/read.?only|readonly|EROFS|sandbox|SetNamedSecurityInfo|only.?read|read-only file system/i.test(haystack)) return 'sandbox_readonly'
  if (/EACCES|EPERM|permission denied|access denied|not permitted|unauthori[sz]ed|forbidden/i.test(haystack)) return 'permission'
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|network|fetch failed|socket hang up|connection (?:refused|reset|closed)/i.test(haystack)) return 'network'
  return 'unknown'
}

/** The explicit code stored on the record, or one derived from the old fields. */
export function reasonCodeOf(run) {
  const explicit = text(run?.reasonCode)
  if (explicit !== '') return explicit
  const status = text(run?.status)
  if (status === 'completed') return run?.reportMissing === true ? 'report_missing' : null
  if (status === 'failed') return 'error'
  if (status === 'interrupted') return text(run?.stopReason) === 'aborted' ? 'user_stopped' : 'interrupted'
  return null
}
