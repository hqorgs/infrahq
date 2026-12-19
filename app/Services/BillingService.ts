/**
 * Workspace Billing, Stripe Checkout / Portal, Usage Metering & Quota Enforcement.
 * Resolves the workspace's active subscription plan from `app/Billing/limits.ts`.
 */
import type { InfraPlanSlug, InfraPlanSpec, SupportedCurrency } from '../Billing/limits'
import type { TeamSubscriptionRecord } from '../Support/state-store'
import type { AuthContext } from '../Support/team-permissions'
import { checkPlanQuota, formatCurrencyCents, INFRA_PLANS } from '../Billing/limits'
import { verifyStripeSignature } from '../Support/crypto'
import {
  getTeamSubscription,
  listProjects,
  listServers,
  listStoredAccounts,
  listTeamMembers,
  recordAuditLog,
  upsertTeamSubscription,
} from '../Support/state-store'

export type MeteredQuotaKind = 'cloudAccounts' | 'servers' | 'projects' | 'seats'

const PLAN_ALIASES: Record<string, InfraPlanSlug> = {
  hobby: 'self-host',
  'self-host': 'self-host',
  pro: 'starter',
  starter: 'starter',
  team: 'team',
  enterprise: 'scale',
  scale: 'scale',
}

export function normalizePlanSlug(raw: string | undefined): InfraPlanSlug {
  const key = String(raw || 'self-host').toLowerCase()
  return PLAN_ALIASES[key] ?? 'self-host'
}

export function getWorkspaceBillingSnapshot(teamId = 'team-default'): {
  subscription: TeamSubscriptionRecord
  planDetails: InfraPlanSpec
  usage: {
    cloudAccounts: { used: number, limit: number }
    servers: { used: number, limit: number }
    projects: { used: number, limit: number }
    seats: { used: number, limit: number }
    buildMinutes: { used: number, limit: number }
  }
} {
  const subscription = getTeamSubscription(teamId)
  const slug = normalizePlanSlug(subscription.plan)
  const plan = INFRA_PLANS[slug]
  const accounts = listStoredAccounts(teamId).length
  const servers = listServers(teamId).length
  const projects = listProjects(teamId).length
  const seats = listTeamMembers(teamId).length

  return {
    subscription,
    planDetails: plan,
    usage: {
      cloudAccounts: { used: accounts, limit: plan.maxCloudAccounts },
      servers: { used: servers, limit: plan.maxServers },
      projects: { used: projects, limit: plan.maxProjects },
      seats: { used: seats, limit: plan.maxTeamMembers },
      buildMinutes: { used: subscription.buildMinutesUsed, limit: plan.maxBuildMinutesPerMonth },
    },
  }
}

export function enforceWorkspaceQuota(
  teamId: string,
  kind: MeteredQuotaKind,
): { allowed: true } | { allowed: false, status: 402, error: string, upgradeUrl: string, currentPlan: InfraPlanSlug } {
  const sub = getTeamSubscription(teamId)
  const slug = normalizePlanSlug(sub.plan)
  const plan = INFRA_PLANS[slug]
  const upgradeUrl = `/dashboard/billing?upgrade=1&reason=${kind}`

  if (kind === 'cloudAccounts') {
    const used = listStoredAccounts(teamId).length
    const check = checkPlanQuota(slug, 'cloudAccounts', used)
    if (!check.allowed)
      return { allowed: false, status: 402, error: check.error!, upgradeUrl, currentPlan: slug }
    return { allowed: true }
  }

  if (kind === 'seats') {
    const used = listTeamMembers(teamId).length
    if (used >= plan.maxTeamMembers) {
      return {
        allowed: false,
        status: 402,
        error: `Plan limit reached (${plan.maxTeamMembers} team seats on ${plan.name}). Upgrade to invite more members.`,
        upgradeUrl,
        currentPlan: slug,
      }
    }
    return { allowed: true }
  }

  if (kind === 'servers') {
    const used = listServers(teamId).length
    const check = checkPlanQuota(slug, 'servers', used)
    if (!check.allowed)
      return { allowed: false, status: 402, error: check.error!, upgradeUrl, currentPlan: slug }
    return { allowed: true }
  }

  const used = listProjects(teamId).length
  const check = checkPlanQuota(slug, 'projects', used)
  if (!check.allowed)
    return { allowed: false, status: 402, error: check.error!, upgradeUrl, currentPlan: slug }
  return { allowed: true }
}

export function createStripeCheckoutIntent(
  rawPlan: string,
  currency: SupportedCurrency,
  ctx: AuthContext,
): { ok: true, checkoutUrl: string, plan: InfraPlanSlug, priceLabel: string, mode: 'stripe' | 'instant-dev' } | { ok: false, error: string } {
  const slug = normalizePlanSlug(rawPlan)
  const target = INFRA_PLANS[slug]
  if (!target)
    return { ok: false, error: `Unknown plan "${rawPlan}"` }

  const baseUrl = (process.env.APP_URL || 'https://infrahq.org').replace(/\/+$/, '')
  const priceLabel = formatCurrencyCents(target.monthlyCents, currency)
  const hasStripe = Boolean(process.env.STRIPE_SECRET_KEY && !['local', 'test'].includes((process.env.APP_ENV || '').toLowerCase()))

  if (!hasStripe) {
    upsertTeamSubscription({
      teamId: ctx.teamId,
      plan: slug,
      status: 'active',
      currency,
      seatsLimit: target.maxTeamMembers,
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    })
  }

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'billing.checkout.started',
    targetType: 'subscription',
    targetId: ctx.teamId,
    metadata: { plan: slug, currency, priceLabel, mode: hasStripe ? 'stripe' : 'instant-dev' },
  })

  return {
    ok: true,
    plan: slug,
    priceLabel,
    mode: hasStripe ? 'stripe' : 'instant-dev',
    checkoutUrl: `${baseUrl}/dashboard/billing?checkout=${slug}&currency=${currency}&status=ready`,
  }
}

export function handleStripeWebhookEvent(
  rawBody: string,
  stripeSigHeader: string,
  webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '',
): { ok: boolean, status: number, eventType?: string, teamId?: string, error?: string } {
  if (!webhookSecret)
    return { ok: false, status: 500, error: 'STRIPE_WEBHOOK_SECRET is not configured' }
  if (!verifyStripeSignature(rawBody, stripeSigHeader, webhookSecret))
    return { ok: false, status: 401, error: 'Invalid Stripe webhook signature' }

  let evt: Record<string, any>
  try {
    evt = JSON.parse(rawBody)
  }
  catch {
    return { ok: false, status: 400, error: 'Invalid JSON payload' }
  }

  const eventType = String(evt.type || '')
  const obj = evt.data?.object || {}
  const teamId = String(obj.metadata?.teamId || obj.client_reference_id || 'team-default')
  const slug = normalizePlanSlug(obj.metadata?.plan || 'starter')

  if (eventType === 'checkout.session.completed' || eventType === 'customer.subscription.updated') {
    const planSpec = INFRA_PLANS[slug]
    upsertTeamSubscription({
      teamId,
      plan: slug,
      status: obj.status === 'past_due' ? 'past_due' : 'active',
      stripeCustomerId: obj.customer ? String(obj.customer) : undefined,
      stripeSubscriptionId: obj.subscription ? String(obj.subscription) : (obj.id ? String(obj.id) : undefined),
      seatsLimit: planSpec.maxTeamMembers,
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    })
  }
  else if (eventType === 'customer.subscription.deleted') {
    upsertTeamSubscription({
      teamId,
      plan: 'self-host',
      status: 'canceled',
      seatsLimit: INFRA_PLANS['self-host'].maxTeamMembers,
    })
  }
  else if (eventType === 'invoice.payment_failed') {
    upsertTeamSubscription({ teamId, status: 'past_due' })
  }

  recordAuditLog({
    teamId,
    actor: 'stripe-webhook@infrahq.org',
    role: 'owner',
    action: `billing.stripe.${eventType || 'event'}`,
    targetType: 'subscription',
    targetId: teamId,
    metadata: { eventType, plan: slug },
  })

  return { ok: true, status: 200, eventType, teamId }
}
