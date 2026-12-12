/** Small helpers shared by the ForgeModeService host modules. */

export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const errorText = error => (error instanceof Error ? error.message : String(error ?? 'unknown error'))

/**
 * Copy the methods of each host module class onto `target.prototype`. The
 * descriptors are kept as written (non-enumerable, like class methods), so the
 * composed service behaves as if every method were declared in one class. A
 * name defined twice is a wiring error, not an override.
 */
export function installMethods(target, ...sources) {
  for (const source of sources) {
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(source.prototype))) {
      if (name === 'constructor') continue
      if (Object.hasOwn(target.prototype, name)) throw new Error(`forge-mode: duplicate host method ${name}`)
      Object.defineProperty(target.prototype, name, descriptor)
    }
  }
  return target
}
