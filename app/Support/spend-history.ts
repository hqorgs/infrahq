import { getOverrideMap, setOverride } from './state-store'

export interface DailySpendPoint { label: string, aws: number, gcp: number, hetzner: number }

type MonthToDate = Record<'aws' | 'gcp' | 'hetzner', number>

const NAMESPACE = 'spend_daily'
const DAY_MS = 86_400_000

/** Keeps the day's latest month-to-date bill, in cents. Called on every poll. */
export function recordDailySpend(teamId: string, monthToDateCents: MonthToDate, now: number = Date.now()): void {
  setOverride(NAMESPACE, new Date(now).toISOString().slice(0, 10), JSON.stringify(monthToDateCents), teamId)
}

/**
 * Daily spend in dollars, from the difference between two days' month-to-date
 * bills. A day without a reading the day before is left out: there is nothing
 * to compare it with, and a guess would look like a measurement.
 */
export function listDailySpend(teamId: string, days = 10, now: number = Date.now()): DailySpendPoint[] {
  const readings = getOverrideMap(NAMESPACE, teamId)
  const read = (date: string): MonthToDate | null => {
    try {
      return JSON.parse(readings.get(date) ?? 'null') as MonthToDate | null
    }
    catch {
      return null
    }
  }
  const points: DailySpendPoint[] = []
  for (let age = days - 1; age >= 0; age--) {
    const day = new Date(now - age * DAY_MS)
    const date = day.toISOString().slice(0, 10)
    const today = read(date)
    // The bill starts again on the first, so that day needs no reading before it.
    const before = date.endsWith('-01') ? { aws: 0, gcp: 0, hetzner: 0 } : read(new Date(day.getTime() - DAY_MS).toISOString().slice(0, 10))
    if (!today || !before)
      continue
    const dollars = (provider: keyof MonthToDate) => Number((Math.max(0, today[provider] - before[provider]) / 100).toFixed(2))
    points.push({
      label: day.toLocaleDateString('en-US', { month: 'short', day: '2-digit', timeZone: 'UTC' }),
      aws: dollars('aws'),
      gcp: dollars('gcp'),
      hetzner: dollars('hetzner'),
    })
  }
  return points
}
