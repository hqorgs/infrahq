import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { handleStripeWebhookEvent, startPlanChange } from '../../app/Services/BillingService'
import { signWebhookPayload } from '../../app/Support/crypto'
import { getTeamSubscription, incrementTeamBuildMinutes } from '../../app/Support/state-store'
import { signUp, useProductionInstall } from '../access/harness'

useProductionInstall()

const SECRET = 'whsec_test'
let requests: Array<{ method: string, path: string, form: URLSearchParams }> = []
let replies: Record<string, unknown> = {}

const stripe = async (url: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(url)).pathname.replace('/v1/', '')
  requests.push({ method: init!.method!, path, form: new URLSearchParams(String(init!.body ?? '')) })
  const reply = replies[`${init!.method} ${path}`]
  return reply ? Response.json(reply) : Response.json({ error: { message: 'No such thing' } }, { status: 404 })
}

beforeEach(() => {
  requests = []
  replies = {}
  process.env.STRIPE_SECRET_KEY = 'sk_test_x'
})
afterEach(() => {
  delete process.env.STRIPE_SECRET_KEY
})

const PERIOD_END = 1_800_000_000

function subscription(teamId: string, over: object = {}) {
  return { id: 'sub_1', customer: 'cus_1', status: 'active', currency: 'eur', metadata: { teamId, plan: 'team' }, items: { data: [{ id: 'si_1', current_period_end: PERIOD_END, price: { product: 'prod_1' } }] }, ...over }
}

function send(type: string, object: object, created = 100) {
  const body = JSON.stringify({ id: `evt_${created}`, type, created, data: { object } })
  return handleStripeWebhookEvent(body, signWebhookPayload(body, SECRET), SECRET)
}

describe('choosing a plan', () => {
  it('goes to Stripe to pay and changes nothing before that', async () => {
    const { ctx } = signUp('alice@example.com')
    replies['POST checkout/sessions'] = { url: 'https://checkout.stripe.com/c/1' }
    expect(await startPlanChange('team', 'EUR', ctx, stripe)).toMatchObject({ ok: true, mode: 'checkout', url: 'https://checkout.stripe.com/c/1' })
    const { form } = requests[0]!
    expect(form.get('client_reference_id')).toBe(ctx.teamId)
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('7268')
    expect(form.get('line_items[0][price_data][currency]')).toBe('eur')
    expect(form.get('subscription_data[metadata][plan]')).toBe('team')
    expect(getTeamSubscription(ctx.teamId).plan).toBe('hobby')
  })

  it('gives nothing away on an installation that takes no payments', async () => {
    delete process.env.STRIPE_SECRET_KEY
    const { ctx } = signUp('alice@example.com')
    expect(await startPlanChange('scale', 'USD', ctx, stripe)).toMatchObject({ ok: false, status: 409 })
    expect(getTeamSubscription(ctx.teamId).plan).toBe('hobby')
  })

  it('refuses a plan that does not exist and passes on what Stripe refuses', async () => {
    const { ctx } = signUp('alice@example.com')
    expect(await startPlanChange('platinum', 'USD', ctx, stripe)).toMatchObject({ ok: false, status: 422 })
    expect(await startPlanChange('team', 'USD', ctx, stripe)).toEqual({ ok: false, status: 502, error: 'Stripe refused: No such thing' })
  })

  it('changes the subscription a workspace already pays for instead of adding one', async () => {
    const { ctx } = signUp('alice@example.com')
    send('customer.subscription.created', subscription(ctx.teamId))
    replies['GET subscriptions/sub_1'] = subscription(ctx.teamId)
    replies['POST subscriptions/sub_1'] = subscription(ctx.teamId, { metadata: { teamId: ctx.teamId, plan: 'scale' } })
    expect(await startPlanChange('scale', 'USD', ctx, stripe)).toMatchObject({ ok: true, mode: 'changed', plan: 'scale' })
    expect(requests.map(r => `${r.method} ${r.path}`)).toEqual(['GET subscriptions/sub_1', 'POST subscriptions/sub_1'])
    expect(requests[1]!.form.get('items[0][id]')).toBe('si_1')
    // Stripe keeps a subscription in the currency it started in.
    expect(requests[1]!.form.get('items[0][price_data][currency]')).toBe('eur')
    expect(getTeamSubscription(ctx.teamId).plan).toBe('scale')
  })

  it('leaves through the Stripe portal', async () => {
    const { ctx } = signUp('alice@example.com')
    expect(await startPlanChange('self-host', 'USD', ctx, stripe)).toMatchObject({ ok: false, status: 409 })
    send('customer.subscription.created', subscription(ctx.teamId))
    replies['POST billing_portal/sessions'] = { url: 'https://billing.stripe.com/p/1' }
    expect(await startPlanChange('self-host', 'USD', ctx, stripe)).toMatchObject({ ok: true, mode: 'portal' })
    expect(getTeamSubscription(ctx.teamId).plan).toBe('team')
  })
})

describe('what Stripe reports', () => {
  it('sets the plan, the period and the status', () => {
    const { teamId } = signUp('alice@example.com')
    incrementTeamBuildMinutes(teamId, 40)
    expect(send('customer.subscription.created', subscription(teamId))).toMatchObject({ ok: true, teamId })
    expect(getTeamSubscription(teamId)).toMatchObject({ plan: 'team', status: 'active', currency: 'EUR', seatsLimit: 25, buildMinutesUsed: 0, stripeCustomerId: 'cus_1', currentPeriodEnd: new Date(PERIOD_END * 1000).toISOString() })
    send('customer.subscription.updated', subscription(teamId, { status: 'past_due' }), 101)
    expect(getTeamSubscription(teamId)).toMatchObject({ plan: 'team', status: 'past_due' })
    send('customer.subscription.deleted', subscription(teamId), 102)
    expect(getTeamSubscription(teamId)).toMatchObject({ plan: 'self-host', status: 'canceled' })
  })

  it('leaves the plan the host chose when it is canceled', () => {
    const { teamId } = signUp('alice@example.com')
    process.env.INFRAHQ_CANCELED_PLAN = 'Pro'
    try {
      send('customer.subscription.deleted', subscription(teamId), 100)
    }
    finally {
      delete process.env.INFRAHQ_CANCELED_PLAN
    }
    expect(getTeamSubscription(teamId)).toMatchObject({ plan: 'starter', status: 'canceled', seatsLimit: 5 })
  })

  it('goes by the customer, not by a workspace named in the event', () => {
    const alice = signUp('alice@example.com')
    const mallory = signUp('mallory@example.com')
    send('customer.subscription.created', subscription(alice.teamId))
    send('customer.subscription.updated', subscription(mallory.teamId, { metadata: { teamId: mallory.teamId, plan: 'scale' } }), 101)
    expect(getTeamSubscription(mallory.teamId).plan).toBe('hobby')
    expect(getTeamSubscription(alice.teamId).plan).toBe('scale')
  })

  it('ignores what is not about a workspace here, came late or never started', () => {
    const { teamId } = signUp('alice@example.com')
    expect(send('customer.subscription.created', subscription('team-nope'))).toMatchObject({ ok: true, status: 200, ignored: expect.any(String) })
    expect(send('charge.succeeded', {})).toHaveProperty('ignored')
    expect(send('customer.subscription.created', subscription(teamId, { status: 'incomplete' }))).toHaveProperty('ignored')
    expect(getTeamSubscription('team-default').stripeCustomerId).toBeUndefined()
    send('customer.subscription.deleted', subscription(teamId), 200)
    expect(send('customer.subscription.updated', subscription(teamId), 150)).toHaveProperty('ignored')
    expect(getTeamSubscription(teamId).status).toBe('canceled')
    const body = JSON.stringify({ type: 'customer.subscription.updated' })
    expect(handleStripeWebhookEvent(body, signWebhookPayload(body, 'other'), SECRET)).toMatchObject({ status: 401 })
  })
})
