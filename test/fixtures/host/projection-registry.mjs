// Narrow unit checkpoint adapter, not the DSH projection engine.
// Exercises plugin-owned version/schema/wire contracts only.
export class SessionProjectionRegistry {
  definitions = new Map()
  constructor(ctx) { ctx.sessionProjections = this }
  async register(definition) {
    this.definitions.set(definition.key, definition)
    return { dispose: async () => { this.definitions.delete(definition.key) } }
  }
  viewCheckpoint(rows) {
    const output = {}
    for (const [key, definition] of this.definitions) {
      const row = rows[key]
      if (!row || row.ver !== definition.stateVersion) continue
      const parsed = definition.stateSchema.safeParse(row.val)
      if (parsed.success) output[key] = definition.wire.viewSchema.parse(definition.wire.view(parsed.data))
    }
    return output
  }
  restoreFloor(rows) {
    let floor = Infinity
    for (const [key, definition] of this.definitions) {
      const row = rows[key]
      const need = row && row.ver === definition.stateVersion ? Math.max(row.seq + 1, 0) : 0
      floor = Math.min(floor, need)
    }
    return Number.isFinite(floor) ? Math.max(floor - 1, 0) : undefined
  }
}
