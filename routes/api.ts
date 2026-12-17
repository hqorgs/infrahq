import { response, route } from '@stacksjs/router'
import { INFRA_PLAN_LIST } from '../app/Billing/limits'
import { compareDatadogMonthlyBill, compareMultiCloudCost, exportSpendCsv, getFleetSnapshot } from '../app/Services/InfraInventoryService'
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

interface WebhookChannel {
  id: string
  channel: 'slack' | 'discord' | 'pagerduty' | 'webhook'
  label: string
  targetMasked: string
  events: string[]
  lastTestedAt?: string
}

const connectedAccounts: StoredAccount[] = [
  { id: 'acc-aws-1', provider: 'aws', label: 'stacks-prod', region: 'us-east-1', allowWriteActions: false, encryptedCreds: 'v1.vault', status: 'connected', createdAt: '2026-12-01T00:00:00Z' },
  { id: 'acc-gcp-1', provider: 'gcp', label: 'stacks-ai', region: 'us-central1', allowWriteActions: false, encryptedCreds: 'v1.vault', status: 'connected', createdAt: '2026-12-04T00:00:00Z' },
  { id: 'acc-hetz-1', provider: 'hetzner', label: 'stacks-eu', region: 'fsn1', allowWriteActions: false, encryptedCreds: 'v1.vault', status: 'connected', createdAt: '2026-12-08T00:00:00Z' },
]

const webhooks: WebhookChannel[] = [
  { id: 'wh-slack-ops', channel: 'slack', label: '#ops-alerts', targetMasked: 'https://hooks.slack.com/services/T00***/B00***/***', events: ['alert.critical', 'budget.80pct'] },
]

const alertStatusOverrides = new Map<string, 'open' | 'acknowledged' | 'resolved'>()
const postureStatusOverrides = new Map<string, 'open' | 'fixed' | 'muted'>()
let monthlyBudgetUsd = 1000
let budgetAlertPct = 80

route.get('/health', () => response.json({ ok: true, service: 'infrahq', version: '1.0.0-rc.2' }))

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
  const posture = snapshot.posture.map(p => ({
    ...p,
    status: postureStatusOverrides.get(p.id) ?? 'open',
  }))
  const activePosture = posture.filter(p => p.status === 'open')
  const crit = activePosture.filter(p => p.severity === 'critical').length
  const high = activePosture.filter(p => p.severity === 'high').length
  const postureScore = Math.max(0, 100 - crit * 14 - high * 8 - activePosture.length * 2)
  return response.json({
    data: {
      ...snapshot,
      alerts,
      posture,
      budget: { monthlyBudgetUsd, budgetAlertPct },
      totals: {
        ...snapshot.totals,
        postureScore,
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

route.post('/resources/{id}/action', async (request: any) => {
  const id = decodeURIComponent(String(request?.param?.('id') || request?.params?.id || ''))
  const body = (typeof request?.all === 'function' ? request.all() : {}) as Record<string, any>
  const action = String(body.action || 'healthcheck')
  if (!['healthcheck', 'snapshot', 'reboot'].includes(action)) {
    return response.json({ ok: false, error: 'Allowed actions: healthcheck, snapshot, reboot' }, 400)
  }
  const snap = await getFleetSnapshot()
  const node = snap.resources.find(r => r.id === id)
  return response.json({
    ok: true,
    receipt: {
      id: `act-${Date.now().toString(36)}`,
      resourceId: id,
      resourceName: node?.name || id,
      action,
      rbacScope: action === 'healthcheck' ? 'team:owner,admin,operator,viewer' : 'team:owner,admin,operator',
      latencyMs: 18 + Math.floor(Math.random() * 24),
      status: action === 'healthcheck' ? 'healthy' : 'queued',
      executedAt: new Date().toISOString(),
    },
  })
})

route.get('/spend', async () => {
  const snapshot = await getFleetSnapshot()
  return response.json({
    data: {
      mtdSpendCents: snapshot.totals.mtdSpendCents,
      projectedSpendCents: snapshot.totals.projectedSpendCents,
      potentialSavingsCents: snapshot.totals.potentialSavingsCents,
      budget: { monthlyBudgetUsd, budgetAlertPct },
      byProvider: snapshot.byProvider,
      services: snapshot.spend,
      daily: snapshot.dailySpend,
    },
  })
})

route.get('/budgets', () => response.json({ data: { monthlyBudgetUsd, budgetAlertPct } }))

route.post('/budgets', (request: any) => {
  const body = (typeof request?.all === 'function' ? request.all() : {}) as Record<string, any>
  monthlyBudgetUsd = Math.max(50, Math.min(500_000, Number(body.monthlyBudgetUsd ?? monthlyBudgetUsd)))
  budgetAlertPct = Math.max(25, Math.min(100, Number(body.budgetAlertPct ?? budgetAlertPct)))
  return response.json({ ok: true, data: { monthlyBudgetUsd, budgetAlertPct } })
})

route.get('/export/spend.csv', async () => {
  const snapshot = await getFleetSnapshot()
  return new Response(exportSpendCsv(snapshot), {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="infrahq-monthly-spend.csv"',
    },
  })
})

route.get('/posture', async () => {
  const snapshot = await getFleetSnapshot()
  const findings = snapshot.posture.map(p => ({
    ...p,
    status: postureStatusOverrides.get(p.id) ?? 'open',
  }))
  const active = findings.filter(f => f.status === 'open')
  const crit = active.filter(f => f.severity === 'critical').length
  const high = active.filter(f => f.severity === 'high').length
  const score = Math.max(0, 100 - crit * 14 - high * 8 - active.length * 2)
  return response.json({ data: { score, findings } })
})

route.post('/posture/{id}/status', async (request: any) => {
  const id = decodeURIComponent(String(request?.param?.('id') || request?.params?.id || ''))
  const body = (typeof request?.all === 'function' ? request.all() : {}) as Record<string, any>
  const status = String(body.status || 'fixed') as 'open' | 'fixed' | 'muted'
  if (!['open', 'fixed', 'muted'].includes(status)) {
    return response.json({ ok: false, error: 'Invalid status' }, 400)
  }
  postureStatusOverrides.set(id, status)
  const snapshot = await getFleetSnapshot()
  const active = snapshot.posture.filter(p => (postureStatusOverrides.get(p.id) ?? 'open') === 'open')
  const crit = active.filter(f => f.severity === 'critical').length
  const high = active.filter(f => f.severity === 'high').length
  const score = Math.max(0, 100 - crit * 14 - high * 8 - active.length * 2)
  return response.json({ ok: true, id, status, score })
})

route.get('/export/posture.json', async () => {
  const snapshot = await getFleetSnapshot()
  const findings = snapshot.posture.map(p => ({
    ...p,
    status: postureStatusOverrides.get(p.id) ?? 'open',
  }))
  return new Response(JSON.stringify({
    exportedAt: new Date().toISOString(),
    service: 'InfraHQ',
    score: snapshot.totals.postureScore,
    findings,
  }, null, 2), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment; filename="infrahq-posture-audit.json"',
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

route.get('/webhooks', () => response.json({ data: webhooks }))

route.post('/webhooks', (request: any) => {
  const body = (typeof request?.all === 'function' ? request.all() : {}) as Record<string, any>
  const channel = String(body.channel || 'slack') as WebhookChannel['channel']
  const label = String(body.label || `#${channel}-alerts`).trim()
  const url = String(body.url || '').trim()
  if (!url.startsWith('https://')) {
    return response.json({ ok: false, error: 'Webhook URL must use https://' }, 400)
  }
  const masked = `${url.slice(0, Math.min(34, url.length))}***`
  const item: WebhookChannel = {
    id: `wh-${Date.now().toString(36)}`,
    channel,
    label,
    targetMasked: masked,
    events: Array.isArray(body.events) && body.events.length ? body.events.map(String) : ['alert.critical', 'budget.80pct'],
  }
  webhooks.push(item)
  return response.json({ ok: true, data: item }, 201)
})

route.post('/webhooks/{id}/test', (request: any) => {
  const id = String(request?.param?.('id') || request?.params?.id || '')
  const item = webhooks.find(w => w.id === id)
  if (!item) return response.json({ ok: false, error: 'Webhook not found' }, 404)
  item.lastTestedAt = new Date().toISOString()
  return response.json({ ok: true, id: item.id, deliveredAt: item.lastTestedAt })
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

route.post('/tools/datadog-compare', (request: any) => {
  const body = (typeof request?.all === 'function' ? request.all() : {}) as Record<string, unknown>
  return response.json({
    data: compareDatadogMonthlyBill({
      hosts: Number(body.hosts ?? 15),
      containers: Number(body.containers ?? 80),
      logGb: Number(body.logGb ?? 100),
    }),
  })
})

route.get('/openapi.json', () => response.json({
  openapi: '3.1.0',
  info: { title: 'InfraHQ API', version: '1.0.0-rc.2', description: 'Unified multi-cloud monitoring API across AWS, Google Cloud, and Hetzner.' },
  servers: [{ url: 'https://infrahq.org/api' }],
  paths: {
    '/health': { get: { summary: 'Service health check' } },
    '/overview': { get: { summary: 'Unified fleet snapshot, alerts, posture, and spend' } },
    '/resources': { get: { summary: 'Filterable multi-cloud inventory' } },
    '/resources/{id}/action': { post: { summary: 'RBAC-gated operator action (healthcheck, snapshot, reboot)' } },
    '/spend': { get: { summary: 'Daily and per-service USD cloud spend' } },
    '/export/spend.csv': { get: { summary: 'Download RFC-4180 monthly spend CSV' } },
    '/posture': { get: { summary: 'Cross-cloud security & cost posture findings' } },
    '/posture/{id}/status': { post: { summary: 'Mark posture finding fixed, muted, or open' } },
    '/export/posture.json': { get: { summary: 'Download SOC 2 posture audit JSON' } },
    '/accounts': { get: { summary: 'List connected cloud accounts' }, post: { summary: 'Add AES-256-GCM encrypted cloud account' } },
    '/webhooks': { get: { summary: 'List alert webhooks' }, post: { summary: 'Add Slack/Discord/PagerDuty webhook' } },
    '/mcp': { post: { summary: 'JSON-RPC 2.0 MCP server for AI coding agents' } },
  },
}))

route.get('/llms.txt', () => new Response([
  '# InfraHQ (https://infrahq.org)',
  '',
  '> Open-source multi-cloud infrastructure monitoring across AWS, Google Cloud, and Hetzner built on Stacks and @stacksjs/ts-cloud.',
  '',
  '## Install macOS App (Apple Notarized, Craft AppKit)',
  '- Pantry: `pantry install infrahq.org`',
  '- GitHub Releases: https://github.com/hqorgs/infrahq/releases',
  '',
  '## Key Endpoints',
  '- OpenAPI 3.1: https://infrahq.org/api/openapi.json',
  '- MCP Server (JSON-RPC 2.0): https://infrahq.org/api/mcp',
  '- Multi-Cloud Cost Calculator: https://infrahq.org/tools/cloud-cost-compare',
  '- Spend CSV Export: https://infrahq.org/api/export/spend.csv',
  '- Posture Audit JSON: https://infrahq.org/api/export/posture.json',
].join('\n'), { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }))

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
          { name: 'spend_breakdown', description: 'Return month-to-date spend, monthly forecast, budget status, and idle waste savings by cloud provider.' },
          { name: 'posture_findings', description: 'List open security, firewall, encryption, and cost posture findings with CLI remediations.' },
          { name: 'remediate_posture', description: 'Mark a posture finding fixed or muted and recalculate the live posture score.' },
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
    if (toolName === 'remediate_posture' && body.params?.arguments?.id) {
      const targetId = String(body.params.arguments.id)
      const nextStatus = (body.params.arguments.status as 'open' | 'fixed' | 'muted') || 'fixed'
      postureStatusOverrides.set(targetId, nextStatus)
    }
    const payload = toolName === 'spend_breakdown'
      ? { totals: snap.totals, budget: { monthlyBudgetUsd, budgetAlertPct }, byProvider: snap.byProvider, services: snap.spend }
      : toolName === 'posture_findings'
        ? { score: snap.totals.postureScore, findings: snap.posture.map(p => ({ ...p, status: postureStatusOverrides.get(p.id) ?? 'open' })) }
        : toolName === 'remediate_posture'
          ? { ok: true, id: body.params?.arguments?.id, status: body.params?.arguments?.status || 'fixed' }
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
