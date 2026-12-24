import type { ProviderCreditConfig } from './state-store'

const DAY_MS = 86_400_000
/** The projected month is spread over a 30 day month everywhere spend is shown. */
const PROJECTED_MONTH_DAYS = 30

export interface CreditCoverage {
  balanceCents: number
  monthlyAllowanceCents: number
  /** What is left in the pool now, after the spend since the balance was read. */
  estimatedRemainingCents: number
  appliedMtdCents: number
  appliedProjectedCents: number
  remainingAfterMonthCents: number
  unusedMonthlyCents: number
  runwayMonths: number | null
  lowRunway: boolean
}

/**
 * Works out how much of this month's bill cloud credits cover.
 *
 * A monthly allowance covers spend up to its size. A pool is a balance read on
 * a given day (`asOfDate`), so the spend up to that day is already out of it
 * and only what came later may be taken from it. Counting the later spend both
 * against the balance and against the bill would charge it twice.
 */
export function computeCreditCoverage(
  config: Pick<ProviderCreditConfig, 'mode' | 'balanceUsd' | 'monthlyAllowanceUsd' | 'asOfDate'>,
  grossMtdCents: number,
  grossProjectedCents: number,
  now: number = Date.now(),
): CreditCoverage {
  const grossMtd = Math.max(0, grossMtdCents)
  const grossProjected = Math.max(grossMtd, grossProjectedCents)
  const balanceCents = Math.round(Math.max(0, config.balanceUsd || 0) * 100)
  const monthlyAllowanceCents = Math.round(Math.max(0, config.monthlyAllowanceUsd || 0) * 100)

  if (config.mode === 'monthly') {
    const appliedProjectedCents = Math.min(grossProjected, monthlyAllowanceCents)
    return {
      balanceCents,
      monthlyAllowanceCents,
      estimatedRemainingCents: 0,
      appliedMtdCents: Math.min(grossMtd, monthlyAllowanceCents),
      appliedProjectedCents,
      remainingAfterMonthCents: 0,
      unusedMonthlyCents: monthlyAllowanceCents - appliedProjectedCents,
      runwayMonths: null,
      lowRunway: false,
    }
  }

  const today = new Date(now)
  const monthStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)
  const parsed = config.asOfDate ? Date.parse(config.asOfDate) : Number.NaN
  // No date, or one that has not come yet, means the balance is today's.
  const asOf = Number.isFinite(parsed) ? Math.min(parsed, now) : now

  // Months before this one have no billed total here, so they are estimated
  // from the projected month.
  const daysBeforeMonth = Math.max(0, (monthStart - asOf) / DAY_MS)
  const burnedBeforeMonth = Math.round((grossProjected / PROJECTED_MONTH_DAYS) * daysBeforeMonth)
  const openingCents = Math.max(0, balanceCents - burnedBeforeMonth)

  // This month's bill is known. Its part after the reading comes out of the
  // balance; its part before the reading was covered before the reading.
  const elapsedMs = Math.max(1, now - monthStart)
  const shareAfterReading = Math.min(1, Math.max(0, now - Math.max(asOf, monthStart)) / elapsedMs)
  const mtdAfterReading = Math.round(grossMtd * shareAfterReading)
  const mtdBeforeReading = grossMtd - mtdAfterReading

  const coveredAfterReading = Math.min(mtdAfterReading, openingCents)
  const estimatedRemainingCents = openingCents - coveredAfterReading
  const appliedMtdCents = Math.min(mtdBeforeReading, balanceCents) + coveredAfterReading
  const stillToComeCents = grossProjected - grossMtd
  const appliedLaterCents = Math.min(stillToComeCents, estimatedRemainingCents)

  const runwayMonths = estimatedRemainingCents > 0 && grossProjected > 0
    ? Number((estimatedRemainingCents / grossProjected).toFixed(1))
    : null

  return {
    balanceCents,
    monthlyAllowanceCents,
    estimatedRemainingCents,
    appliedMtdCents,
    appliedProjectedCents: appliedMtdCents + appliedLaterCents,
    remainingAfterMonthCents: estimatedRemainingCents - appliedLaterCents,
    unusedMonthlyCents: 0,
    runwayMonths,
    lowRunway: runwayMonths !== null && runwayMonths < 2,
  }
}
