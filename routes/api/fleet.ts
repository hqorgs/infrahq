import { response, route } from '@stacksjs/router'
import { getDeploymentHubSnapshot } from '../../app/Services/DeploymentEngineService'
import { getForgeInventory } from '../../app/Services/ForgeServerService'
import {
  clearLiveFleetCache,
  computeAdjustedPosture,
  executeGatedPostureRemediation,
  executeGatedResourceAction,
  exportSpendCsv,
  getFleetSnapshot,
} from '../../app/Services/InfraInventoryService'
import { buildSoc2EvidenceBundle, enforceBudgetCircuitBreaker, listHqEcosystemCatalog } from '../../app/Services/ServerlessAndAiService'
import { guard, jsonStatus, readBody, readParam } from '../../app/Support/http'
import {
  getBudgetSettings,
  getCloudCredits,
  getOverrideMap,
  insertAlertRule,
  listAlertRules,
  recordAuditLog,
  saveBudgetSettings,
  saveCloudCredits,
  setOverride,
} from '../../app/Support/state-store'

// --- Fleet, Spend, Budgets, Posture & Compliance ---

route.get('/overview', async (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const snapshot = await getFleetSnapshot({
    teamId: g.ctx.teamId,
    provider: request?.get?.('provider') ?? undefined,
    kind: request?.get?.('kind') ?? undefined,
    region: request?.get?.('region') ?? undefined,
    query: request?.get?.('q') ?? undefined,
    refresh: request?.get?.('refresh') === '1',
  })
  const alertOverrides = getOverrideMap('alert', g.ctx.teamId)
  const postureOverrides = getOverrideMap('posture', g.ctx.teamId)
  const alerts = snapshot.alerts.map(a => ({
    ...a,
    status: (alertOverrides.get(a.id) as 'open' | 'acknowledged' | 'resolved' | undefined) ?? a.status,
  }))
  const { score: postureScore, findings: posture } = computeAdjustedPosture(snapshot.posture, postureOverrides)
  const budget = getBudgetSettings(g.ctx.teamId)
  const deployHub = getDeploymentHubSnapshot(g.ctx.teamId)
  const forge = getForgeInventory(g.ctx.teamId)
  return response.json({
    data: {
      ...snapshot,
      alerts,
      posture,
      budget,
      deployments: deployHub.deployments.slice(0, 10),
      projects: deployHub.projects,
      servers: forge.servers,
      activeFreeze: deployHub.activeFreeze,
      hqConnections: listHqEcosystemCatalog(g.ctx.teamId),
      totals: {
        ...snapshot.totals,
        postureScore,
        openAlerts: alerts.filter(a => a.status === 'open').length,
        projects: deployHub.projects.length,
        deployments: deployHub.deployments.length,
        servers: forge.servers.length,
      },
    },
  })
})

route.get('/resources', async (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const snapshot = await getFleetSnapshot({
    teamId: g.ctx.teamId,
    provider: request?.get?.('provider') ?? undefined,
    kind: request?.get?.('kind') ?? undefined,
    region: request?.get?.('region') ?? undefined,
    query: request?.get?.('q') ?? undefined,
    refresh: request?.get?.('refresh') === '1',
  })
  return response.json({ data: snapshot.resources, total: snapshot.resources.length })
})

route.post('/resources/{id}/action', async (request: any) => {
  const body = readBody(request)
  const action = String(body.action || 'healthcheck')
  if (!['healthcheck', 'snapshot', 'reboot', 'poweroff', 'poweron', 'delete'].includes(action)) {
    return response.json({ ok: false, error: 'Allowed actions: healthcheck, snapshot, reboot, poweroff, poweron, delete' }, 400)
  }
  const g = guard(request, action === 'healthcheck' ? 'inventory.view' : 'resources.operate')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const res = await executeGatedResourceAction(
    id,
    action as 'healthcheck' | 'snapshot' | 'reboot' | 'poweroff' | 'poweron' | 'delete',
    g.ctx,
    { confirmName: body.confirmName ? String(body.confirmName) : undefined },
  )
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error }, res.status)
  return response.json(res)
})

route.get('/spend', async (request: any) => {
  const g = guard(request, 'spend.view')
  if (g.denied)
    return g.denied
  const snapshot = await getFleetSnapshot({ teamId: g.ctx.teamId })
  const budget = getBudgetSettings(g.ctx.teamId)
  const breaker = enforceBudgetCircuitBreaker(snapshot.totals.projectedSpendCents, g.ctx.teamId)
  return response.json({
    data: {
      mtdSpendCents: snapshot.totals.mtdSpendCents,
      projectedSpendCents: snapshot.totals.projectedSpendCents,
      grossMtdSpendCents: snapshot.totals.grossMtdSpendCents,
      grossProjectedSpendCents: snapshot.totals.grossProjectedSpendCents,
      creditAppliedMtdCents: snapshot.totals.creditAppliedMtdCents,
      creditAppliedProjectedCents: snapshot.totals.creditAppliedProjectedCents,
      potentialSavingsCents: snapshot.totals.potentialSavingsCents,
      budget,
      credits: getCloudCredits(g.ctx.teamId),
      circuitBreaker: breaker,
      byProvider: snapshot.byProvider,
      services: snapshot.spend,
      daily: snapshot.dailySpend,
    },
  })
})

route.get('/credits', (request: any) => {
  const g = guard(request, 'spend.view')
  if (g.denied)
    return g.denied
  return response.json({ data: getCloudCredits(g.ctx.teamId) })
})

route.post('/credits', (request: any) => {
  const g = guard(request, 'alerts.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const next = saveCloudCredits({
    aws: body.aws,
    gcp: body.gcp,
    hetzner: body.hetzner,
  }, g.ctx.teamId)
  clearLiveFleetCache()
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'credits.updated',
    targetType: 'credits',
    targetId: g.ctx.teamId,
    metadata: { ...next },
  })
  return response.json({ ok: true, data: next })
})

route.get('/budgets', (request: any) => {
  const g = guard(request, 'spend.view')
  if (g.denied)
    return g.denied
  return response.json({ data: getBudgetSettings(g.ctx.teamId) })
})

route.post('/budgets', (request: any) => {
  const g = guard(request, 'alerts.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const cur = getBudgetSettings(g.ctx.teamId)
  const next = saveBudgetSettings({
    monthlyBudgetUsd: Number(body.monthlyBudgetUsd ?? cur.monthlyBudgetUsd),
    budgetAlertPct: Number(body.budgetAlertPct ?? cur.budgetAlertPct),
    hardCapEnabled: body.hardCapEnabled !== undefined ? Boolean(body.hardCapEnabled) : cur.hardCapEnabled,
    autoHibernateOnCap: body.autoHibernateOnCap !== undefined ? Boolean(body.autoHibernateOnCap) : cur.autoHibernateOnCap,
    currency: body.currency === 'EUR' || body.currency === 'GBP' || body.currency === 'USD' ? body.currency : cur.currency,
  }, g.ctx.teamId)
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'budget.updated',
    targetType: 'budget',
    targetId: g.ctx.teamId,
    metadata: { ...next },
  })
  return response.json({ ok: true, data: next })
})

route.get('/export/spend.csv', async (request: any) => {
  const g = guard(request, 'spend.view')
  if (g.denied)
    return g.denied
  const snapshot = await getFleetSnapshot({ teamId: g.ctx.teamId })
  return new Response(exportSpendCsv(snapshot), {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="infrahq-monthly-spend.csv"',
    },
  })
})

route.get('/posture', async (request: any) => {
  const g = guard(request, 'posture.view')
  if (g.denied)
    return g.denied
  const snapshot = await getFleetSnapshot({ teamId: g.ctx.teamId })
  const overrides = getOverrideMap('posture', g.ctx.teamId)
  const { score, findings } = computeAdjustedPosture(snapshot.posture, overrides)
  return response.json({ data: { score, findings, orphanedResources: snapshot.orphanedResources || [] } })
})

route.post('/posture/{id}/remediate', async (request: any) => {
  const g = guard(request, 'incidents.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const res = await executeGatedPostureRemediation(id, g.ctx, {
    execute: Boolean(body.execute),
    expectedCommand: body.expectedCommand === undefined ? undefined : String(body.expectedCommand),
  })
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error }, res.status)
  if (!res.dryRun)
    setOverride('posture', id, 'fixed', g.ctx.teamId)
  return response.json(res)
})

route.post('/posture/{id}/status', async (request: any) => {
  const g = guard(request, 'incidents.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const status = String(body.status || 'fixed') as 'open' | 'fixed' | 'muted'
  if (!['open', 'fixed', 'muted'].includes(status)) {
    return response.json({ ok: false, error: 'Invalid status' }, 400)
  }
  setOverride('posture', id, status, g.ctx.teamId)
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'posture.status_changed',
    targetType: 'posture_finding',
    targetId: id,
    metadata: { status },
  })
  const snapshot = await getFleetSnapshot({ teamId: g.ctx.teamId })
  const overrides = getOverrideMap('posture', g.ctx.teamId)
  const { score } = computeAdjustedPosture(snapshot.posture, overrides)
  return response.json({ ok: true, id, status, score })
})

route.get('/export/posture.json', async (request: any) => {
  const g = guard(request, 'posture.view')
  if (g.denied)
    return g.denied
  const snapshot = await getFleetSnapshot({ teamId: g.ctx.teamId })
  const overrides = getOverrideMap('posture', g.ctx.teamId)
  const { score, findings } = computeAdjustedPosture(snapshot.posture, overrides)
  return new Response(JSON.stringify({
    exportedAt: new Date().toISOString(),
    service: 'InfraHQ',
    teamId: g.ctx.teamId,
    score,
    findings,
  }, null, 2), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment; filename="infrahq-posture-audit.json"',
    },
  })
})

route.get('/export/compliance.json', async (request: any) => {
  const g = guard(request, 'audit.view')
  if (g.denied)
    return g.denied
  const snapshot = await getFleetSnapshot({ teamId: g.ctx.teamId })
  const overrides = getOverrideMap('posture', g.ctx.teamId)
  const { score, findings } = computeAdjustedPosture(snapshot.posture, overrides)
  const bundle = buildSoc2EvidenceBundle(score, findings, g.ctx.teamId)
  return new Response(JSON.stringify(bundle, null, 2), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment; filename="infrahq-soc2-evidence-bundle.json"',
    },
  })
})

route.get('/alerts', async (request: any) => {
  const g = guard(request, 'alerts.view')
  if (g.denied)
    return g.denied
  const snapshot = await getFleetSnapshot({ teamId: g.ctx.teamId })
  const overrides = getOverrideMap('alert', g.ctx.teamId)
  const alerts = snapshot.alerts.map(a => ({
    ...a,
    status: (overrides.get(a.id) as 'open' | 'acknowledged' | 'resolved' | undefined) ?? a.status,
  }))
  return response.json({ data: alerts, rules: listAlertRules(g.ctx.teamId) })
})

route.post('/alert-rules', (request: any) => {
  const g = guard(request, 'alerts.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const rule = {
    id: `rule-${Date.now().toString(36)}`,
    teamId: g.ctx.teamId,
    name: String(body.name || 'Custom Threshold Alert').trim(),
    provider: String(body.provider || 'all'),
    metric: String(body.metric || 'cpu_pct'),
    operator: (['gt', 'lt', 'gte', 'lte'].includes(String(body.operator)) ? String(body.operator) : 'gt') as 'gt' | 'lt' | 'gte' | 'lte',
    threshold: Number(body.threshold ?? 85),
    windowMinutes: Math.max(1, Number(body.windowMinutes ?? 5)),
    enabled: body.enabled !== false,
    createdAt: new Date().toISOString(),
  }
  insertAlertRule(rule)
  return response.json({ ok: true, data: rule }, 201)
})

route.post('/alerts/{id}/ack', (request: any) => {
  const g = guard(request, 'incidents.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id') || 'inc-101'
  setOverride('alert', id, 'acknowledged', g.ctx.teamId)
  recordAuditLog({ teamId: g.ctx.teamId, actor: g.ctx.actorEmail, role: g.ctx.role, action: 'alert.acknowledged', targetType: 'incident', targetId: id, metadata: {} })
  return response.json({ ok: true, id, status: 'acknowledged' })
})

route.post('/alerts/{id}/resolve', (request: any) => {
  const g = guard(request, 'incidents.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id') || 'inc-101'
  setOverride('alert', id, 'resolved', g.ctx.teamId)
  recordAuditLog({ teamId: g.ctx.teamId, actor: g.ctx.actorEmail, role: g.ctx.role, action: 'alert.resolved', targetType: 'incident', targetId: id, metadata: {} })
  return response.json({ ok: true, id, status: 'resolved' })
})
