import { afterEach, describe, expect, it } from 'bun:test'
import { computeCreditCoverage } from '../../app/Support/cloud-credits'
import { getCloudCredits, saveCloudCredits } from '../../app/Support/state-store'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const pool = (balanceUsd: number, asOfDate?: string) => ({ mode: 'pool' as const, balanceUsd, monthlyAllowanceUsd: 0, asOfDate })

describe('credit coverage', () => {
  it('charges spend since the balance was read once, not twice', () => {
    // $300 on 3 December and $238 spent since the 1st: the pool covers all of it.
    const c = computeCreditCoverage(pool(300, '2026-12-03'), 23_800, 39_200, NOW)
    expect(c.appliedMtdCents).toBe(23_800)
    expect(c.estimatedRemainingCents).toBeGreaterThan(0)
    expect(c.estimatedRemainingCents).toBeLessThan(30_000)
    // What is left covers part of the rest of the month, and never more than that.
    expect(c.appliedProjectedCents).toBe(23_800 + c.estimatedRemainingCents)
    expect(c.remainingAfterMonthCents).toBe(0)
  })

  it('never applies more than the bill or more than the balance', () => {
    for (const balance of [0, 1, 50, 238, 1000, 5000]) {
      for (const asOf of [undefined, '2026-09-01', '2026-12-01', '2026-12-10', '2026-12-23', '2027-03-01']) {
        const c = computeCreditCoverage(pool(balance, asOf), 23_800, 39_200, NOW)
        expect(c.appliedMtdCents).toBeLessThanOrEqual(23_800)
        expect(c.appliedProjectedCents).toBeLessThanOrEqual(39_200)
        expect(c.appliedMtdCents).toBeLessThanOrEqual(c.appliedProjectedCents)
        expect(c.remainingAfterMonthCents).toBeGreaterThanOrEqual(0)
        if (balance === 0)
          expect(c.appliedProjectedCents).toBe(0)
      }
    }
  })

  it('takes the months since an old reading out of the pool', () => {
    const c = computeCreditCoverage(pool(1000, '2026-11-01'), 23_800, 39_200, NOW)
    expect(c.estimatedRemainingCents).toBe(100_000 - 39_200 - 23_800)
    expect(computeCreditCoverage(pool(300, '2026-01-01'), 23_800, 39_200, NOW).appliedMtdCents).toBe(0)
  })

  it('treats an undated or future balance as the balance today', () => {
    const undated = computeCreditCoverage(pool(1000), 23_800, 39_200, NOW)
    expect(undated.estimatedRemainingCents).toBe(100_000)
    expect(undated.appliedProjectedCents).toBe(39_200)
    expect(undated.runwayMonths).toBe(2.6)
    expect(computeCreditCoverage(pool(1000, '2027-05-01'), 23_800, 39_200, NOW)).toEqual(undated)
  })

  it('caps a monthly allowance and reports what goes unused', () => {
    const monthly = (usd: number) => computeCreditCoverage({ mode: 'monthly', balanceUsd: 0, monthlyAllowanceUsd: usd }, 17_750, 29_600, NOW)
    expect(monthly(100)).toMatchObject({ appliedMtdCents: 10_000, appliedProjectedCents: 10_000, unusedMonthlyCents: 0 })
    expect(monthly(400)).toMatchObject({ appliedMtdCents: 17_750, appliedProjectedCents: 29_600, unusedMonthlyCents: 10_400 })
  })
})

describe('credit settings', () => {
  const NAMES = ['APP_ENV', 'NODE_ENV', 'CI', 'INFRAHQ_AWS_CREDITS_USD', 'INFRAHQ_GCP_MONTHLY_CREDITS_USD', 'INFRAHQ_HETZNER_CREDITS_USD']
  const saved = NAMES.map(name => [name, process.env[name]] as const)
  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined)
        delete process.env[name]
      else
        process.env[name] = value
    }
  })

  it('gives a new team no credits, in production too', () => {
    for (const name of NAMES)
      delete process.env[name]
    process.env.APP_ENV = 'production'
    process.env.NODE_ENV = 'production'
    const credits = getCloudCredits('team-without-credits')
    expect([credits.aws, credits.gcp, credits.hetzner].map(c => c.balanceUsd + c.monthlyAllowanceUsd)).toEqual([0, 0, 0])
  })

  it('reads the install default from the environment and lets a team override it', () => {
    process.env.INFRAHQ_AWS_CREDITS_USD = '250'
    expect(getCloudCredits('team-credit-env').aws.balanceUsd).toBe(250)
    saveCloudCredits({ aws: { balanceUsd: 40 } }, 'team-credit-env')
    expect(getCloudCredits('team-credit-env').aws.balanceUsd).toBe(40)
  })
})
