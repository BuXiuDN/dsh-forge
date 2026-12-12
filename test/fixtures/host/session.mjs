// Minimal append contract double. Real persistence/publication needs DSH tests.
export class Session {
  static create(id) { return { id, header: { id, origin: 'root' }, seq: 0, log: [] } }
}
export function appendPluginRecord(session, type, data) {
  const seq = session.seq++
  const event = { type, data, seq, time: Date.now(), ignorable: true }
  session.log.push(event)
  // Test hosts may observe publication (the DSH `session/event` signal).
  session.publish?.(event)
  return seq
}
