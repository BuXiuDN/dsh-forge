import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { createHash } from 'node:crypto'

// Synthetic filesystem workload, including append writes and final flush.
// No DSH, model, network, business-project data or runtime credentials.
const snapshots = Number(process.argv[2] ?? 120)
const repeats = Number(process.argv[3] ?? 3)
const mode = process.argv[4] ?? 'sequential'
const variant = process.argv[5] ?? 'current'
if (!Number.isSafeInteger(snapshots) || snapshots < 1 || snapshots > 5000 || !Number.isSafeInteger(repeats) || repeats < 1 || repeats > 10 || !['sequential', 'burst'].includes(mode) || (variant !== 'current' && (variant !== 'baseline' || !process.argv[6]))) throw new Error('Usage: node test/bench-artifacts.mjs [events:1..5000] [repeats:1..10] [sequential|burst] [current|baseline <module.js>]')
const moduleUrl = variant === 'baseline' ? pathToFileURL(path.resolve(process.argv[6])) : new URL('../lib/artifacts.js', import.meta.url)
const { ForgeArtifactStore } = await import(moduleUrl)
const source = await fs.readFile(moduleUrl, 'utf8')
const state = {
  active: true,
  plan: { planId: 'benchmark-plan', goal: 'Local artifact throughput benchmark', acceptance: ['Keep history intact'], stages: Array.from({ length: 12 }, (_, i) => ({ id: `stage-${i}`, title: `Stage ${i}`, description: 'Deterministic output', acceptance: ['Passed'], dependencies: [] })) },
  runs: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`stage-${i}`, { stageId: `stage-${i}`, status: 'completed', attempt: 1, delivered: ['Report paragraph\n'.repeat(1000)], checks: [{ text: 'Passed', status: 'passed' }], leftovers: [] }])),
  summary: null,
}
const percentile = (values, fraction) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * fraction) - 1)]
const samples = []
for (let repeat = 0; repeat < repeats; repeat++) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'forge-artifact-bench-'))
  const originalWrite = fs.writeFile, originalAppend = fs.appendFile
  let replaceWrites = 0, appendWrites = 0, bytes = 0
  fs.writeFile = async function (file, data, ...args) {
    replaceWrites++; bytes += Buffer.byteLength(data)
    return originalWrite.call(this, file, data, ...args)
  }
  fs.appendFile = async function (file, data, ...args) {
    appendWrites++; bytes += Buffer.byteLength(data)
    return originalAppend.call(this, file, data, ...args)
  }
  const start = performance.now(), latencies = [], captures = []
  try {
    // Long debounce keeps machine speed from silently changing the benchmark's
    // batching policy. Explicit flush below includes all materialization cost.
    const store = new ForgeArtifactStore({ debounceMs: 60_000 })
    const input = seq => ({ workspace, sessionId: 'benchmark-session', state, event: { type: 'plugin:dsh-forge-mode/nudge-round', seq, time: seq, data: { planId: state.plan.planId, round: seq } } })
    const one = seq => {
      const begun = performance.now()
      const pending = store.writeSnapshot(input(seq))
      captures.push(performance.now() - begun)
      return pending.then(result => {
        latencies.push(performance.now() - begun)
        if (!result.ok) throw new Error(result.error)
      })
    }
    if (mode === 'burst') await Promise.all(Array.from({ length: snapshots }, (_, index) => one(index + 1)))
    else for (let seq = 1; seq <= snapshots; seq++) await one(seq)
    const flush = await store.flush()
    if (Array.isArray(flush) && flush.some(result => !result.ok)) throw new Error('Final materialization failed')
    const elapsedMs = performance.now() - start
    const target = path.join(workspace, 'docs/forge-runs/benchmark-plan')
    const events = JSON.parse(await fs.readFile(path.join(target, 'events.json'), 'utf8'))
    if (events.length !== snapshots || events.at(-1)?.seq !== snapshots) throw new Error('Event history incomplete')
    const stateBytes = (await fs.stat(path.join(target, 'state.json'))).size
    const reportBytes = (await fs.stat(path.join(target, 'stages/stage-0-attempt-1.md'))).size
    samples.push({ elapsedMs: Number(elapsedMs.toFixed(2)), writes: replaceWrites + appendWrites, replaceWrites, appendWrites, bytes,
      bytesPerEvent: Number((bytes / snapshots).toFixed(2)), stateBytes, stageReportBytes: reportBytes,
      eventAckP50Ms: Number(percentile(latencies, .50).toFixed(3)), eventAckP95Ms: Number(percentile(latencies, .95).toFixed(3)),
      syncCaptureP95Ms: Number(percentile(captures, .95).toFixed(3)) })
  } finally {
    fs.writeFile = originalWrite; fs.appendFile = originalAppend
    await fs.rm(workspace, { recursive: true, force: true })
  }
}
console.log(JSON.stringify({ snapshots, repeats, stages: 12, mode, variant, sourceSha256: createHash('sha256').update(source).digest('hex'),
  method: 'All fs.writeFile and fs.appendFile input bytes, including lock metadata and final flush. Current journal append includes fsync. Long benchmark-only debounce; burst ack includes queue wait. No model or end-to-end speed claim.',
  samples, medianMs: percentile(samples.map(sample => sample.elapsedMs), .50) }, null, 2))
