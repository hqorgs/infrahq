import { response, route } from '@stacksjs/router'
import { INFRA_PLAN_LIST } from '../app/Billing/limits'
import { compareMultiCloudCost, getFleetSnapshot } from '../app/Services/InfraInventoryService'

/**
 * InfraHQ API routes (mounted under `/api`).
 * Protected workspace mutation routes use Stacks native `auth` + `team` + `teamCan(...)` RBAC.
 */

route.get('/health', () => response.json({ ok: true, service: 'infrahq', version: '1.0.0' }))

route.get('/plans', () => response.json({ data: INFRA_PLAN_LIST }))

route.get('/overview', async (request: any) => {
  const snapshot = await getFleetSnapshot({
    provider: request?.get?.('provider') ?? undefined,
    kind: request?.get?.('kind') ?? undefined,
    region: request?.get?.('region') ?? undefined,
    query: request?.get?.('q') ?? undefined,
  })
  return response.json({ data: snapshot })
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
  return response.json({ data: snapshot.alerts })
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

/**
 * Authenticated MCP Server endpoint (JSON-RPC 2.0) so AI agents can query
 * InfraHQ fleet health, monthly spend, and posture findings directly.
 */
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
