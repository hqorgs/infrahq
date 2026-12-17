/**
 * Single source of truth for InfraHQ plans and enforced quotas.
 * Imported by pricing views, upgrade prompts, and API enforcement.
 * Amounts are integer USD cents.
 */

export type InfraPlanSlug = 'self-host' | 'starter' | 'team' | 'scale'

export interface InfraPlanSpec {
  slug: InfraPlanSlug
  name: string
  tagline: string
  monthlyCents: number
  annualMonthlyCents: number
  maxCloudAccounts: number
  maxResources: number
  maxTeamMembers: number
  metricRetentionDays: number
  pollingIntervalSec: number
  postureChecks: boolean
  spendAnomalyAlerts: boolean
  optInWriteActions: boolean
  mcpServer: boolean
  sso: boolean
  highlighted?: boolean
}

export const INFRA_PLANS: Record<InfraPlanSlug, InfraPlanSpec> = {
  'self-host': {
    slug: 'self-host',
    name: 'Open Source',
    tagline: 'MIT licensed. Run on your own server with no seat tax.',
    monthlyCents: 0,
    annualMonthlyCents: 0,
    maxCloudAccounts: 999,
    maxResources: 100_000,
    maxTeamMembers: 999,
    metricRetentionDays: 365,
    pollingIntervalSec: 60,
    postureChecks: true,
    spendAnomalyAlerts: true,
    optInWriteActions: true,
    mcpServer: true,
    sso: false,
  },
  starter: {
    slug: 'starter',
    name: 'Pro',
    tagline: 'Hosted cockpit for solo founders and small infra teams.',
    monthlyCents: 2900,
    annualMonthlyCents: 2400,
    maxCloudAccounts: 6,
    maxResources: 250,
    maxTeamMembers: 5,
    metricRetentionDays: 30,
    pollingIntervalSec: 60,
    postureChecks: true,
    spendAnomalyAlerts: true,
    optInWriteActions: true,
    mcpServer: true,
    sso: false,
  },
  team: {
    slug: 'team',
    name: 'Team',
    tagline: 'Full multi-cloud fleet monitoring across AWS, GCP, and Hetzner.',
    monthlyCents: 7900,
    annualMonthlyCents: 6500,
    maxCloudAccounts: 25,
    maxResources: 2500,
    maxTeamMembers: 25,
    metricRetentionDays: 90,
    pollingIntervalSec: 30,
    postureChecks: true,
    spendAnomalyAlerts: true,
    optInWriteActions: true,
    mcpServer: true,
    sso: true,
    highlighted: true,
  },
  scale: {
    slug: 'scale',
    name: 'Scale',
    tagline: 'High-volume fleets with custom retention and priority support.',
    monthlyCents: 24900,
    annualMonthlyCents: 19900,
    maxCloudAccounts: 250,
    maxResources: 25_000,
    maxTeamMembers: 250,
    metricRetentionDays: 365,
    pollingIntervalSec: 15,
    postureChecks: true,
    spendAnomalyAlerts: true,
    optInWriteActions: true,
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
  if (cents === 0) return '$0'
  return `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: cents % 100 === 0 ? 0 : 2 })}`
}
