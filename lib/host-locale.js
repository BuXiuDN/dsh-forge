/** Host copy uses explicit session/client preferences; no model-content inference. */
import { readFileSync } from 'node:fs'
export const hostDictionaries = Object.freeze({
  zh: JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8')).host,
  en: JSON.parse(readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8')).host,
})
export function hostText(language, key, values = {}) {
  const dictionary = hostDictionaries[/^en(?:-|$)/i.test(String(language ?? '')) ? 'en' : 'zh']
  return String(dictionary[key] ?? hostDictionaries.zh[key] ?? key)
    .replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(values, name) ? String(values[name] ?? '') : match)
}
