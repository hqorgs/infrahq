import { response, route } from '@stacksjs/router'
import { INFRA_PLAN_LIST } from '../app/Billing/limits'
import { compareMultiCloudCost, getFleetSnapshot } from '../app/Services/InfraInventoryService'
import { encryptSecretJson } from '../app/Support/crypto'

interface StoredAccount {
  id: string
  provider: 'aws' | 'gcp' | 'hetzner' | 'cloudflare' | 'ssh'
  label: string
  region: string
  allowWriteActions: boolean
  encryptedCreds: string
  status: 'connected'
  createdAt: string
}

const connectedAccounts: StoredAccount[] = [
  { id: 'acc-aws-1', provider: 'aws', label: 'stacks-prod', region: 'us-east-1', allowWriteActions: false, encryptedCreds: 'v1.vault', status: 'connected', createdAt: '2026-12-01T00:00:00Z' },
  { id: 'acc-gcp-1', provider: 'gcp', label: 'stacks-ai', region: 'us-central1', allowWriteActions: false, encryptedCreds: 'v1.vault', status: 'connected', createdAt: '2026-12-04T00:00:00Z' },
  { id: 'acc-hetz-1', provider: 'hetzner', label: 'stacks-eu', region: 'fsn1', allowWriteActions: false, encryptedCreds: 'v1.vault', status: 'connected', createdAt: '2026-12-08T00:00:00Z' },
]

const alertStatusOverrides = new Map<string, 'open' | 'acknowledged' | 'resolved'>()

route.get('/health', () => response.json({ ok: true, service: 'infrahq', version: '1.0.0-rc.1' }))

route.get('/plans', () => response.json({ data: INFRA_PLAN_LIST }))

route.get('/overview', async (request: any) => {
  const snapshot = await getFleetSnapshot({
    provider: request?.get?.('provider') ?? undefined,
    kind: request?.get?.('kind') ?? undefined,
    region: request?.get?.('region') ?? undefined,
    query: request?.get?.('q') ?? undefined,
  })
  const alerts = snapshot.alerts.map(a => ({
    ...a,
    status: alertStatusOverrides.get(a.id) ?? a.status,
  }))
  return response.json({
    data: {
      ...snapshot,
      alerts,
      totals: {
        ...snapshot.totals,
        openAlerts: alerts.filter(a => a.status === 'open').length,
      },
    },
  })
})

route.get('/resources', async (request: any) => {
  const snapshot = await getFleetSnapshot({
    provider: request?.get?.('provider') ?? undefined,
    kind: request?.get?.('kind') ?? undefined,
    region: request?.get?.('region') ?? undefined,
    query: request?.get?.('q') ?? undefined,
  })
  return response.json({ data: snapshot.resources, total: snapshot.resources.length })
})

route.get('/spend', async () => {
  const snapshot = await getFleetSnapshot()
  return response.json({
    data: {
      mtdSpendCents: snapshot.totals.mtdSpendCents,
      projectedSpendCents: snapshot.totals.projectedSpendCents,
      potentialSavingsCents: snapshot.totals.potentialSavingsCents,
      byProvider: snapshot.byProvider,
      services: snapshot.spend,
      daily: snapshot.dailySpend,
    },
  })
})

route.get('/posture', async () => {
  const snapshot = await getFleetSnapshot()
  return response.json({
    data: {
      score: snapshot.totals.postureScore,
      findings: snapshot.posture,
    },
  })
})

route.get('/alerts', async () => {
  const snapshot = await getFleetSnapshot()
  const alerts = snapshot.alerts.map(a => ({
    ...a,
    status: alertStatusOverrides.get(a.id) ?? a.status,
  }))
  return response.json({ data: alerts })
})

route.post('/alerts/{id}/ack', (request: any) => {
  const id = String(request?.param?.('id') || request?.params?.id || 'inc-101')
  alertStatusOverrides.set(id, 'acknowledged')
  return response.json({ ok: true, id, status: 'acknowledged' })
})

route.post('/alerts/{id}/resolve', (request: any) => {
  const id = String(request?.param?.('id') || request?.params?.id || 'inc-101')
  alertStatusOverrides.set(id, 'resolved')
  return response.json({ ok: true, id, status: 'resolved' })
})

route.get('/accounts', () => response.json({
  data: connectedAccounts.map(acc => ({
    id: acc.id,
    provider: acc.provider,
    label: acc.label,
    region: acc.region,
    allowWriteActions: acc.allowWriteActions,
    status: acc.status,
    createdAt: acc.createdAt,
  })),
}))

route.post('/accounts', (request: any) => {
  const body = (typeof request?.all === 'function' ? request.all() : {}) as Record<string, any>
  const provider = String(body.provider || 'hetzner') as StoredAccount['provider']
  const label = String(body.label || body.name || `${provider}-account`).trim()
  const region = String(body.region || (provider === 'hetzner' ? 'fsn1' : provider === 'gcp' ? 'us-central1' : 'us-east-1'))
  const encryptedCreds = encryptSecretJson({
    provider,
    credential: String(body.credential || 'read-only-placeholder'),
  })
  const account: StoredAccount = {
    id: `acc-${provider}-${Date.now()}`,
    provider,
    label,
    region,
    allowWriteActions: Boolean(body.allowWriteActions ?? body.writeEnabled),
    encryptedCreds,
    status: 'connected',
    createdAt: new Date().toISOString(),
  }
  connectedAccounts.push(account)
  return response.json({
    ok: true,
    data: {
      id: account.id,
      provider: account.provider,
      label: account.label,
      region: account.region,
      allowWriteActions: account.allowWriteActions,
      status: account.status,
      createdAt: account.createdAt,
    },
  }, 201)
})

route.post('/tools/cost-compare', async (request: any) => {
  const body = (typeof request?.all === 'function' ? request.all() : {}) as Record<string, unknown>
  const estimates = compareMultiCloudCost({
    vcpus: Number(body.vcpus ?? 4),
    memoryGb: Number(body.memoryGb ?? 16),
    diskGb: Number(body.diskGb ?? 160),
    egressTb: Number(body.egressTb ?? 2),
  })
  return response.json({ data: estimates })
})

route.post('/mcp', async (request: any) => {
  const body = (typeof request?.all === 'function' ? request.all() : {}) as {
    id?: string | number
    method?: string
    params?: { name?: string, arguments?: Record<string, unknown> }
  }
  const id = body.id ?? 1

  if (body.method === 'tools/list') {
    return response.json({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          { name: 'fleet_overview', description: 'Summarize resources, CPU health, and open alerts across AWS, Google Cloud, and Hetzner.' },
          { name: 'spend_breakdown', description: 'Return month-to-date spend, monthly forecast, and idle waste savings by cloud provider.' },
          { name: 'posture_findings', description: 'List open security, firewall, encryption, and cost posture findings across clouds.' },
          { name: 'connected_accounts', description: 'List configured cloud accounts (credentials stripped).' },
        ],
      },
    })
  }

  if (body.method === 'tools/call') {
    const snap = await getFleetSnapshot({
      provider: body.params?.arguments?.provider as string | undefined,
    })
    const toolName = body.params?.name
    const payload = toolName === 'spend_breakdown'
      ? { totals: snap.totals, byProvider: snap.byProvider, services: snap.spend }
      : toolName === 'posture_findings'
        ? { score: snap.totals.postureScore, findings: snap.posture }
        : toolName === 'connected_accounts'
          ? { accounts: connectedAccounts.map(a => ({ id: a.id, provider: a.provider, label: a.label, region: a.region, allowWriteActions: a.allowWriteActions, status: a.status })) }
          : { totals: snap.totals, byProvider: snap.byProvider, resources: snap.resources }

    return response.json({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      },
    })
  }

  return response.json({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: 'Method not found' },
  })
})
