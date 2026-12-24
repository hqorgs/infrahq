/**
 * Workspace Billing, Stripe Checkout / Portal, Usage Metering & Quota Enforcement.
 * Resolves the workspace's active subscription plan from `app/Billing/limits.ts`.
 */
import type { InfraPlanSlug, InfraPlanSpec, SupportedCurrency } from '../Billing/limits'
import type { TeamSubscriptionRecord } from '../Support/state-store'
import type { FetchLike } from '../Support/crypto'
import type { AuthContext } from '../Support/team-permissions'
import { checkPlanQuota, CURRENCY_RATES_FROM_USD, formatCurrencyCents, INFRA_PLANS } from '../Billing/limits'
import { verifyStripeSignature } from '../Support/crypto'
import { isLocalEnvironment } from '../Support/environment'
import {
  findTeamByStripeCustomer,
  getOverrideValue,
  getTeam,
  getTeamSubscription,
  listProjects,
  listServers,
  listStoredAccounts,
  listTeamMembers,
  recordAuditLog,
  setOverride,
  upsertTeamSubscription,
  withStateTransaction,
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

/** Stripe's own words for how a subscription stands, in ours. Null means it never started. */
const STRIPE_STATUS: Record<string, TeamSubscriptionRecord['status'] | null> = {
  active: 'active',
  trialing: 'trialing',
  past_due: 'past_due',
  unpaid: 'past_due',
  paused: 'past_due',
  canceled: 'canceled',
  incomplete: null,
  incomplete_expired: null,
}

function paysThroughStripe(sub: TeamSubscriptionRecord): boolean {
  return Boolean(sub.stripeCustomerId && sub.stripeSubscriptionId && sub.status !== 'canceled')
}

async function stripe(method: 'GET' | 'POST', path: string, form: Record<string, string>, fetchImpl: FetchLike): Promise<{ ok: true, data: any } | { ok: false, error: string }> {
  const res = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: method === 'POST' ? new URLSearchParams(form).toString() : undefined,
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  if (!res)
    return { ok: false, error: 'Stripe did not answer. Try again.' }
  const data = await res.json().catch(() => null) as any
  return res.ok && data ? { ok: true, data } : { ok: false, error: `Stripe refused: ${data?.error?.message ?? `HTTP ${res.status}`}` }
}

export type CheckoutResult =
  | { ok: true, mode: 'checkout' | 'portal', url: string, plan: InfraPlanSlug, priceLabel: string }
  | { ok: true, mode: 'changed' | 'instant-dev', plan: InfraPlanSlug, priceLabel: string }
  | { ok: false, status: number, error: string }

/**
 * Starts paying for a plan, or changes the one being paid for.
 *
 * A first payment goes through Stripe's checkout page and nothing changes here
 * until Stripe says it was paid. Only a development machine gets the plan at once.
 */
export async function startPlanChange(rawPlan: string, currency: SupportedCurrency, ctx: AuthContext, fetchImpl: FetchLike = fetch): Promise<CheckoutResult> {
  const plan = PLAN_ALIASES[rawPlan.toLowerCase()]
  if (!plan)
    return { ok: false, status: 422, error: `Unknown plan "${rawPlan}"` }
  const current = getTeamSubscription(ctx.teamId)
  if (paysThroughStripe(current))
    currency = current.currency
  const target = INFRA_PLANS[plan]
  const priceLabel = formatCurrencyCents(target.monthlyCents, currency)
  const audit = (mode: string) => recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'billing.checkout.started',
    targetType: 'subscription',
    targetId: ctx.teamId,
    metadata: { plan, currency, priceLabel, mode },
  })

  if (!process.env.STRIPE_SECRET_KEY) {
    if (!isLocalEnvironment())
      return { ok: false, status: 409, error: 'This installation takes no payments: STRIPE_SECRET_KEY is not set. The Open Source plan includes everything it can do.' }
    upsertTeamSubscription({ teamId: ctx.teamId, plan, status: 'active', currency, seatsLimit: target.maxTeamMembers, currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000).toISOString() })
    audit('instant-dev')
    return { ok: true, mode: 'instant-dev', plan, priceLabel }
  }

  if (!paysThroughStripe(current)) {
    if (target.monthlyCents === 0)
      return { ok: false, status: 409, error: 'You are not paying for a plan, so there is nothing to cancel.' }
    const page = `${appUrl()}/dashboard/billing`
    const session = await stripe('POST', 'checkout/sessions', {
      'mode': 'subscription',
      'client_reference_id': ctx.teamId,
      'success_url': `${page}?checkout=done`,
      'cancel_url': `${page}?checkout=canceled`,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': currency.toLowerCase(),
      'line_items[0][price_data][unit_amount]': String(amountIn(target.monthlyCents, currency)),
      'line_items[0][price_data][recurring][interval]': 'month',
      'line_items[0][price_data][product_data][name]': `InfraHQ ${target.name}`,
      'subscription_data[metadata][teamId]': ctx.teamId,
      'subscription_data[metadata][plan]': plan,
      ...(current.stripeCustomerId ? { customer: current.stripeCustomerId } : {}),
    }, fetchImpl)
    if (!session.ok)
      return { ...session, status: 502 }
    audit('checkout')
    return { ok: true, mode: 'checkout', url: String(session.data.url), plan, priceLabel }
  }

  // Leaving is done on Stripe's page, where they also find their invoices.
  if (target.monthlyCents === 0) {
    const portal = await stripe('POST', 'billing_portal/sessions', { customer: current.stripeCustomerId!, return_url: `${appUrl()}/dashboard/billing` }, fetchImpl)
    if (!portal.ok)
      return { ...portal, status: 502 }
    audit('portal')
    return { ok: true, mode: 'portal', url: String(portal.data.url), plan, priceLabel }
  }

  // The first item is the plan. A second subscription would charge for both.
  const path = `subscriptions/${encodeURIComponent(current.stripeSubscriptionId!)}`
  const existing = await stripe('GET', path, {}, fetchImpl)
  if (!existing.ok)
    return { ...existing, status: 502 }
  const item = existing.data.items?.data?.[0]
  const changed = await stripe('POST', path, {
    'items[0][id]': String(item?.id),
    'items[0][price_data][currency]': currency.toLowerCase(),
    'items[0][price_data][product]': String(item?.price?.product),
    'items[0][price_data][unit_amount]': String(amountIn(target.monthlyCents, currency)),
    'items[0][price_data][recurring][interval]': 'month',
    'metadata[teamId]': ctx.teamId,
    'metadata[plan]': plan,
    'payment_behavior': 'error_if_incomplete',
    'proration_behavior': 'create_prorations',
  }, fetchImpl)
  if (!changed.ok)
    return { ...changed, status: 502 }
  applySubscription(ctx.teamId, changed.data)
  audit('changed')
  return { ok: true, mode: 'changed', plan, priceLabel }
}

function appUrl(): string {
  return (process.env.APP_URL || 'https://infrahq.org').replace(/\/+$/, '')
}

function amountIn(usdCents: number, currency: SupportedCurrency): number {
  return Math.round(usdCents * CURRENCY_RATES_FROM_USD[currency])
}

/**
 * What a workspace has once it stops paying. Open Source has no limits, which
 * suits an install you run for yourself. Whoever sells plans on theirs sets
 * INFRAHQ_CANCELED_PLAN to one with limits. Nothing that exists is removed:
 * a workspace over its limits cannot add more.
 */
function planAfterCanceling(): InfraPlanSlug {
  return PLAN_ALIASES[(process.env.INFRAHQ_CANCELED_PLAN || '').trim().toLowerCase()] ?? 'self-host'
}

/** Copies what Stripe says about a subscription. Returns the plan it is for. */
function applySubscription(teamId: string, subscription: any): InfraPlanSlug | null {
  const status = STRIPE_STATUS[String(subscription.status)]
  const paidPlan = PLAN_ALIASES[String(subscription.metadata?.plan ?? '')]
  if (!status || !paidPlan)
    return null
  const plan = status === 'canceled' ? planAfterCanceling() : paidPlan
  const current = getTeamSubscription(teamId)
  const ends = Number(subscription.current_period_end ?? subscription.items?.data?.[0]?.current_period_end)
  const currentPeriodEnd = ends ? new Date(ends * 1000).toISOString() : undefined
  const currency = String(subscription.currency ?? '').toUpperCase()
  upsertTeamSubscription({
    teamId,
    plan,
    status,
    ...(currency in CURRENCY_RATES_FROM_USD ? { currency: currency as SupportedCurrency } : {}),
    stripeCustomerId: String(subscription.customer),
    stripeSubscriptionId: String(subscription.id),
    seatsLimit: INFRA_PLANS[plan].maxTeamMembers,
    // Build minutes are counted by the paid month.
    ...(currentPeriodEnd && currentPeriodEnd !== current.currentPeriodEnd ? { currentPeriodEnd, buildMinutesUsed: 0 } : {}),
  })
  return plan
}

/**
 * Takes in what Stripe reports. An event counts only for a workspace that
 * exists, once, and never after a newer one about the same subscription.
 */
export function handleStripeWebhookEvent(
  rawBody: string,
  stripeSigHeader: string,
  webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '',
): { ok: boolean, status: number, eventType?: string, teamId?: string, ignored?: string, error?: string } {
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
  // Stripe sends an event again until it gets a 2xx, so one that is not for us still gets one.
  const ignored = (reason: string) => ({ ok: true, status: 200, eventType, ignored: reason })
  if (!/^customer\.subscription\.(?:created|updated|deleted)$/.test(eventType))
    return ignored('Nothing here depends on this event.')

  const subscription = evt.data?.object ?? {}
  const named = String(subscription.metadata?.teamId ?? '')
  const teamId = findTeamByStripeCustomer(String(subscription.customer ?? '')) ?? (named && getTeam(named) ? named : null)
  if (!teamId)
    return ignored('No workspace has this customer.')
  const current = getTeamSubscription(teamId)
  if (paysThroughStripe(current) && current.stripeSubscriptionId !== subscription.id)
    return ignored('The workspace has another subscription.')

  return withStateTransaction(() => {
    const at = Number(evt.created) || 0
    if (at < Number(getOverrideValue('stripe_event', String(subscription.id), teamId) ?? 0))
      return ignored('A newer event was already applied.')
    const plan = applySubscription(teamId, eventType === 'customer.subscription.deleted' ? { ...subscription, status: 'canceled' } : subscription)
    if (!plan)
      return ignored('The subscription has not started.')
    setOverride('stripe_event', String(subscription.id), String(at), teamId)
    recordAuditLog({
      teamId,
      actor: 'Stripe',
      role: 'system',
      action: `billing.stripe.${eventType}`,
      targetType: 'subscription',
      targetId: teamId,
      metadata: { eventId: evt.id, plan, status: String(subscription.status) },
    })
    return { ok: true, status: 200, eventType, teamId }
  })
}
