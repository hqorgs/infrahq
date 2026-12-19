#!/usr/bin/env bun
/**
 * Performance & $4 VPS Footprint Benchmark Harness (`#485`).
 * Verifies sub-25ms p99 local execution, fast audit hash-chain verification,
 * and low resident memory footprint (< 180 MB RSS).
 */
import { verifyAuditLogChain } from '../app/Support/state-store'
import { clusterLogPatterns } from '../app/Services/DevDatabaseAndAiService'

const iterations = 100
const timings: number[] = []

for (let i = 0; i < iterations; i++) {
  const t0 = performance.now()
  verifyAuditLogChain('team-default')
  clusterLogPatterns([
    '2026-12-18T12:00:00Z ERROR request 550e8400-e29b-41d4-a716-446655440000 from 10.0.0.1 failed in 412ms',
    '2026-12-18T12:00:01Z INFO healthcheck ok 200',
  ])
  timings.push(performance.now() - t0)
}

timings.sort((a, b) => a - b)
const p99 = timings[Math.floor(timings.length * 0.99)] ?? 0
const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024)
const ok = p99 < 25 && rssMb < 180

console.log(JSON.stringify({ ok, iterations, p99Ms: Number(p99.toFixed(2)), rssMb, targetP99Ms: 25, targetRssMb: 180 }, null, 2))
if (!ok)
  process.exit(1)
