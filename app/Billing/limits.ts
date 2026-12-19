/**
 * Single source of truth for InfraHQ plans, multi-currency formatting, and enforced quotas.
 * Imported by pricing views, competitor calculators, upgrade prompts, and API enforcement.
 * Amounts are integer USD cents.
 */

export type InfraPlanSlug = 'self-host' | 'starter' | 'team' | 'scale'
export type SupportedCurrency = 'USD' | 'EUR' | 'GBP'

export const CURRENCY_RATES_FROM_USD: Record<SupportedCurrency, number> = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
}

export const CURRENCY_SYMBOLS: Record<SupportedCurrency, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
}

export interface InfraPlanSpec {
  slug: InfraPlanSlug
  name: string
  tagline: string
  monthlyCents: number
  annualMonthlyCents: number
  maxCloudAccounts: number
  maxResources: number
  maxProjects: number
  maxServers: number
  maxPreviewEnvironments: number
  maxBuildMinutesPerMonth: number
  maxTeamMembers: number
  metricRetentionDays: number
  pollingIntervalSec: number
  postureChecks: boolean
  spendAnomalyAlerts: boolean
  optInWriteActions: boolean
  deployFreezes: boolean
  complianceExports: boolean
  managedHibernation: boolean
  mcpServer: boolean
  sso: boolean
  highlighted?: boolean
}

export const INFRA_PLANS: Record<InfraPlanSlug, InfraPlanSpec> = {
  'self-host': {
    slug: 'self-host',
    name: 'Open Source',
    tagline: 'MIT licensed. Self-host on your own server with zero seat tax.',
    monthlyCents: 0,
    annualMonthlyCents: 0,
    maxCloudAccounts: 999,
    maxResources: 100_000,
    maxProjects: 999,
    maxServers: 999,
    maxPreviewEnvironments: 999,
    maxBuildMinutesPerMonth: 999_999,
    maxTeamMembers: 999,
    metricRetentionDays: 365,
    pollingIntervalSec: 60,
    postureChecks: true,
    spendAnomalyAlerts: true,
    optInWriteActions: true,
    deployFreezes: true,
    complianceExports: true,
    managedHibernation: true,
    mcpServer: true,
    sso: false,
  },
  starter: {
    slug: 'starter',
    name: 'Pro',
    tagline: 'Hosted BYOC + serverless control plane for founders and lean teams.',
    monthlyCents: 2900,
    annualMonthlyCents: 2400,
    maxCloudAccounts: 6,
    maxResources: 250,
    maxProjects: 25,
    maxServers: 15,
    maxPreviewEnvironments: 50,
    maxBuildMinutesPerMonth: 2500,
    maxTeamMembers: 5,
    metricRetentionDays: 30,
    pollingIntervalSec: 60,
    postureChecks: true,
    spendAnomalyAlerts: true,
    optInWriteActions: true,
    deployFreezes: false,
    complianceExports: false,
    managedHibernation: true,
    mcpServer: true,
    sso: false,
  },
  team: {
    slug: 'team',
    name: 'Team',
    tagline: 'Flat-rate multi-cloud deploys, PR previews, FinOps, and posture for teams.',
    monthlyCents: 7900,
    annualMonthlyCents: 6500,
    maxCloudAccounts: 25,
    maxResources: 2500,
    maxProjects: 150,
    maxServers: 100,
    maxPreviewEnvironments: 300,
    maxBuildMinutesPerMonth: 10_000,
    maxTeamMembers: 25,
    metricRetentionDays: 90,
    pollingIntervalSec: 30,
    postureChecks: true,
    spendAnomalyAlerts: true,
    optInWriteActions: true,
    deployFreezes: true,
    complianceExports: true,
    managedHibernation: true,
    mcpServer: true,
    sso: true,
    highlighted: true,
  },
  scale: {
    slug: 'scale',
    name: 'Scale',
    tagline: 'High-volume fleets, SOC 2 bundles, dedicated runners, and priority support.',
    monthlyCents: 24900,
    annualMonthlyCents: 19900,
    maxCloudAccounts: 250,
    maxResources: 25_000,
    maxProjects: 1000,
    maxServers: 1000,
    maxPreviewEnvironments: 2500,
    maxBuildMinutesPerMonth: 50_000,
    maxTeamMembers: 250,
    metricRetentionDays: 365,
    pollingIntervalSec: 15,
    postureChecks: true,
    spendAnomalyAlerts: true,
    optInWriteActions: true,
    deployFreezes: true,
    complianceExports: true,
    managedHibernation: true,
    mcpServer: true,
    sso: true,
  },
}

export const INFRA_PLAN_LIST: InfraPlanSpec[] = [
  INFRA_PLANS['self-host'],
  INFRA_PLANS.starter,
  INFRA_PLANS.team,
  INFRA_PLANS.scale,
]

export function formatUsdCents(cents: number): string {
  return formatCurrencyCents(cents, 'USD')
}

export function formatCurrencyCents(usdCents: number, currency: SupportedCurrency = 'USD'): string {
  const rate = CURRENCY_RATES_FROM_USD[currency] ?? 1
  const symbol = CURRENCY_SYMBOLS[currency] ?? '$'
  const convertedCents = Math.round(usdCents * rate)
  if (convertedCents === 0)
    return `${symbol}0`
  const hasCents = convertedCents % 100 !== 0
  return `${symbol}${(convertedCents / 100).toLocaleString('en-US', {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  })}`
}

export type QuotaMetric = 'cloudAccounts' | 'projects' | 'servers' | 'previewEnvironments' | 'teamMembers'

export function checkPlanQuota(
  planSlug: InfraPlanSlug,
  metric: QuotaMetric,
  currentCount: number,
): { allowed: true, limit: number, remaining: number } | { allowed: false, limit: number, remaining: 0, error: string } {
  const plan = INFRA_PLANS[planSlug] ?? INFRA_PLANS.team
  const limitMap: Record<QuotaMetric, number> = {
    cloudAccounts: plan.maxCloudAccounts,
    projects: plan.maxProjects,
    servers: plan.maxServers,
    previewEnvironments: plan.maxPreviewEnvironments,
    teamMembers: plan.maxTeamMembers,
  }
  const limit = limitMap[metric]
  if (currentCount >= limit) {
    return {
      allowed: false,
      limit,
      remaining: 0,
      error: `Plan limit reached: ${plan.name} allows up to ${limit} ${metric}. Upgrade your plan or self-host under MIT.`,
    }
  }
  return { allowed: true, limit, remaining: limit - currentCount }
}
