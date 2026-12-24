/** Settings kept as key and value, budgets and cloud credits. */
import { getStateDb } from './connection'

export interface BudgetSettings {
  monthlyBudgetUsd: number
  budgetAlertPct: number
  hardCapEnabled: boolean
  autoHibernateOnCap: boolean
  currency: 'USD' | 'EUR' | 'GBP'
}

export interface ProviderCreditConfig {
  mode: 'pool' | 'monthly'
  balanceUsd: number
  monthlyAllowanceUsd: number
  label: string
  asOfDate?: string
}

export interface CloudCreditSettings {
  aws: ProviderCreditConfig
  gcp: ProviderCreditConfig
  hetzner: ProviderCreditConfig
}

export function getOverrideMap(namespace: string, teamId = 'team-default'): Map<string, string> {
  const rows = getStateDb().query('SELECT item_key, value FROM kv_overrides WHERE team_id = ? AND namespace = ?').all(teamId, namespace) as Array<{ item_key: string, value: string }>
  return new Map(rows.map(r => [r.item_key, r.value]))
}

export function setOverride(namespace: string, key: string, value: string, teamId = 'team-default'): void {
  getStateDb().prepare(`
    INSERT INTO kv_overrides (team_id, namespace, item_key, value, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(team_id, namespace, item_key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(teamId, namespace, key, value, new Date().toISOString())
}

export function getOverrideValue(namespace: string, key: string, teamId = 'team-default'): string | null {
  const row = getStateDb().query('SELECT value FROM kv_overrides WHERE team_id = ? AND namespace = ? AND item_key = ?').get(teamId, namespace, key) as { value: string } | null
  return row ? row.value : null
}

export function deleteOverride(namespace: string, key: string, teamId = 'team-default'): boolean {
  const res = getStateDb().prepare('DELETE FROM kv_overrides WHERE team_id = ? AND namespace = ? AND item_key = ?').run(teamId, namespace, key)
  return res.changes > 0
}

export function getBudgetSettings(teamId = 'team-default'): BudgetSettings {
  const map = getOverrideMap('budget', teamId)
  const currencyRaw = map.get('currency') || 'USD'
  const currency: BudgetSettings['currency'] = currencyRaw === 'EUR' || currencyRaw === 'GBP' ? currencyRaw : 'USD'
  return {
    monthlyBudgetUsd: Number(map.get('monthlyBudgetUsd') || 1000),
    budgetAlertPct: Number(map.get('budgetAlertPct') || 80),
    hardCapEnabled: map.get('hardCapEnabled') === 'true',
    autoHibernateOnCap: map.get('autoHibernateOnCap') === 'true',
    currency,
  }
}

export function saveBudgetSettings(settings: Partial<BudgetSettings> & { monthlyBudgetUsd: number, budgetAlertPct: number }, teamId = 'team-default'): BudgetSettings {
  const cur = getBudgetSettings(teamId)
  const next: BudgetSettings = {
    monthlyBudgetUsd: Math.max(50, Math.min(500_000, Number(settings.monthlyBudgetUsd ?? cur.monthlyBudgetUsd))),
    budgetAlertPct: Math.max(25, Math.min(100, Number(settings.budgetAlertPct ?? cur.budgetAlertPct))),
    hardCapEnabled: settings.hardCapEnabled ?? cur.hardCapEnabled,
    autoHibernateOnCap: settings.autoHibernateOnCap ?? cur.autoHibernateOnCap,
    currency: settings.currency ?? cur.currency,
  }
  setOverride('budget', 'monthlyBudgetUsd', String(next.monthlyBudgetUsd), teamId)
  setOverride('budget', 'budgetAlertPct', String(next.budgetAlertPct), teamId)
  setOverride('budget', 'hardCapEnabled', String(next.hardCapEnabled), teamId)
  setOverride('budget', 'autoHibernateOnCap', String(next.autoHibernateOnCap), teamId)
  setOverride('budget', 'currency', next.currency, teamId)
  return next
}

export function getCloudCredits(teamId = 'team-default'): CloudCreditSettings {
  const map = getOverrideMap('cloud_credits', teamId)
  // A team has no credits until it, or whoever runs this install, says so.
  const envAws = Number(process.env.INFRAHQ_AWS_CREDITS_USD ?? 0)
  const envGcp = Number(process.env.INFRAHQ_GCP_MONTHLY_CREDITS_USD ?? 0)
  const envHetzner = Number(process.env.INFRAHQ_HETZNER_CREDITS_USD ?? 0)

  const awsBalance = map.has('aws.balanceUsd') ? Number(map.get('aws.balanceUsd')) : envAws
  const awsMode = map.get('aws.mode') === 'monthly' ? 'monthly' : 'pool'
  const awsMonthly = map.has('aws.monthlyAllowanceUsd') ? Number(map.get('aws.monthlyAllowanceUsd')) : 0
  const awsLabel = map.get('aws.label') || 'AWS Promotional Credits'
  const awsAsOf = map.get('aws.asOfDate') || process.env.INFRAHQ_AWS_CREDITS_AS_OF || undefined

  const gcpMode = map.get('gcp.mode') === 'pool' ? 'pool' : 'monthly'
  const gcpBalance = map.has('gcp.balanceUsd') ? Number(map.get('gcp.balanceUsd')) : 0
  const gcpMonthly = map.has('gcp.monthlyAllowanceUsd') ? Number(map.get('gcp.monthlyAllowanceUsd')) : envGcp
  const gcpLabel = map.get('gcp.label') || 'Google Cloud Monthly Credits'
  const gcpAsOf = map.get('gcp.asOfDate') || undefined

  const hzMode = map.get('hetzner.mode') === 'monthly' ? 'monthly' : 'pool'
  const hzBalance = map.has('hetzner.balanceUsd') ? Number(map.get('hetzner.balanceUsd')) : envHetzner
  const hzMonthly = map.has('hetzner.monthlyAllowanceUsd') ? Number(map.get('hetzner.monthlyAllowanceUsd')) : 0
  const hzLabel = map.get('hetzner.label') || 'Hetzner Credits'
  const hzAsOf = map.get('hetzner.asOfDate') || undefined

  return {
    aws: {
      mode: awsMode,
      balanceUsd: Math.max(0, Number.isFinite(awsBalance) ? awsBalance : 0),
      monthlyAllowanceUsd: Math.max(0, Number.isFinite(awsMonthly) ? awsMonthly : 0),
      label: awsLabel,
      asOfDate: awsAsOf,
    },
    gcp: {
      mode: gcpMode,
      balanceUsd: Math.max(0, Number.isFinite(gcpBalance) ? gcpBalance : 0),
      monthlyAllowanceUsd: Math.max(0, Number.isFinite(gcpMonthly) ? gcpMonthly : 0),
      label: gcpLabel,
      asOfDate: gcpAsOf,
    },
    hetzner: {
      mode: hzMode,
      balanceUsd: Math.max(0, Number.isFinite(hzBalance) ? hzBalance : 0),
      monthlyAllowanceUsd: Math.max(0, Number.isFinite(hzMonthly) ? hzMonthly : 0),
      label: hzLabel,
      asOfDate: hzAsOf,
    },
  }
}

export function saveCloudCredits(
  input: Partial<{
    aws: Partial<ProviderCreditConfig>
    gcp: Partial<ProviderCreditConfig>
    hetzner: Partial<ProviderCreditConfig>
  }>,
  teamId = 'team-default',
): CloudCreditSettings {
  const cur = getCloudCredits(teamId)
  const clampUsd = (v: unknown, fallback: number) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(0, Math.min(10_000_000, Number(n.toFixed(2)))) : fallback
  }
  const cleanDate = (v: unknown, fallback?: string): string | undefined => {
    if (v === '')
      return undefined
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()))
      return v.trim()
    return fallback
  }
  const next: CloudCreditSettings = {
    aws: {
      mode: input.aws?.mode === 'monthly' ? 'monthly' : (input.aws?.mode === 'pool' ? 'pool' : cur.aws.mode),
      balanceUsd: input.aws?.balanceUsd !== undefined ? clampUsd(input.aws.balanceUsd, cur.aws.balanceUsd) : cur.aws.balanceUsd,
      monthlyAllowanceUsd: input.aws?.monthlyAllowanceUsd !== undefined ? clampUsd(input.aws.monthlyAllowanceUsd, cur.aws.monthlyAllowanceUsd) : cur.aws.monthlyAllowanceUsd,
      label: input.aws?.label ? String(input.aws.label).trim().slice(0, 80) : cur.aws.label,
      asOfDate: input.aws?.asOfDate !== undefined ? cleanDate(input.aws.asOfDate, cur.aws.asOfDate) : cur.aws.asOfDate,
    },
    gcp: {
      mode: input.gcp?.mode === 'pool' ? 'pool' : (input.gcp?.mode === 'monthly' ? 'monthly' : cur.gcp.mode),
      balanceUsd: input.gcp?.balanceUsd !== undefined ? clampUsd(input.gcp.balanceUsd, cur.gcp.balanceUsd) : cur.gcp.balanceUsd,
      monthlyAllowanceUsd: input.gcp?.monthlyAllowanceUsd !== undefined ? clampUsd(input.gcp.monthlyAllowanceUsd, cur.gcp.monthlyAllowanceUsd) : cur.gcp.monthlyAllowanceUsd,
      label: input.gcp?.label ? String(input.gcp.label).trim().slice(0, 80) : cur.gcp.label,
      asOfDate: input.gcp?.asOfDate !== undefined ? cleanDate(input.gcp.asOfDate, cur.gcp.asOfDate) : cur.gcp.asOfDate,
    },
    hetzner: {
      mode: input.hetzner?.mode === 'monthly' ? 'monthly' : (input.hetzner?.mode === 'pool' ? 'pool' : cur.hetzner.mode),
      balanceUsd: input.hetzner?.balanceUsd !== undefined ? clampUsd(input.hetzner.balanceUsd, cur.hetzner.balanceUsd) : cur.hetzner.balanceUsd,
      monthlyAllowanceUsd: input.hetzner?.monthlyAllowanceUsd !== undefined ? clampUsd(input.hetzner.monthlyAllowanceUsd, cur.hetzner.monthlyAllowanceUsd) : cur.hetzner.monthlyAllowanceUsd,
      label: input.hetzner?.label ? String(input.hetzner.label).trim().slice(0, 80) : cur.hetzner.label,
      asOfDate: input.hetzner?.asOfDate !== undefined ? cleanDate(input.hetzner.asOfDate, cur.hetzner.asOfDate) : cur.hetzner.asOfDate,
    },
  }
  for (const p of ['aws', 'gcp', 'hetzner'] as const) {
    setOverride('cloud_credits', `${p}.mode`, next[p].mode, teamId)
    setOverride('cloud_credits', `${p}.balanceUsd`, String(next[p].balanceUsd), teamId)
    setOverride('cloud_credits', `${p}.monthlyAllowanceUsd`, String(next[p].monthlyAllowanceUsd), teamId)
    setOverride('cloud_credits', `${p}.label`, next[p].label, teamId)
    setOverride('cloud_credits', `${p}.asOfDate`, next[p].asOfDate || '', teamId)
  }
  return next
}
