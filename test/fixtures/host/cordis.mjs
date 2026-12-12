// Minimal unit double; does not emulate Cordis lifecycle or injection.
export const symbols = { original: Symbol('original'), check: Symbol('check') }
export class Context {}
export class Service {
  static init = Symbol('init')
  constructor(ctx, key) { this.ctx = ctx; ctx[key] = this }
}
