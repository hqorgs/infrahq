import { describe, expect, it } from 'bun:test'
import { computeDoraMetrics, doraRecords } from '../app/Services/ReliabilityFinOpsMoatService'

const deployment = (id: string, status: string, hour: number, extra: Record<string, string> = {}) =>
  ({ id, projectId: 'p1', environmentId: 'production', status, createdAt: new Date(Date.UTC(2026, 0, 1, hour)).toISOString(), durationMs: 60_000, ...extra })

describe('delivery measures from our own deployments', () => {
  it('counts a failure as recovered by the next live deployment of the same environment', () => {
    // Newest first, the way deployments are listed.
    const records = doraRecords([
      deployment('d5', 'live', 9),
      deployment('d4', 'live', 5),
      deployment('d3', 'live', 4, { projectId: 'p2' }),
      deployment('d2', 'failed', 3),
      deployment('d1', 'live', 1),
    ])
    expect(records.find(r => r.id === 'd2')).toMatchObject({ failed: true, recoveredTimestampIso: '2026-01-01T05:01:00.000Z' })

    const measures = computeDoraMetrics(records, 5)
    expect(measures.changeFailureRatePercent).toBe(20)
    expect(measures.mttrMinutesMedian).toBe(120)
    expect(measures.deploymentFrequencyPerDay).toBe(1)
  })

  it('leaves a failure open while nothing has gone live after it', () => {
    expect(doraRecords([deployment('d2', 'failed', 3), deployment('d1', 'live', 1)])[0]).toMatchObject({ failed: true, recoveredTimestampIso: undefined })
  })
})
