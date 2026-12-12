/** Best-effort export redaction; never modifies authoritative session data. */
const MARK = '[REDACTED]'
// Normalized key names (lowercase alphanumerics only) that describe counts or config, not credentials.
const notSecretKey = /tokens$|tokens(?:count|limit|budget|usage|used|remaining|total)|tokencount|tokenlimit|tokenbudget|tokenusage|tokenizer|tokentype|tokenexpir|tokenurl|tokenuri|tokenendpoint|tokenlength|tokenestimate|(?:max|min|num|total|prompt|completion|input|output|context)token|secretar|cookieconsent|cookiepolicy|cookiebanner/
// Fragments that never describe a count; checked before notSecretKey so oauth_token_secret and refresh_tokens stay credentials.
const hardKey = /pass(?:word|wd|phrase)|secret(?!ar)|apikey|accesskey|privatekey|signingkey|encryptionkey|credential|cookie(?!consent|policy|banner)|jwt|dshauth|authkey|(?:access|refresh|oauth|bearer|csrf|xsrf)tokens?$/
// Containment: any key holding one of these fragments is a credential (db_password, AWS_SECRET_ACCESS_KEY, x-api-key).
// sessionid stays exact so internal childSessionId/parentSessionId links survive in exported records.
const strongKey = /token|session(?:key|cookie|token|secret)|^sessionid$|^(?:x|proxy)?bearer$/
// Generic names: redacted only when the value itself looks like a secret.
const weakKey = /^(?:x|proxy)?(?:auth(?:entication|orization)?|session)$/
/** Classify a key name as 'strong', 'weak' or null (not sensitive). */
function keyKind(key) {
  const k = String(key).replace(/[^a-z0-9]/gi, '').toLowerCase()
  if (!k) return null
  if (hardKey.test(k)) return 'strong'
  if (notSecretKey.test(k)) return null
  if (k === 'token') return 'weak'
  if (strongKey.test(k)) return 'strong'
  return weakKey.test(k) ? 'weak' : null
}
const placeholder = /^(?:|none|null|nil|undefined|true|false|required|optional|empty|n\/a|\*+|x{3,}|<[^>]*>|\$\{[^}]*\}|\$[A-Z_][A-Z0-9_]*|\{\{[^}]*\}\}|\[REDACTED[^\]]*\])$/i
const authScheme = /^(?:bearer|basic|digest|token|negotiate|ntlm|aws4-hmac-sha256|hmac)\s+\S/i
const classes = token => [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(pattern => pattern.test(token)).length
function entropy(token) {
  const counts = new Map()
  for (const char of token) counts.set(char, (counts.get(char) ?? 0) + 1)
  let bits = 0
  for (const count of counts.values()) bits -= (count / token.length) * Math.log2(count / token.length)
  return bits
}
// One segment of a hyphenated word, domain, path or model name: "main", "README", "Example", "v2", "4o", "2024".
const wordSegment = /^(?:[a-z]+|[A-Z][a-z]+|[A-Z]+|\d+|v\d+|\d+[a-z])$/
/** Ordinary words joined by separators (main-branch, example.com, docs/auth.md, gpt-4o-mini) are prose, not secrets. */
const wordy = token => token.split(/[-./_:@~+\\]+/).filter(Boolean).every(segment => wordSegment.test(segment))
/** A single whitespace-free token that is long enough and mixed or random enough to be a credential. */
function tokenLooksSecret(token) {
  const t = token.replace(/^["'`(<[]+|["'`)>\],.;:!?]+$/g, '')
  if (t.length < 8 || placeholder.test(t) || /^\d+$/.test(t) || wordy(t)) return false
  if (t.length >= 20 && classes(t) >= 2) return true
  if (t.length >= 12 && entropy(t) >= 3.5 && classes(t) >= 2) return true
  return classes(t) >= 3
}
/** Whether a free-form value looks like a secret (charset/length/entropy), e.g. not "done by middleware". */
function looksSecret(value) {
  const s = String(value ?? '').trim()
  if (!s) return false
  if (authScheme.test(s)) return true
  return s.split(/\s+/).some(tokenLooksSecret)
}
const headerValueLooksSecret = value => /[=;]/.test(value) || looksSecret(value)
const strip = value => value.replace(/^["']|["']$/g, '')
const keepValue = (kind, value) => {
  const raw = strip(value)
  if (placeholder.test(raw.replace(/[.,!?]+$/, ''))) return true
  return kind === 'weak' && !looksSecret(raw)
}
const quoteValue = value => /^["']/.test(value) ? value[0] + MARK + value[0] : MARK
// key [:=] value; key may be quoted (JSON) and must not follow a token-count qualifier ("max token: 4096").
const keyValue = /(?<![\w.-])(?<!\b(?:max|min|num|total|prompt|completion|input|output|context)[ \t_-]{1,8})(["']?)([\w.-]{0,64}?(?:pass(?:word|wd|phrase)|secret|api[_.-]?key|access[_.-]?key|private[_.-]?key|signing[_.-]?key|encryption[_.-]?key|credentials?|cookies?|session|jwt|bearer|dsh-auth|auth|token)[\w.-]{0,64})\1([ \t]*[:=][ \t]*)("(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|\$\{[^}\s]*\}|[^\s,;#&"'<>(){}[\]]+)/gi
// Line-anchored "Password: correct horse battery staple": an unquoted multi-word value under a password/secret key.
const strongLine = /^([ \t]*([\w.-]{0,64}?(?:pass(?:word|wd|phrase)|secret)[\w.-]{0,64})[ \t]*:[ \t]+)([^\s"'{[][^\r\n]*)/gim
function redactStrongLine(match, head, key, rest) {
  const value = rest.trimEnd()
  if (keyKind(key) !== 'strong' || !/\s/.test(value) || /[:=,;]/.test(value)) return match
  if (placeholder.test(value.split(/\s+/)[0].replace(/[.,!?]+$/, ''))) return match
  return head + MARK + rest.slice(value.length)
}
const vendorTokens = [
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{12,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bglpat-[0-9A-Za-z_-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bgh[pousr]_[A-Za-z0-9_]{12,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{12,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
]
export function redactText(value) {
  let text = String(value ?? '')
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----(?:[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----|[\s\S]*$)/g, '[REDACTED PRIVATE KEY]')
    .replace(/^([ \t]*(?:cookie|set[_-]?cookie|credentials?)[ \t]*:[ \t]*)[^\r\n]*/gim, (match, head) => head + MARK)
    .replace(/^([ \t]*(?:proxy-)?(?:auth(?:entication|orization)?|x-auth[\w-]*)[ \t]*:[ \t]*)([^\r\n]*)/gim, (match, head, rest) => headerValueLooksSecret(rest) ? head + MARK : match)
    .replace(strongLine, redactStrongLine)
    .replace(/\b([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s\/@:?#]*):([^\s\/?#]+)@/gi, (match, scheme, user, pass) => pass.startsWith('[REDACTED') ? match : `${scheme}${user}:${MARK}@`)
    .replace(/([?&](?:token|access_token|refresh_token|id_token|api_key|apikey|key|auth|authorization|password|passwd|secret|client_secret|session|sessionid|sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token)=)([^&#\s]+)/gi, (match, head, item) => item.startsWith('[REDACTED') ? match : head + MARK)
  for (const pattern of vendorTokens) text = text.replace(pattern, MARK)
  return text
    .replace(/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED JWT]')
    .replace(/\bv[12]\.(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED DSH COOKIE]')
    .replace(/\bBearer\s+([A-Za-z0-9._~+\/-]+=*)/gi, (match, item) => tokenLooksSecret(item) ? 'Bearer ' + MARK : match)
    .replace(keyValue, (match, quote, key, separator, item) => {
      const kind = keyKind(key)
      if (!kind || keepValue(kind, item)) return match
      return `${quote}${key}${quote}${separator}${quoteValue(item)}`
    })
}
function redactEntry(key, item, seen) {
  const kind = keyKind(key)
  if (kind === 'strong') return MARK
  if (kind === 'weak') {
    if (typeof item === 'string') return looksSecret(item) ? MARK : redactText(item)
    if (item !== null && typeof item === 'object') return MARK
    return item
  }
  return redactValue(item, seen)
}
export function redactValue(value, seen = new WeakSet()) {
  if (typeof value === 'string') return redactText(value)
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) throw new Error('Artifact data must not contain cycles')
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map(item => redactValue(item, seen))
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactEntry(key, item, seen)]))
  } finally { seen.delete(value) }
}
/** Export structured data without letting embedded backticks close the fence. */
export function fencedJSON(value) {
  const body = JSON.stringify(redactValue(value), null, 2)
  const width = Math.max(3, ...[...body.matchAll(/`+/g)].map(match => match[0].length + 1))
  const fence = '`'.repeat(width)
  return `${fence}json\n${body}\n${fence}`
}
