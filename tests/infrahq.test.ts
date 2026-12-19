import { describe, expect, it } from 'bun:test'
import { formatUsdCents, INFRA_PLAN_LIST } from '../app/Billing/limits'
import { renderDailySpendChart, renderFleetSparkline, renderFleetTelemetryChart, renderFleetWorldMap, renderSpendSankey } from '../app/Services/ChartsAndMapsService'
import { discoverLocalCloudProfiles } from '../app/Desktop/local-discovery'
import { compareDatadogMonthlyBill, compareMultiCloudCost, exportSpendCsv, getFleetSnapshot } from '../app/Services/InfraInventoryService'
import { decryptSecretJson, encryptSecretJson } from '../app/Support/crypto'
import { getBudgetSettings, listStoredAccounts, saveBudgetSettings } from '../app/Support/state-store'
import { roleCan, teamCan } from '../app/Support/team-permissions'

describe('InfraHQ core services, RBAC, crypto, charts, and maps', () => {
  it('enforces Stacks native RBAC permission matrix', () => {
    expect(roleCan('viewer', 'inventory.view')).toBe(true)
    expect(roleCan('viewer', 'resources.operate')).toBe(false)
    expect(roleCan('operator', 'resources.operate')).toBe(true)
    expect(roleCan('operator', 'accounts.manage')).toBe(false)
    expect(roleCan('admin', 'accounts.manage')).toBe(true)
    expect(roleCan('owner', 'billing.manage')).toBe(true)
    expect(teamCan('resources.operate')).toBe('team:owner,admin,operator')
  })

  it('encrypts and decrypts cloud credentials with AES-256-GCM envelope', () => {
    const secret = 'base64:test-app-key-for-infrahq'
    const enc = encryptSecretJson({ provider: 'hetzner', token: 'hc_secret_123' }, secret)
    expect(enc.startsWith('v2.')).toBe(true)
    expect(enc).not.toContain('hc_secret_123')
    const dec = decryptSecretJson<{ provider: string, token: string }>(enc, secret)
    expect(dec.token).toBe('hc_secret_123')
  })

  it('aggregates unified AWS, GCP, and Hetzner fleet, spend, posture, and SVG visualizations', async () => {
    const snap = await getFleetSnapshot()
    expect(snap.byProvider.aws.resources).toBeGreaterThan(0)
    expect(snap.byProvider.gcp.resources).toBeGreaterThan(0)
    expect(snap.byProvider.hetzner.resources).toBeGreaterThan(0)
    expect(snap.totals.potentialSavingsCents).toBeGreaterThan(0)

    const mapSvg = renderFleetWorldMap(snap)
    expect(mapSvg).toContain('<svg')
    expect(mapSvg).toContain('AWS us-east-1')

    const spendSvg = renderDailySpendChart(snap)
    expect(spendSvg).toContain('<svg')
    expect(spendSvg).toContain('<rect')

    const sankeySvg = renderSpendSankey(snap)
    expect(sankeySvg).toContain('<svg')

    const sparkSvg = renderFleetSparkline([10, 40, 25, 80], '#f59e0b')
    expect(sparkSvg).toContain('<svg')

    const telemetrySvg = renderFleetTelemetryChart(snap)
    expect(telemetrySvg).toContain('<svg')
    expect(telemetrySvg).toContain('80%')

    const localCreds = discoverLocalCloudProfiles()
    expect(Array.isArray(localCreds)).toBe(true)

    const csv = exportSpendCsv(snap)
    expect(csv).toContain('provider,service,mtd_usd,projected_usd')
    expect(csv).toContain('TOTAL,All Providers')

    const dd = compareDatadogMonthlyBill({ hosts: 20, containers: 120, logGb: 150 })
    expect(dd.datadogMonthlyUsd).toBeGreaterThan(dd.infrahqMonthlyUsd)
    expect(dd.annualSavingsUsd).toBeGreaterThan(0)

    process.env.INFRAHQ_STATE_DB = ':memory:'
    expect(listStoredAccounts().length).toBeGreaterThanOrEqual(3)
    saveBudgetSettings({ monthlyBudgetUsd: 1250, budgetAlertPct: 85 })
    expect(getBudgetSettings()).toMatchObject({ monthlyBudgetUsd: 1250, budgetAlertPct: 85 })
  })

  it('calculates multi-cloud cost estimates accurately for AWS, GCP, and Hetzner', () => {
    const res = compareMultiCloudCost({ vcpus: 8, memoryGb: 32, diskGb: 250, egressTb: 10 })
    const hetzner = res.find(r => r.provider === 'hetzner')!
    const aws = res.find(r => r.provider === 'aws')!
    expect(hetzner.egressMonthlyCents).toBe(0) // 20 TB included
    expect(aws.egressMonthlyCents).toBeGreaterThan(0)
    expect(hetzner.totalMonthlyCents).toBeLessThan(aws.totalMonthlyCents)
    expect(INFRA_PLAN_LIST.length).toBe(4)
    expect(formatUsdCents(7900)).toBe('$79')
  })
})
