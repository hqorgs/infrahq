import type { SupportedCurrency } from '../app/Billing/limits'
import type { HqServiceSlug, ProviderType, StoredAccountRecord, WebhookChannelRecord } from '../app/Support/state-store'
import { response, route } from '@stacksjs/router'
import { INFRA_PLAN_LIST } from '../app/Billing/limits'
import { getTeamJobsOverview } from '../app/Jobs/JobDispatcher'
import { computePgTuneConfig } from '../app/Services/CloudRuntimeEngineService'
import { setCloudEnvironmentPower } from '../app/Services/Compat/CloudCompatService'
import { exchangeWorkloadToken, getOidcTrust, oidcAudience, setOidcTrust } from '../app/Services/OidcTrustService'
import { runServerCommand } from '../app/Services/ServerCommandService'
import { applyVaporManifestYaml } from '../app/Services/Compat/VaporCompatService'
import { listEnvoyerProjects, triggerEnvoyerZeroDowntimeDeploy } from '../app/Services/EnvoyerDeploymentService'
import { scanPayloadForSecretLeaks } from '../app/Services/EnterpriseSecurityService'
import { analyzeCrossCloudArbitrage } from '../app/Services/ReliabilityFinOpsMoatService'
import { clusterLogPatterns, diffEnvironmentsSideBySide, evaluatePolicyAdmission } from '../app/Services/DevDatabaseAndAiService'
import { executeGuardedStudioQuery } from '../app/Services/DatabaseStudioService'
import { estimateRegionCarbonFootprint, planCompetitorMigration, SELF_HOSTED_MARKETPLACE_BLUEPRINTS } from '../app/Services/EnterpriseAndEcosystemService'
import { issueApiToken, revokeToken } from '../app/Services/ApiTokenService'
import { provisionSingleHqService } from '../app/Services/HqProvisioningService'
import { trackOwnUsageEvent } from '../app/Services/SelfTelemetryService'
import {
  enforceWorkspaceQuota,
  getWorkspaceBillingSnapshot,
  handleStripeWebhookEvent,
  startPlanChange,
} from '../app/Services/BillingService'
import {
  compareLaravelCloudMonthlyBill,
  compareVercelMonthlyBill,
  convertCompetitorConfig,
} from '../app/Services/ConfigConverterService'
import {
  bulkImportDotEnvSecrets,
  captureFormSubmission,
  compileEdgeRulesForTarget,
  createDeployFreeze,
  createEdgeRule,
  createOrUpdatePrPreview,
  createProject,
  diffProjectSecretsParity,
  endDeployFreeze,
  exportProjectDotEnv,
  getDeploymentHubSnapshot,
  getSecretHistory,
  listPendingDeployApprovals,
  removeProjectSecret,
  requestDeployApproval,
  resolveDeployApproval,
  rollbackDeployment,
  rollbackSecretVersion,
  setProjectSecret,
  teardownPrPreview,
  testEdgeRuleMatch,
  triggerDeployment,
  updateEnvironmentRuntime,
} from '../app/Services/DeploymentEngineService'
import {
  attachSiteToServer,
  configureServerFirewall,
  createCronJobWithHeartbeat,
  createOrUpdateDaemon,
  getForgeInventory,
  provisionManagedDatabase,
  provisionPantryFrameworkStack,
  provisionServer,
  recordBackupRequest,
  validateCloudAccountCredentials,
} from '../app/Services/ForgeServerService'
import {
  generatePantryAtomicDeployScript,
  generatePantryDepsYaml,
  generatePantrySiteWebConfig,
  getPantryStackProfile,
  listPantryStackProfiles,
  PANTRY_STACK_PROFILES,
  type OptimizedFramework,
} from '../app/Services/PantryStackOptimizerService'
import { receiveGitWebhook } from '../app/Services/GitWebhookService'
import { getPreviewAllowedIps, setPreviewAllowedIps } from '../app/Services/PreviewAuthService'
import { processInboundHqWebhook } from '../app/Services/HqFederationClient'
import {
  buildServiceTopologyGraph,
  clearLiveFleetCache,
  compareDatadogMonthlyBill,
  compareMultiCloudCost,
  executeGatedPostureRemediation,
  executeGatedResourceAction,
  exportSpendCsv,
  getFleetSnapshot,
  getLocalCloudDiscoveryStatus,
} from '../app/Services/InfraInventoryService'
import { enrollServerInPrivateMesh } from '../app/Services/MeshNetworkService'
import {
  buildCommsHqDnsRecords,
  buildSoc2EvidenceBundle,
  connectHqService,
  diagnoseDeploymentById,
  enforceBudgetCircuitBreaker,
  listHqEcosystemCatalog,
  previewTsCloudPlanDiff,
} from '../app/Services/ServerlessAndAiService'
import { issueSshCertificate } from '../app/Services/SshCertificateService'
import { enforceSovereignRegion } from '../app/Services/MigrationAndSecurityGateService'
import { createEncryptedWebhookChannel, testWebhookChannel } from '../app/Services/WebhookService'
import { encryptSecretJson, generateId, generateOpaqueToken, hashApiToken } from '../app/Support/crypto'
import { getRealtimeChannelHistory, subscribeRealtimeChannel } from '../app/Support/realtime-bus'
import {
  createTeamInvite,
  createTeamRecord,
  deleteStoredAccount,
  findCronByHeartbeatToken,
  findProjectByDeployHook,
  getBudgetSettings,
  getCloudCredits,
  getDeployment,
  getEnvironment,
  getOverrideMap,
  insertAlertRule,
  insertStoredAccount,
  listAlertRules,
  listApiTokens,
  listAuditLogs,
  listCronHeartbeats,
  listDeployments,
  listEdgeRules,
  listEnvSecrets,
  listFormSubmissions,
  getServer,
  listManagedDatabases,
  listMeshPeers,
  listProjects,
  listServers,
  listStoredAccounts,
  listTeamInvites,
  listTeamMembers,
  listWebhookDeliveries,
  listWebhooks,
  normalizeTeamSlug,
  recordAuditLog,
  recordCronHeartbeat,
  registerPushToken,
  removeTeamMember,
  revokeTeamInvite,
  saveBudgetSettings,
  saveCloudCredits,
  setOverride,
  teamSlugExists,
  updateProjectAddons,
  updateStoredAccount,
  updateTeamMemberRole,
  verifyAuditLogChain,
} from '../app/Support/state-store'
import {
  type AuthContext,
  authorizeRequest,
  canIssueTokenWith,
  type InfraPermission,
  listTeamsVisibleTo,
  readRequestHeader,
  ROLE_RANK,
  roleCan,
} from '../app/Support/team-permissions'

function readBody(request: any): Record<string, any> {
  if (typeof request?.all === 'function')
    return request.all() as Record<string, any>
  if (request?.jsonBody && typeof request.jsonBody === 'object')
    return request.jsonBody as Record<string, any>
  return {}
}

async function readRawBody(request: any): Promise<string> {
  if (typeof request?.rawBody === 'string')
    return request.rawBody
  if (typeof request?.text === 'function') {
    try {
      return await request.text()
    }
    catch {
      // fall back to serialized body
    }
  }
  return JSON.stringify(readBody(request))
}

function readParam(request: any, key: string): string {
  return decodeURIComponent(String(request?.param?.(key) || request?.params?.[key] || ''))
}

function jsonStatus(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function guard(request: any, permission: InfraPermission) {
  const auth = authorizeRequest(request, permission)
  if (!auth.ok) {
    return { denied: jsonStatus({ ok: false, error: auth.error }, auth.status) }
  }
  return { ctx: auth.ctx }
}

/** Tells the browser to ask for the authenticator code and try again. */
function stepUpNeeded(): Response {
  return jsonStatus({ ok: false, stepUpRequired: true, error: 'Confirm it is you with your authenticator code first.' }, 403)
}

function computeAdjustedPosture(
  findings: Array<{ id: string, severity: string, [k: string]: any }>,
  overrides: Map<string, string>,
) {
  const mapped = findings.map(p => ({
    ...p,
    status: (overrides.get(p.id) as 'open' | 'fixed' | 'muted' | undefined) ?? 'open',
  }))
  const active = mapped.filter(f => f.status === 'open')
  const crit = active.filter(f => f.severity === 'critical').length
  const high = active.filter(f => f.severity === 'high').length
  const score = Math.max(0, 100 - crit * 14 - high * 8 - active.length * 2)
  return { score, findings: mapped }
}

// --- Public Health, Plans, Calculators, OpenAPI & LLMs ---

route.get('/health', () => response.json({
  ok: true,
  service: 'infrahq',
  version: '1.0.0-rc.4',
  storage: 'sqlite-wal',
  capabilities: ['byoc-forge', 'git-previews', 'vapor-serverless', 'finops-guardrails', 'soc2-posture', 'hq-suite', 'mcp'],
}))

route.get('/plans', () => response.json({ data: INFRA_PLAN_LIST }))

route.post('/tools/cost-compare', (request: any) => {
  const body = readBody(request)
  return response.json({
    data: compareMultiCloudCost({
      vcpus: Number(body.vcpus ?? 4),
      memoryGb: Number(body.memoryGb ?? 16),
      diskGb: Number(body.diskGb ?? 160),
      egressTb: Number(body.egressTb ?? 2),
    }),
  })
})

route.post('/tools/datadog-compare', (request: any) => {
  const body = readBody(request)
  return response.json({
    data: compareDatadogMonthlyBill({
      hosts: Number(body.hosts ?? 15),
      containers: Number(body.containers ?? 80),
      logGb: Number(body.logGb ?? 100),
    }),
  })
})

route.post('/tools/vercel-compare', (request: any) => {
  const body = readBody(request)
  return response.json({
    data: compareVercelMonthlyBill({
      seats: Number(body.seats ?? 6),
      bandwidthTb: Number(body.bandwidthTb ?? 4),
      functionGbHours: Number(body.functionGbHours ?? 1500),
      previewProtection: Boolean(body.previewProtection),
    }),
  })
})

route.get('/stacks/profiles', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const profiles = listPantryStackProfiles().map(p => ({
    ...p,
    depsYaml: generatePantryDepsYaml({ framework: p.framework }),
    sampleDeployScript: generatePantryAtomicDeployScript({
      framework: p.framework,
      domain: `${p.framework}.example.com`,
      rootPath: `/srv/sites/${p.framework}.example.com/current`,
      commitSha: 'main',
    }),
    sampleWebConfig: generatePantrySiteWebConfig({
      framework: p.framework,
      domain: `${p.framework}.example.com`,
      rootPath: `/srv/sites/${p.framework}.example.com/current`,
      loopbackPort: p.defaultPort,
    }),
  }))
  return response.json({ ok: true, manager: 'pantry', data: profiles })
})

route.post('/stacks/deps-yaml', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const fw = String(body.framework || 'laravel')
  const framework: OptimizedFramework = (fw in PANTRY_STACK_PROFILES ? fw : 'laravel') as OptimizedFramework
  const profile = getPantryStackProfile(framework)
  const depsYaml = generatePantryDepsYaml({
    framework,
    domain: body.domain ? String(body.domain) : undefined,
    runtimeVersion: body.runtimeVersion ? String(body.runtimeVersion) : undefined,
    database: body.database as any,
    cache: body.cache as any,
    proxy: body.proxy as any,
    includeSearch: Boolean(body.includeSearch),
    includeMailpit: Boolean(body.includeMailpit),
    enableOctane: Boolean(body.enableOctane),
    enableReverb: Boolean(body.enableReverb),
    enableWooCommerce: Boolean(body.enableWooCommerce),
    enableSidekiq: Boolean(body.enableSidekiq),
  })
  return response.json({ ok: true, framework, profile, depsYaml })
})

route.post('/stacks/provision', (request: any) => {
  const g = guard(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const fw = String(body.framework || 'laravel')
  const framework: OptimizedFramework = (fw in PANTRY_STACK_PROFILES ? fw : 'laravel') as OptimizedFramework
  const result = provisionPantryFrameworkStack({
    framework,
    name: String(body.name || `${framework}-prod`),
    domain: String(body.domain || `${framework}.infrahq.app`),
    provider: (body.provider || 'hetzner') as any,
    region: body.region ? String(body.region) : undefined,
    vcpus: body.vcpus ? Number(body.vcpus) : undefined,
    memoryGb: body.memoryGb ? Number(body.memoryGb) : undefined,
    enableOctane: Boolean(body.enableOctane),
    enableReverb: Boolean(body.enableReverb),
    enableWooCommerce: Boolean(body.enableWooCommerce),
    enableSidekiq: Boolean(body.enableSidekiq),
  }, g.ctx)
  return response.json({ ok: true, data: result })
})

route.post('/tools/laravel-cloud-compare', (request: any) => {
  const body = readBody(request)
  return response.json({
    data: compareLaravelCloudMonthlyBill({
      environments: Number(body.environments ?? 3),
      vcpusPerEnv: Number(body.vcpusPerEnv ?? 2),
      egressTb: Number(body.egressTb ?? 2),
      managedDbGb: Number(body.managedDbGb ?? 100),
    }),
  })
})

route.post('/tools/convert-config', (request: any) => {
  const body = readBody(request)
  const format = String(body.format || 'vercel') as 'vercel' | 'netlify' | 'vapor' | 'fly' | 'render'
  if (!['vercel', 'netlify', 'vapor', 'fly', 'render'].includes(format)) {
    return response.json({ ok: false, error: 'Unsupported format. Use vercel, netlify, vapor, fly, or render.' }, 400)
  }
  return response.json({
    ok: true,
    data: convertCompetitorConfig(format, String(body.content || '')),
  })
})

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

// --- Cloud Accounts, Webhooks, Tokens & Audit Trail ---

route.get('/accounts', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({
    data: listStoredAccounts(g.ctx.teamId).map(acc => ({
      id: acc.id,
      provider: acc.provider,
      label: acc.label,
      region: acc.region,
      allowWriteActions: acc.allowWriteActions,
      status: acc.status,
      lastSyncedAt: acc.lastSyncedAt,
      createdAt: acc.createdAt,
    })),
    localDetected: getLocalCloudDiscoveryStatus(g.ctx.teamId),
    credits: getCloudCredits(g.ctx.teamId),
  })
})

route.post('/accounts', (request: any) => {
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const quota = enforceWorkspaceQuota(g.ctx.teamId, 'cloudAccounts')
  if (!quota.allowed)
    return response.json({ ok: false, error: quota.error, upgradeUrl: quota.upgradeUrl }, 402)

  const body = readBody(request)
  const provider = String(body.provider || 'hetzner') as ProviderType
  const label = String(body.label || body.name || `${provider}-account`).trim()
  const region = String(body.region || (provider === 'hetzner' ? 'fsn1' : provider === 'gcp' ? 'us-central1' : 'us-east-1'))
  const rawCredential = String(body.credential || '').trim()
  const credCheck = validateCloudAccountCredentials(provider, rawCredential)
  if (!credCheck.ok)
    return response.json({ ok: false, error: credCheck.error }, 400)

  const encryptedCreds = encryptSecretJson({
    provider,
    credentialType: credCheck.credentialType,
    credential: rawCredential,
  })
  const account: StoredAccountRecord = {
    id: generateId(`acc-${provider}`),
    teamId: g.ctx.teamId,
    provider,
    label,
    region,
    allowWriteActions: Boolean(body.allowWriteActions ?? body.writeEnabled),
    encryptedCreds,
    status: 'connected',
    createdAt: new Date().toISOString(),
  }
  insertStoredAccount(account)
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'account.connected',
    targetType: 'cloud_account',
    targetId: account.id,
    metadata: { provider: account.provider, label: account.label, credentialType: credCheck.credentialType, allowWriteActions: account.allowWriteActions },
  })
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
}).rateLimit(20, 'minute')

route.patch('/accounts/{id}', (request: any) => {
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const updated = updateStoredAccount(id, g.ctx.teamId, {
    allowWriteActions: body.allowWriteActions !== undefined ? Boolean(body.allowWriteActions) : undefined,
    status: body.status,
  })
  if (!updated)
    return response.json({ ok: false, error: 'Account not found' }, 404)
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'account.updated',
    targetType: 'cloud_account',
    targetId: id,
    metadata: { allowWriteActions: body.allowWriteActions },
  })
  return response.json({ ok: true, id })
})

route.delete('/accounts/{id}', (request: any) => {
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const deleted = deleteStoredAccount(id, g.ctx.teamId)
  if (!deleted)
    return response.json({ ok: false, error: 'Account not found' }, 404)
  recordAuditLog({ teamId: g.ctx.teamId, actor: g.ctx.actorEmail, role: g.ctx.role, action: 'account.deleted', targetType: 'cloud_account', targetId: id, metadata: {} })
  return response.json({ ok: true, id })
})

route.get('/webhooks', (request: any) => {
  const g = guard(request, 'alerts.view')
  if (g.denied)
    return g.denied
  return response.json({
    data: listWebhooks(g.ctx.teamId).map(wh => ({
      id: wh.id,
      teamId: wh.teamId,
      channel: wh.channel,
      label: wh.label,
      targetMasked: wh.targetMasked,
      events: wh.events,
      lastTestedAt: wh.lastTestedAt,
      lastStatus: wh.lastStatus,
    })),
    deliveries: listWebhookDeliveries(g.ctx.teamId, 20),
  })
})

route.post('/webhooks', (request: any) => {
  const g = guard(request, 'alerts.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const created = createEncryptedWebhookChannel({
    channel: String(body.channel || 'slack') as WebhookChannelRecord['channel'],
    label: body.label ? String(body.label) : undefined,
    url: String(body.url || ''),
    events: Array.isArray(body.events) ? body.events.map(String) : undefined,
  }, g.ctx)
  if (!created.ok)
    return response.json({ ok: false, error: created.error }, 400)
  return response.json({ ok: true, data: created.data, signingSecret: created.signingSecret }, 201)
})

route.post('/webhooks/{id}/test', async (request: any) => {
  const g = guard(request, 'alerts.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const result = await testWebhookChannel(id, g.ctx)
  if (!result.ok)
    return jsonStatus({ ok: false, error: result.error }, result.status)
  return response.json({ ok: true, id, deliveredAt: result.delivery.deliveredAt, delivery: result.delivery })
})

route.get('/tokens', (request: any) => {
  const g = guard(request, 'keys.manage')
  if (g.denied)
    return g.denied
  return response.json({ data: listApiTokens(g.ctx.teamId) })
})

route.post('/tokens', (request: any) => {
  const g = guard(request, 'keys.manage')
  if (g.denied)
    return g.denied
  if (g.ctx.stepUpRequired)
    return stepUpNeeded()
  const body = readBody(request)
  const list = (value: unknown) => Array.isArray(value) ? value.map(String) : undefined
  const issued = issueApiToken(g.ctx, {
    label: body.label ? String(body.label) : undefined,
    role: body.role ? String(body.role) : undefined,
    scopes: list(body.scopes),
    allowedProjects: list(body.allowedProjects),
    allowedCidrs: list(body.allowedCidrs),
    expiryDays: body.expiryDays === undefined ? undefined : Number(body.expiryDays),
  })
  return issued.ok ? response.json(issued, 201) : jsonStatus(issued, issued.status)
}).rateLimit(20, 'minute')

route.delete('/tokens/{id}', (request: any) => {
  const g = guard(request, 'keys.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  if (!revokeToken(g.ctx, id))
    return response.json({ ok: false, error: 'Token not found' }, 404)
  return response.json({ ok: true, id })
})

route.get('/audit', (request: any) => {
  const g = guard(request, 'audit.view')
  if (g.denied)
    return g.denied
  return response.json({
    data: listAuditLogs(g.ctx.teamId, 100),
    chain: verifyAuditLogChain(g.ctx.teamId),
  })
})

route.get('/audit/verify', (request: any) => {
  const g = guard(request, 'audit.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: verifyAuditLogChain(g.ctx.teamId) })
})

// --- Forge BYOC Servers, Sites, Daemons, Crons, Databases & Backups ---

route.get('/forge', (request: any) => {
  const g = guard(request, 'servers.view')
  if (g.denied)
    return g.denied
  return response.json({ data: getForgeInventory(g.ctx.teamId) })
})

route.post('/servers', (request: any) => {
  const g = guard(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const quota = enforceWorkspaceQuota(g.ctx.teamId, 'servers')
  if (!quota.allowed)
    return response.json({ ok: false, error: quota.error, upgradeUrl: quota.upgradeUrl }, 402)
  const body = readBody(request)
  if (!body.name)
    return response.json({ ok: false, error: 'Server name is required' }, 400)
  const targetRegion = String(body.region || 'fsn1')
  const sovCheck = enforceSovereignRegion(g.ctx.teamId, targetRegion)
  if (!sovCheck.allowed)
    return response.json({ ok: false, error: sovCheck.error }, 403)
  const result = provisionServer({
    name: String(body.name),
    provider: (body.provider || 'hetzner') as ProviderType,
    region: String(body.region || 'fsn1'),
    instanceType: body.instanceType ? String(body.instanceType) : undefined,
    vcpus: body.vcpus !== undefined ? Number(body.vcpus) : undefined,
    memoryGb: body.memoryGb !== undefined ? Number(body.memoryGb) : undefined,
    diskGb: body.diskGb !== undefined ? Number(body.diskGb) : undefined,
    ipv4: body.ipv4 ? String(body.ipv4) : undefined,
    proxyEngine: body.proxyEngine || 'rpx',
    autoSleepCron: body.autoSleepCron ? String(body.autoSleepCron) : undefined,
  }, g.ctx)
  return response.json({ ok: true, data: result }, 201)
}).rateLimit(15, 'minute')

route.post('/servers/{id}/sites', (request: any) => {
  const g = guard(request, 'servers.operate')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  if (!body.domain)
    return response.json({ ok: false, error: 'Domain is required' }, 400)
  try {
    const result = attachSiteToServer(id, {
      domain: String(body.domain),
      projectId: body.projectId ? String(body.projectId) : undefined,
      proxyEngine: body.proxyEngine,
      sslMode: body.sslMode,
    }, g.ctx)
    return response.json({ ok: true, data: result }, 201)
  }
  catch (err: any) {
    return response.json({ ok: false, error: err?.message || 'Could not attach site' }, 404)
  }
})

route.post('/servers/{id}/daemons', (request: any) => {
  const g = guard(request, 'servers.operate')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  if (!body.name || !body.command)
    return response.json({ ok: false, error: 'Daemon name and command are required' }, 400)
  try {
    const result = createOrUpdateDaemon(id, {
      name: String(body.name),
      command: String(body.command),
      replicas: body.replicas !== undefined ? Number(body.replicas) : undefined,
      memoryHighMb: body.memoryHighMb !== undefined ? Number(body.memoryHighMb) : undefined,
      memoryMaxMb: body.memoryMaxMb !== undefined ? Number(body.memoryMaxMb) : undefined,
    }, g.ctx)
    return response.json({ ok: true, data: result }, 201)
  }
  catch (err: any) {
    return response.json({ ok: false, error: err?.message || 'Could not create daemon' }, 404)
  }
})

route.post('/servers/{id}/firewall', (request: any) => {
  const g = guard(request, 'waf.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const ports = Array.isArray(body.ports) ? body.ports.map(Number) : [22, 80, 443]
  const res = configureServerFirewall(id, ports, g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json(res)
})

route.post('/servers/{id}/command', async (request: any) => {
  const g = guard(request, 'servers.ssh')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const res = await runServerCommand(id, String(body.command || ''), g.ctx)
  return res.ok ? response.json(res) : response.json(res, { status: res.status as 400 })
})

route.post('/crons', (request: any) => {
  const g = guard(request, 'servers.operate')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.name || !body.schedule || !body.command)
    return response.json({ ok: false, error: 'name, schedule, and command are required' }, 400)
  const res = createCronJobWithHeartbeat({
    serverId: body.serverId ? String(body.serverId) : undefined,
    environmentId: body.environmentId ? String(body.environmentId) : undefined,
    name: String(body.name),
    schedule: String(body.schedule),
    command: String(body.command),
    attachStatusHq: body.attachStatusHq !== false,
  }, g.ctx)
  return response.json({ ok: true, data: res }, 201)
})

route.post('/databases', (request: any) => {
  const g = guard(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.name)
    return response.json({ ok: false, error: 'Database name is required' }, 400)
  const db = provisionManagedDatabase({
    name: String(body.name),
    provider: (body.provider || 'hetzner') as ProviderType,
    engine: body.engine || 'postgres',
    version: body.version ? String(body.version) : undefined,
    region: String(body.region || 'fsn1'),
    tier: body.tier ? String(body.tier) : undefined,
    sizeGb: body.sizeGb !== undefined ? Number(body.sizeGb) : undefined,
    parentDbId: body.parentDbId ? String(body.parentDbId) : undefined,
    branchName: body.branchName ? String(body.branchName) : undefined,
  }, g.ctx)
  return response.json({ ok: true, data: db }, 201)
})

route.post('/backups', (request: any) => {
  const g = guard(request, 'backups.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const targetType = body.targetType === 'server' ? 'server' : 'database'
  const target = targetType === 'server'
    ? getServer(String(body.targetId || ''), g.ctx.teamId)
    : listManagedDatabases(g.ctx.teamId).find(db => db.id === body.targetId)
  if (!target)
    return response.json({ ok: false, error: `Name the ${targetType} to back up.` }, 404)
  const snap = recordBackupRequest({ targetType, targetId: target.id, targetName: target.name, destination: body.destination || 'r2' }, g.ctx)
  return response.json({ ok: true, data: snap }, 201)
})

// --- Vercel/Netlify Git Projects, Previews, Deployments, SSE Logs, Secrets, Edge & Freezes ---

route.get('/deployments-hub', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ data: getDeploymentHubSnapshot(g.ctx.teamId) })
})

route.get('/projects', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ data: listProjects(g.ctx.teamId) })
})

route.post('/projects', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const quota = enforceWorkspaceQuota(g.ctx.teamId, 'projects')
  if (!quota.allowed)
    return response.json({ ok: false, error: quota.error, upgradeUrl: quota.upgradeUrl }, 402)
  const body = readBody(request)
  if (!body.name || !body.repoUrl)
    return response.json({ ok: false, error: 'Project name and repoUrl are required' }, 400)
  const created = createProject({
    name: String(body.name),
    slug: body.slug ? String(body.slug) : undefined,
    repoUrl: String(body.repoUrl),
    gitProvider: body.gitProvider || 'github',
    defaultBranch: body.defaultBranch ? String(body.defaultBranch) : undefined,
    framework: body.framework || 'stacks',
    deployTarget: body.deployTarget || 'vps',
    provider: (body.provider || 'hetzner') as ProviderType,
    region: body.region ? String(body.region) : undefined,
    customDomain: body.customDomain ? String(body.customDomain) : undefined,
    hqAddons: Array.isArray(body.hqAddons) ? body.hqAddons.map(String) : undefined,
  }, g.ctx)
  return response.json({ ok: true, data: created }, 201)
}).rateLimit(20, 'minute')

route.patch('/projects/{id}/addons', (request: any) => {
  const g = guard(request, 'integrations.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const addons = Array.isArray(body.addons) ? body.addons.map(String) : []
  if (!updateProjectAddons(id, addons, g.ctx.teamId))
    return response.json({ ok: false, error: 'Project not found' }, 404)
  return response.json({ ok: true, id, addons })
})

route.get('/deployments', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const projectId = request?.get?.('projectId') ?? undefined
  return response.json({ data: listDeployments(g.ctx.teamId, projectId, 50) })
})

route.post('/deployments', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.projectId)
    return response.json({ ok: false, error: 'projectId is required' }, 400)
  const res = triggerDeployment({
    projectId: String(body.projectId),
    environmentId: body.environmentId ? String(body.environmentId) : undefined,
    branch: body.branch ? String(body.branch) : undefined,
    commitSha: body.commitSha ? String(body.commitSha) : undefined,
    commitMessage: body.commitMessage ? String(body.commitMessage) : undefined,
    canaryPct: body.canaryPct !== undefined ? Number(body.canaryPct) : undefined,
    breakGlassReason: body.breakGlassReason ? String(body.breakGlassReason) : undefined,
  }, g.ctx)
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error, freeze: res.freeze, approval: res.approval }, res.status)
  return response.json(res, 201)
})

route.post('/deployments/{id}/rollback', (request: any) => {
  const g = guard(request, 'deployments.rollback')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const res = rollbackDeployment(id, g.ctx, body.reason ? String(body.reason) : undefined)
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error }, res.status)
  return response.json(res)
})

route.get('/deployments/{id}', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const deployment = getDeployment(readParam(request, 'id'), g.ctx.teamId)
  return deployment ? response.json({ data: deployment }) : response.json({ ok: false, error: 'Deployment not found' }, 404)
})

route.get('/deployments/{id}/diagnose', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const diag = diagnoseDeploymentById(id, g.ctx.teamId)
  if (!diag)
    return response.json({ ok: false, error: 'Deployment not found' }, 404)
  return response.json({ ok: true, data: diag })
})

route.get('/deployments/{id}/logs/stream', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const dep = getDeployment(id, g.ctx.teamId)
  if (!dep)
    return response.json({ ok: false, error: 'Deployment not found' }, 404)

  const lastEventId = readRequestHeader(request, 'last-event-id') || undefined
  const encoder = new TextEncoder()
  const channel = `deploy:${dep.id}:logs`
  const terminal = dep.status === 'live' || dep.status === 'failed' || dep.status === 'rolled_back' || dep.status === 'cancelled'

  const stream = new ReadableStream({
    start(controller) {
      const history = getRealtimeChannelHistory(channel, lastEventId)
      if (history.length > 0) {
        for (const msg of history) {
          controller.enqueue(encoder.encode(`id: ${msg.id}\nevent: ${msg.event}\ndata: ${JSON.stringify(msg.data)}\n\n`))
        }
      }
      else {
        dep.buildLogs.forEach((line, i) => {
          controller.enqueue(encoder.encode(`id: ${i + 1}\nevent: log\ndata: ${JSON.stringify({ line, status: dep.status })}\n\n`))
        })
      }

      if (terminal) {
        controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify({ id: dep.id, status: dep.status, durationMs: dep.durationMs })}\n\n`))
        controller.close()
        return
      }

      const unsubscribe = subscribeRealtimeChannel(channel, (msg) => {
        try {
          controller.enqueue(encoder.encode(`id: ${msg.id}\nevent: ${msg.event}\ndata: ${JSON.stringify(msg.data)}\n\n`))
          if (msg.event === 'done') {
            unsubscribe()
            controller.close()
          }
        }
        catch {
          unsubscribe()
        }
      })
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  })
})

route.post('/previews', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.projectId || !body.prNumber)
    return response.json({ ok: false, error: 'projectId and prNumber are required' }, 400)
  const res = createOrUpdatePrPreview({
    projectId: String(body.projectId),
    prNumber: Number(body.prNumber),
    branch: String(body.branch || `pr-${body.prNumber}`),
    commitSha: String(body.commitSha || 'prhead01'),
    commitMessage: body.commitMessage ? String(body.commitMessage) : undefined,
    forkDatabaseId: body.forkDatabaseId ? String(body.forkDatabaseId) : undefined,
  }, g.ctx)
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error }, res.status)
  return response.json(res, 201)
})

route.delete('/previews/{projectId}/{prNumber}', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const projectId = readParam(request, 'projectId')
  const prNumber = Number(readParam(request, 'prNumber'))
  const res = teardownPrPreview(projectId, prNumber, g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json(res)
})

// Signed by the provider, so no session or token is asked for.
route.post('/webhooks/git', async (request: any) => {
  const bitbucket = readRequestHeader(request, 'x-event-key')
  const result = receiveGitWebhook({
    provider: bitbucket ? 'bitbucket' : 'github',
    rawBody: await readRawBody(request),
    proof: readRequestHeader(request, bitbucket ? 'x-hub-signature' : 'x-hub-signature-256'),
    secret: (bitbucket && process.env.BITBUCKET_WEBHOOK_SECRET) || process.env.GITHUB_WEBHOOK_SECRET || '',
    event: bitbucket || readRequestHeader(request, 'x-github-event'),
  })
  return jsonStatus(result, result.status)
}).skipCsrf().rateLimit(120, 'minute')

route.post('/hooks/deploy/{token}', (request: any) => {
  const token = readParam(request, 'token')
  const project = findProjectByDeployHook(token)
  if (!project)
    return response.json({ ok: false, error: 'Invalid deploy hook token' }, 404)
  const res = triggerDeployment({
    projectId: project.id,
    commitMessage: 'Triggered via InfraHQ Deploy Hook',
    trigger: 'hook',
  }, {
    authenticated: true,
    userId: `hook:${project.id}`,
    actorEmail: 'deploy-hook@infrahq.org',
    teamId: project.teamId,
    role: 'operator',
    authMethod: 'api-token',
    scopes: ['*'],
  })
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error }, res.status)
  return response.json(res, 201)
}).skipCsrf().rateLimit(30, 'minute')

route.patch('/environments/{id}', (request: any) => {
  const g = guard(request, 'deployments.promote')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const invalid = Object.entries(ENVIRONMENT_CHOICES).find(([field, choices]) => body[field] !== undefined && !choices.includes(body[field]))
  if (invalid)
    return jsonStatus({ ok: false, error: `${invalid[0]} must be one of ${invalid[1].join(', ')}` }, 422)
  // Whoever deploys must not be able to lift the approval they are waiting for.
  if (body.requireApproval !== undefined && !roleCan(g.ctx.role, 'deployments.approve'))
    return jsonStatus({ ok: false, error: 'Only someone who may approve deployments can change whether they need approval.' }, 403)
  if (!getEnvironment(id, g.ctx.teamId))
    return response.json({ ok: false, error: 'Environment not found' }, 404)
  if (body.allowedIps !== undefined) {
    const allowed = setPreviewAllowedIps(id, g.ctx.teamId, Array.isArray(body.allowedIps) ? body.allowedIps.map(String) : [])
    if (!allowed.ok)
      return jsonStatus(allowed, 422)
  }
  const res = updateEnvironmentRuntime(id, {
    status: body.status,
    scaleMin: body.scaleMin !== undefined ? Number(body.scaleMin) : undefined,
    scaleMax: body.scaleMax !== undefined ? Number(body.scaleMax) : undefined,
    hibernationIdleMinutes: body.hibernationIdleMinutes !== undefined ? Number(body.hibernationIdleMinutes) : undefined,
    protectionMode: body.protectionMode,
    requireApproval: body.requireApproval !== undefined ? Boolean(body.requireApproval) : undefined,
    customDomain: body.customDomain,
  }, g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json({ ...res, allowedIps: getPreviewAllowedIps(id, g.ctx.teamId) })
})

const ENVIRONMENT_CHOICES: Record<string, string[]> = {
  status: ['active', 'hibernating', 'maintenance', 'stopped'],
  protectionMode: ['none', 'password', 'team-sso', 'ip-allowlist'],
}

route.get('/projects/{id}/secrets', (request: any) => {
  const g = guard(request, 'secrets.view')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const secrets = listEnvSecrets(id, g.ctx.teamId).map(s => ({
    id: s.id,
    teamId: s.teamId,
    projectId: s.projectId,
    scope: s.scope,
    key: s.key,
    maskedValue: s.maskedValue,
    version: s.version,
    updatedBy: s.updatedBy,
    updatedAt: s.updatedAt,
  }))
  return response.json({ data: secrets, parity: diffProjectSecretsParity(id, g.ctx.teamId) })
})

route.post('/projects/{id}/secrets', (request: any) => {
  const g = guard(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const res = setProjectSecret(id, body.scope || 'production', String(body.key || ''), String(body.value || ''), g.ctx)
  if (!res.ok)
    return response.json(res, 400)
  return response.json(res, 201)
})

route.delete('/projects/{id}/secrets/{scope}/{key}', (request: any) => {
  const g = guard(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const scope = readParam(request, 'scope') as 'production' | 'staging' | 'preview' | 'shared'
  const key = readParam(request, 'key')
  if (!removeProjectSecret(id, scope, key, g.ctx))
    return response.json({ ok: false, error: 'Secret not found' }, 404)
  return response.json({ ok: true })
})

route.get('/projects/{id}/secrets/env', (request: any) => {
  const g = guard(request, 'secrets.export')
  if (g.denied)
    return g.denied
  if (readRequestHeader(request, 'x-infrahq-confirm-export') !== '1' && request?.get?.('confirm') !== '1') {
    return response.json({ ok: false, error: 'Plaintext .env export requires explicit confirmation header X-InfraHQ-Confirm-Export: 1' }, 400)
  }
  const id = readParam(request, 'id')
  const scope = (request?.get?.('scope') || 'production') as 'production' | 'staging' | 'preview'
  return new Response(exportProjectDotEnv(id, scope, g.ctx), {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}).rateLimit(10, 'minute')

route.post('/projects/{id}/secrets/import', (request: any) => {
  const g = guard(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const scope = (body.scope || 'production') as 'production' | 'staging' | 'preview' | 'shared'
  const res = bulkImportDotEnvSecrets(id, scope, String(body.dotenv || ''), g.ctx)
  return response.json({ ok: true, data: res }, 201)
})

route.get('/projects/{id}/secrets/{scope}/{key}/versions', (request: any) => {
  const g = guard(request, 'secrets.view')
  if (g.denied)
    return g.denied
  return response.json({ data: getSecretHistory(readParam(request, 'id'), readParam(request, 'scope'), readParam(request, 'key'), g.ctx.teamId) })
})

route.post('/projects/{id}/secrets/{scope}/{key}/rollback', (request: any) => {
  const g = guard(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const version = Number(body.version || 0)
  if (!Number.isInteger(version) || version < 1)
    return response.json({ ok: false, error: 'Valid target version integer is required' }, 400)
  const ok = rollbackSecretVersion(
    readParam(request, 'id'),
    readParam(request, 'scope') as 'production' | 'staging' | 'preview' | 'shared',
    readParam(request, 'key'),
    version,
    g.ctx,
  )
  if (!ok)
    return response.json({ ok: false, error: 'Secret version not found' }, 404)
  return response.json({ ok: true })
})

route.get('/projects/{id}/edge-rules', (request: any) => {
  const g = guard(request, 'domains.view')
  if (g.denied)
    return g.denied
  return response.json({ data: listEdgeRules(readParam(request, 'id'), g.ctx.teamId) })
})

route.post('/projects/{id}/edge-rules', (request: any) => {
  const g = guard(request, 'waf.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const rule = createEdgeRule(readParam(request, 'id'), {
    kind: body.kind || 'redirect',
    sourcePattern: String(body.sourcePattern || '/old'),
    target: String(body.target || '/new'),
    statusCode: body.statusCode !== undefined ? Number(body.statusCode) : undefined,
    config: body.config,
  }, g.ctx)
  return response.json({ ok: true, data: rule }, 201)
})

route.get('/projects/{id}/edge-rules/compile', (request: any) => {
  const g = guard(request, 'domains.view')
  if (g.denied)
    return g.denied
  const target = (request?.get?.('target') || 'rpx') as 'rpx' | 'cloudflare' | 'cloudfront'
  return response.json({ ok: true, data: compileEdgeRulesForTarget(readParam(request, 'id'), g.ctx.teamId, target) })
})

route.post('/projects/{id}/edge-rules/test', (request: any) => {
  const g = guard(request, 'domains.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  return response.json({ ok: true, data: testEdgeRuleMatch(readParam(request, 'id'), g.ctx.teamId, String(body.path || '/')) })
})

route.post('/projects/{id}/forms/{formName}', (request: any) => {
  const id = readParam(request, 'id')
  const formName = readParam(request, 'formName')
  const res = captureFormSubmission(id, formName, readBody(request))
  return jsonStatus(res, res.status)
}).skipCsrf().rateLimit(30, 'minute')

route.get('/projects/{id}/forms', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ data: listFormSubmissions(readParam(request, 'id'), g.ctx.teamId) })
})

route.get('/freezes', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ data: getDeploymentHubSnapshot(g.ctx.teamId).freezes })
})

route.post('/freezes', (request: any) => {
  const g = guard(request, 'deployments.freeze')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const endsAt = String(body.endsAt || new Date(Date.now() + 24 * 3_600_000).toISOString())
  const freeze = createDeployFreeze({
    projectId: body.projectId ? String(body.projectId) : undefined,
    reason: String(body.reason || 'Scheduled production deploy freeze'),
    startsAt: body.startsAt ? String(body.startsAt) : undefined,
    endsAt,
    allowOwnerOverride: body.allowOwnerOverride !== false,
  }, g.ctx)
  return response.json({ ok: true, data: freeze }, 201)
})

route.delete('/freezes/{id}', (request: any) => {
  const g = guard(request, 'deployments.freeze')
  if (g.denied)
    return g.denied
  if (!endDeployFreeze(readParam(request, 'id'), g.ctx))
    return response.json({ ok: false, error: 'Deploy freeze not found' }, 404)
  return response.json({ ok: true })
})

// --- Vapor / Cloud Plan Diff & HQ Suite Federation ---

route.post('/plan-diff', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const diff = previewTsCloudPlanDiff({
    environment: String(body.environment || 'production'),
    mode: body.mode === 'serverless' ? 'serverless' : 'server',
    provider: (body.provider === 'aws' || body.provider === 'gcp' ? body.provider : 'hetzner'),
    region: String(body.region || 'fsn1'),
    enableNatGateway: Boolean(body.enableNatGateway),
    enableManagedPostgres: Boolean(body.enableManagedPostgres),
    warmConcurrency: body.warmConcurrency !== undefined ? Number(body.warmConcurrency) : 0,
    customDomain: body.customDomain ? String(body.customDomain) : undefined,
  })
  return response.json({ ok: true, data: diff })
})

route.get('/hq/catalog', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({ data: listHqEcosystemCatalog(g.ctx.teamId) })
})

route.post('/hq/connect', (request: any) => {
  const g = guard(request, 'hq.connect')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.service)
    return response.json({ ok: false, error: 'HQ service slug is required' }, 400)
  const conn = connectHqService({
    service: String(body.service) as HqServiceSlug,
    url: body.url ? String(body.url) : undefined,
    projectSlug: body.projectSlug ? String(body.projectSlug) : undefined,
    sendKey: body.sendKey ? String(body.sendKey) : undefined,
    readKey: body.readKey ? String(body.readKey) : undefined,
  }, g.ctx)
  return response.json({
    ok: true,
    data: { id: conn.id, service: conn.service, url: conn.url, projectSlug: conn.projectSlug, status: conn.status, connectedAt: conn.connectedAt },
  }, 201)
})

route.post('/hq/commshq/dns-preview', (request: any) => {
  const g = guard(request, 'domains.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.domain)
    return response.json({ ok: false, error: 'domain is required' }, 400)
  return response.json({ ok: true, data: buildCommsHqDnsRecords(String(body.domain)) })
})

// --- Enterprise Teams, Billing, Approvals, OIDC, Mesh, SSH CA, Heartbeats, Topology, Jobs & HQ Regression Webhook ---

route.get('/topology', async (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: await buildServiceTopologyGraph(g.ctx.teamId) })
})

route.get('/jobs', (request: any) => {
  const g = guard(request, 'audit.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: getTeamJobsOverview(g.ctx.teamId) })
})

route.post('/servers/{id}/ssh-cert', (request: any) => {
  const g = guard(request, 'servers.ssh')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const srv = listServers(g.ctx.teamId).find(s => s.id === id)
  if (!srv)
    return response.json({ ok: false, error: 'Server not found' }, 404)
  const body = readBody(request)
  const res = issueSshCertificate({
    server: srv,
    teamId: g.ctx.teamId,
    actorEmail: g.ctx.actorEmail,
    publicKey: String(body.publicKey || ''),
    ttlHours: body.ttlHours !== undefined ? Number(body.ttlHours) : 4,
  })
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error }, res.status)
  const cert = res.certificate
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'ssh.cert.minted',
    targetType: 'server',
    targetId: srv.id,
    metadata: { certId: cert.certId, principal: cert.principal, validBefore: cert.validBefore },
  })
  return response.json({ ok: true, data: cert }, 201)
}).rateLimit(20, 'minute')

route.get('/mesh', (request: any) => {
  const g = guard(request, 'servers.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listMeshPeers(g.ctx.teamId) })
})

route.post('/servers/{id}/mesh', (request: any) => {
  const g = guard(request, 'mesh.manage')
  if (g.denied)
    return g.denied
  const res = enrollServerInPrivateMesh(readParam(request, 'id'), g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json(res, 201)
})

route.post('/heartbeat/{token}', (request: any) => {
  const token = readParam(request, 'token')
  const cron = findCronByHeartbeatToken(token)
  if (!cron)
    return response.json({ ok: false, error: 'Unknown cron heartbeat token' }, 404)
  const body = readBody(request)
  const exitCode = Number(body.exitCode ?? 0)
  const hb = {
    id: generateId('hb'),
    teamId: cron.teamId,
    cronId: cron.id,
    status: (exitCode === 0 ? 'ok' : 'failed') as 'ok' | 'failed',
    durationMs: Math.max(0, Number(body.durationMs ?? 0)),
    exitCode,
    receivedAt: new Date().toISOString(),
  }
  recordCronHeartbeat(hb)
  return response.json({ ok: true, data: hb })
}).skipCsrf().rateLimit(120, 'minute')

route.get('/heartbeats', (request: any) => {
  const g = guard(request, 'servers.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listCronHeartbeats(g.ctx.teamId, request?.get?.('cronId') || undefined, 40) })
})

route.get('/teams', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, activeTeamId: g.ctx.teamId, data: listTeamsVisibleTo(g.ctx) })
})

route.post('/teams', (request: any) => {
  const g = guard(request, 'teams.manage')
  if (g.denied)
    return g.denied
  // The workspace belongs to whoever creates it, and a token is nobody.
  if (g.ctx.authMethod === 'api-token' || g.ctx.authMethod === 'oidc')
    return response.json({ ok: false, error: 'Sign in to create a workspace.' }, 403)
  const body = readBody(request)
  if (!body.name)
    return response.json({ ok: false, error: 'Team name is required' }, 400)
  if (body.slug && teamSlugExists(normalizeTeamSlug(String(body.slug))))
    return response.json({ ok: false, error: 'A team with that slug already exists' }, 409)
  const team = createTeamRecord({
    name: String(body.name),
    slug: body.slug ? String(body.slug) : undefined,
    createdBy: g.ctx.userId,
    ownerEmail: g.ctx.actorEmail,
  })
  return response.json({ ok: true, data: team }, 201)
})

route.get('/team/members', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({
    ok: true,
    teamId: g.ctx.teamId,
    members: listTeamMembers(g.ctx.teamId),
    invites: listTeamInvites(g.ctx.teamId),
  })
})

route.post('/team/invites', (request: any) => {
  const g = guard(request, 'members.manage')
  if (g.denied)
    return g.denied
  const quota = enforceWorkspaceQuota(g.ctx.teamId, 'seats')
  if (!quota.allowed)
    return response.json({ ok: false, error: quota.error, upgradeUrl: quota.upgradeUrl }, 402)
  const body = readBody(request)
  const email = String(body.email || '').trim().toLowerCase()
  if (!email || !email.includes('@'))
    return response.json({ ok: false, error: 'Valid email address is required' }, 400)
  const roleCheck = canIssueTokenWith(g.ctx, String(body.role || 'operator'), ['*'])
  if (!roleCheck.ok)
    return response.json({ ok: false, error: roleCheck.error }, 403)
  const rawToken = generateOpaqueToken('ihq_inv')
  const invite = createTeamInvite({
    teamId: g.ctx.teamId,
    email,
    role: roleCheck.role,
    tokenHash: hashApiToken(rawToken),
    invitedBy: g.ctx.actorEmail,
    expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  })
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'team.invite.created',
    targetType: 'team_invite',
    targetId: invite.id,
    metadata: { email, role: roleCheck.role },
  })
  return response.json({ ok: true, data: invite, acceptUrl: `/auth/register?invite=${encodeURIComponent(rawToken)}` }, 201)
})

/** Nobody changes or removes a member who ranks above them. */
function outranks(ctx: AuthContext, memberId: string): Response | null {
  const member = listTeamMembers(ctx.teamId).find(m => m.id === memberId)
  if (!member)
    return jsonStatus({ ok: false, error: 'Team member not found' }, 404)
  if (ROLE_RANK[member.role] > ROLE_RANK[ctx.role])
    return jsonStatus({ ok: false, error: `Only an ${member.role} can change another ${member.role}.` }, 403)
  return null
}

route.patch('/team/members/{id}', (request: any) => {
  const g = guard(request, 'members.manage')
  if (g.denied)
    return g.denied
  if (g.ctx.stepUpRequired)
    return stepUpNeeded()
  const memberId = readParam(request, 'id')
  const refused = outranks(g.ctx, memberId)
  if (refused)
    return refused
  const roleCheck = canIssueTokenWith(g.ctx, String(readBody(request).role || 'viewer'), ['*'])
  if (!roleCheck.ok)
    return response.json({ ok: false, error: roleCheck.error }, 403)
  const res = updateTeamMemberRole(memberId, g.ctx.teamId, roleCheck.role)
  if (!res.ok)
    return response.json(res, 400)
  recordAuditLog({ teamId: g.ctx.teamId, actor: g.ctx.actorEmail, role: g.ctx.role, action: 'team.member.role_changed', targetType: 'team_member', targetId: memberId, metadata: { role: roleCheck.role } })
  return response.json({ ok: true })
})

route.delete('/team/members/{id}', (request: any) => {
  const g = guard(request, 'members.manage')
  if (g.denied)
    return g.denied
  if (g.ctx.stepUpRequired)
    return stepUpNeeded()
  const memberId = readParam(request, 'id')
  const refused = outranks(g.ctx, memberId)
  if (refused)
    return refused
  const res = removeTeamMember(memberId, g.ctx.teamId)
  if (!res.ok)
    return response.json(res, 400)
  recordAuditLog({ teamId: g.ctx.teamId, actor: g.ctx.actorEmail, role: g.ctx.role, action: 'team.member.removed', targetType: 'team_member', targetId: memberId, metadata: {} })
  return response.json({ ok: true })
})

route.delete('/team/invites/{id}', (request: any) => {
  const g = guard(request, 'members.manage')
  if (g.denied)
    return g.denied
  if (!revokeTeamInvite(readParam(request, 'id'), g.ctx.teamId))
    return response.json({ ok: false, error: 'Invite not found' }, 404)
  return response.json({ ok: true })
})

route.get('/billing', (request: any) => {
  const g = guard(request, 'spend.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: getWorkspaceBillingSnapshot(g.ctx.teamId), plans: INFRA_PLAN_LIST })
})

route.post('/billing/checkout', async (request: any) => {
  const g = guard(request, 'billing.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const plan = String(body.plan || 'starter')
  const currency = (['EUR', 'GBP'].includes(body.currency) ? body.currency : 'USD') as SupportedCurrency
  const res = await startPlanChange(plan, currency, g.ctx)
  return jsonStatus(res, res.ok ? 201 : res.status)
}).rateLimit(10, 'minute')

route.post('/webhooks/stripe', async (request: any) => {
  const raw = await readRawBody(request)
  const sig = readRequestHeader(request, 'stripe-signature')
  const res = handleStripeWebhookEvent(raw, sig)
  return jsonStatus(res, res.status)
}).skipCsrf().rateLimit(120, 'minute')

route.get('/approvals', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listPendingDeployApprovals(g.ctx.teamId) })
})

route.post('/approvals', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.projectId || !body.environmentId)
    return response.json({ ok: false, error: 'projectId and environmentId are required' }, 400)
  const apr = requestDeployApproval({
    projectId: String(body.projectId),
    environmentId: String(body.environmentId),
    branch: String(body.branch || 'main'),
    commitSha: body.commitSha ? String(body.commitSha) : undefined,
    commitMessage: body.commitMessage ? String(body.commitMessage) : undefined,
  }, g.ctx)
  if (!apr.ok)
    return jsonStatus(apr, apr.status)
  return response.json({ ok: true, data: apr.approval }, 201)
})

route.post('/approvals/{id}/decide', (request: any) => {
  const g = guard(request, 'deployments.approve')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const decision = body.decision === 'rejected' ? 'rejected' : 'approved'
  const res = resolveDeployApproval(readParam(request, 'id'), decision, g.ctx)
  if (!res.ok)
    return jsonStatus(res, res.status)
  return response.json(res)
})

route.post('/auth/oidc/exchange', async (request: any) => {
  const body = readBody(request)
  const res = await exchangeWorkloadToken(String(body.token || ''), body.project ? String(body.project) : undefined)
  return jsonStatus(res, res.ok ? 201 : res.status)
}).skipCsrf().rateLimit(30, 'minute')

route.get('/projects/{id}/ci-trust', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const trust = getOidcTrust(readParam(request, 'id'), g.ctx.teamId)
  return trust ? response.json({ ok: true, data: trust, audience: oidcAudience() }) : response.json({ ok: false, error: 'Project not found' }, 404)
})

route.put('/projects/{id}/ci-trust', (request: any) => {
  // It lets whoever can push to those branches deploy, much like handing out a token.
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const res = setOidcTrust(readParam(request, 'id'), { enabled: body.enabled === true, branches: Array.isArray(body.branches) ? body.branches.map(String) : undefined }, g.ctx)
  return jsonStatus(res, res.ok ? 200 : res.status)
})

route.post('/devices/push-token', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const token = String(body.token || '').trim()
  if (token.length < 16)
    return response.json({ ok: false, error: 'Valid APNs/FCM device push token is required' }, 400)
  const platform = (body.platform === 'android' || body.platform === 'macos' ? body.platform : 'ios') as 'ios' | 'android' | 'macos'
  const rec = registerPushToken({ teamId: g.ctx.teamId, userId: g.ctx.userId, platform, token })
  return response.json({ ok: true, data: rec }, 201)
})

route.post('/webhooks/hq', async (request: any) => {
  const raw = await readRawBody(request)
  const sig = readRequestHeader(request, 'x-infrahq-signature') || readRequestHeader(request, 'x-hq-signature')
  const secret = process.env.INFRAHQ_HQ_WEBHOOK_SECRET || process.env.APP_KEY || ''
  const res = processInboundHqWebhook({
    rawBody: raw,
    signatureHeader: sig,
    secret,
    onRegressionRollback: (deploymentId, reason, teamId) => {
      const rb = rollbackDeployment(deploymentId, {
        authenticated: true,
        userId: 'hq:bughq',
        actorEmail: 'bughq-regression-bot@hqorgs.com',
        teamId,
        role: 'operator',
        authMethod: 'api-token',
        scopes: ['*'],
      }, reason)
      return rb.ok ? { ok: true, rollbackDeploymentId: rb.rollback.id } : { ok: false, error: rb.error }
    },
  })
  return jsonStatus(res, res.status)
}).skipCsrf().rateLimit(60, 'minute')

// --- OpenAPI 3.1 & LLMs.txt ---

route.get('/openapi.json', () => response.json({
  openapi: '3.1.0',
  info: {
    title: 'InfraHQ Control Plane API',
    version: '1.1.0',
    description: 'Multi-cloud deployment, BYOC server management (Forge), serverless control plane (Vapor/Cloud), Git PR previews (Vercel/Netlify), FinOps guardrails, SOC 2 posture, WireGuard mesh, and HQ Suite federation.',
  },
  servers: [{ url: 'https://infrahq.org/api' }],
  components: {
    securitySchemes: {
      BearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'ihq_pat' },
    },
  },
  security: [{ BearerAuth: [] }],
  paths: {
    '/health': { get: { summary: 'Service readiness & capabilities' } },
    '/overview': { get: { summary: 'Unified fleet, deploys, servers, alerts, posture, spend, and HQ Suite status' } },
    '/topology': { get: { summary: 'Multi-cloud service topology graph (clouds, servers, DBs, projects, HQ add-ons)' } },
    '/accounts': { get: { summary: 'List connected cloud accounts' }, post: { summary: 'Connect validated AES-256-GCM cloud account' } },
    '/accounts/{id}': { patch: { summary: 'Toggle write consent or status' }, delete: { summary: 'Disconnect cloud account' } },
    '/webhooks': { get: { summary: 'List encrypted alert webhooks & delivery logs' }, post: { summary: 'Create SSRF-validated webhook channel' } },
    '/tokens': { get: { summary: 'List PATs' }, post: { summary: 'Mint least-privilege PAT (anti-escalation enforced)' } },
    '/audit': { get: { summary: 'List immutable hash-chained audit logs' } },
    '/audit/verify': { get: { summary: 'Verify cryptographic SHA-256 audit log hash chain' } },
    '/projects': { get: { summary: 'List Git-connected projects' }, post: { summary: 'Create Git project + production environment' } },
    '/deployments': { get: { summary: 'List immutable deployments' }, post: { summary: 'Trigger deploy (freeze-gated + canary split)' } },
    '/deployments/{id}/rollback': { post: { summary: 'Instant zero-rebuild rollback to immutable artifact' } },
    '/deployments/{id}/diagnose': { get: { summary: 'AI Build Doctor root-cause analysis' } },
    '/deployments/{id}/logs/stream': { get: { summary: 'Live ReadableStream SSE build logs (Last-Event-ID resumable)' } },
    '/approvals': { get: { summary: 'List deployment approval requests' }, post: { summary: 'Request production deployment approval' } },
    '/approvals/{id}/decide': { post: { summary: 'Approve or reject pending deployment' } },
    '/previews': { post: { summary: 'Provision PR preview environment + optional Postgres branch' } },
    '/projects/{id}/secrets': { get: { summary: 'List masked secrets + env parity diff' }, post: { summary: 'Set encrypted secret (versioned)' } },
    '/projects/{id}/secrets/import': { post: { summary: 'Bulk import .env secrets' } },
    '/projects/{id}/secrets/env': { get: { summary: 'Export decrypted .env (requires secrets.export + confirm header)' } },
    '/projects/{id}/edge-rules/compile': { get: { summary: 'Compile edge rules for rpx, Cloudflare, or CloudFront' } },
    '/projects/{id}/edge-rules/test': { post: { summary: 'Dry-run URL match against project edge rules' } },
    '/projects/{id}/forms/{formName}': { post: { summary: 'Public Netlify-compatible form capture (rate-limited, 64KB cap)' } },
    '/forge': { get: { summary: 'Servers, sites, daemons, crons, databases, backups & hardening recipes' } },
    '/servers': { post: { summary: 'Provision hardened BYOC server with quota check' } },
    '/servers/{id}/ssh-cert': { post: { summary: 'Mint 4h ephemeral SSH CA certificate' } },
    '/servers/{id}/mesh': { post: { summary: 'Enroll server into WireGuard 10.99.x.x private mesh' } },
    '/heartbeat/{token}': { post: { summary: 'Cron dead-man-switch heartbeat ping receiver' } },
    '/teams': { get: { summary: 'List workspaces' }, post: { summary: 'Create new team workspace' } },
    '/team/members': { get: { summary: 'List team members & pending invites' } },
    '/team/invites': { post: { summary: 'Invite team member with role & seat quota enforcement' } },
    '/billing': { get: { summary: 'Workspace subscription, Stripe status & real usage meters' } },
    '/billing/checkout': { post: { summary: 'Start Stripe checkout session for plan upgrade' } },
    '/auth/oidc/exchange': { post: { summary: 'Exchange GitHub Actions / GitLab CI OIDC JWT for 15m deploy token' } },
    '/webhooks/git': { post: { summary: 'Raw-body HMAC-verified GitHub/GitLab push & PR webhook receiver' } },
    '/webhooks/stripe': { post: { summary: 'Signed Stripe billing webhook handler' } },
    '/webhooks/hq': { post: { summary: 'Signed inbound HQ Suite webhook (BugHQ regression auto-rollback)' } },
    '/plan-diff': { post: { summary: 'Preview ts-cloud IaC diff + monthly cost delta + NAT Gateway warnings' } },
    '/export/compliance.json': { get: { summary: 'Export SOC 2 / HIPAA readiness evidence bundle' } },
    '/hq/catalog': { get: { summary: 'List connected HQ Suite services' } },
    '/tools/convert-config': { post: { summary: 'Convert vercel/netlify/vapor/fly/render/railway/heroku/docker-compose/wrangler configs' } },
    '/stacks/profiles': { get: { summary: 'List Pantry-optimized polyglot stack profiles (12 frameworks: Laravel, WordPress, Rails, Stacks, Next.js, Nuxt, Astro, Django, FastAPI, Go, Rust, Phoenix)' } },
    '/stacks/provision': { post: { summary: '1-click Pantry stack provisioner (server, site, DB, daemons, crons, deps.yaml)' } },
    '/pantry/profiles': { get: { summary: 'List all 12 Pantry polyglot stack profiles and verified recipe marketplace' } },
    '/pantry/drift-audit': { post: { summary: 'Audit fleet-wide Pantry runtime version drift and CVE advisories' } },
    '/pantry/canary-upgrade': { post: { summary: 'Plan rolling canary Pantry runtime upgrades across a server group' } },
    '/vapor': { get: { summary: 'Drop-in Laravel Vapor CLI & Core SDK compatible REST API root (/api/vapor, 65+ endpoints)' } },
    '/vapor/openapi.json': { get: { summary: 'Machine-readable Laravel Vapor OpenAPI 3.1 JSON specification' } },
    '/cloud': { get: { summary: 'Drop-in Laravel Cloud JSON:API 1.0 compatible REST API root (/api/cloud, 55+ endpoints)' } },
    '/cloud/openapi.json': { get: { summary: 'Machine-readable Laravel Cloud OpenAPI 3.1 JSON specification' } },
    '/forge/v1': { get: { summary: 'Drop-in Laravel Forge REST API v2 & v1 (/api/forge & /api/forge/v1, OpenAPI: /api/forge/openapi.json)' } },
    '/envoyer': { get: { summary: 'Laravel Envoyer-compatible zero-downtime atomic deployment API (/api/envoyer, OpenAPI: /api/envoyer/openapi.json)' } },
    '/vercel/v9/projects': { get: { summary: 'Drop-in Vercel REST API compatible projects endpoint (/api/vercel)' } },
    '/netlify/api/v1/sites': { get: { summary: 'Drop-in Netlify REST API v1 compatible sites endpoint (/api/netlify)' } },
    '/import/provider': { post: { summary: '1-click live provider importer from Forge, Vapor, Cloud, or Vercel' } },
    '/events/stream': { get: { summary: 'Multiplexed live EventStream SSE (fleet + events + jobs, Last-Event-ID resumable)' } },
    '/security/secret-scan': { post: { summary: 'Pre-deploy secret leak scanner & credential redactor' } },
    '/security/waf-packs': { get: { summary: 'List and toggle OWASP CRS, WP-Shield, bot & geo-block WAF rule packs' } },
    '/enterprise/sso': { get: { summary: 'Get SAML 2.0 / OIDC Enterprise SSO & SCIM role mapping' }, put: { summary: 'Configure Enterprise SSO & SCIM' } },
    '/finops/arbitrage': { get: { summary: 'Cross-cloud AWS/GCP to Hetzner ARM64 right-sizing and savings advisor' } },
    '/export/terraform': { get: { summary: 'Export workspace infrastructure as Terraform / OpenTofu HCL' } },
    '/export/workflow': { get: { summary: 'Generate keyless OIDC GitHub Actions or GitLab CI deployment workflow' } },
    '/sdk/manifest': { get: { summary: 'Typed TypeScript (@infrahq/sdk) and PHP (infrahq/php-sdk) spec manifest' } },
    '/mcp': { post: { summary: 'Authenticated MCP 2025-03-26 JSON-RPC 2.0 DevOps server (26 tools, resources, prompts)' } },
  },
}))

export function buildLlmsTxt(): string {
  return [
    '# InfraHQ (https://infrahq.org)',
    '',
    '> Open-source multi-cloud deployment, BYOC server management, serverless control plane, FinOps guardrails, and security posture across AWS, Google Cloud, Hetzner, and Cloudflare. Drop-in compatible with Laravel Forge, Laravel Vapor, Laravel Cloud, Vercel, and Netlify.',
    '',
    '## Install Native macOS App & Self-Host',
    '- Pantry macOS App: `pantry install infrahq.org`',
    '- 1-Command Self-Host: `curl -fsSL https://infrahq.org/install.sh | sh`',
    '- GitHub Releases: https://github.com/hqorgs/infrahq/releases',
    '',
    '## Key Endpoints',
    '- OpenAPI 3.1: https://infrahq.org/api/openapi.json',
    '- Laravel Cloud JSON:API 1.0 Compat API: https://infrahq.org/api/cloud (OpenAPI: /api/cloud/openapi.json)',
    '- Laravel Vapor CLI & Core SDK Compat API: https://infrahq.org/api/vapor',
    '- Laravel Forge v2 & v1 Compat API: https://infrahq.org/api/forge (v1: /api/forge/v1, OpenAPI: /api/forge/openapi.json)',
    '- Laravel Envoyer Zero-Downtime API: https://infrahq.org/api/envoyer (OpenAPI: /api/envoyer/openapi.json)',
    '- Vercel & Netlify Compat Shims: https://infrahq.org/api/vercel & https://infrahq.org/api/netlify',
    '- Live Multiplexed SSE EventStream: https://infrahq.org/api/events/stream',
    '- Pantry Polyglot Profiles (12 Frameworks): https://infrahq.org/api/pantry/profiles',
    '- Terraform HCL & CI/CD OIDC Export: https://infrahq.org/api/export/terraform & https://infrahq.org/api/export/workflow',
    '- Health & Prometheus Metrics: /healthz, /readyz, /metrics',
    '- DevOps MCP Server (JSON-RPC 2.0, 26 tools): https://infrahq.org/api/mcp',
    '- HQ Connect: POST https://infrahq.org/api/cli/connect',
    '- Multi-Cloud Cost Calculator: https://infrahq.org/tools/cloud-cost-compare',
    '- Vercel Bill Calculator: https://infrahq.org/tools/vercel-cost-calculator',
    '- Competitor Config Converter: https://infrahq.org/tools/config-converter',
    '- Deploy Templates: https://infrahq.org/templates',
    '- SOC 2 / HIPAA Evidence Export: https://infrahq.org/api/compliance/evidence',
  ].join('\n')
}

route.get('/llms.txt', () => new Response(buildLlmsTxt(), { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }))

// --- Authenticated DevOps MCP Server (JSON-RPC 2.0, 11 tools) ---

route.post('/mcp', async (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied

  const body = readBody(request) as {
    id?: string | number
    method?: string
    params?: { name?: string, uri?: string, arguments?: Record<string, unknown> }
  }
  const id = body.id ?? 1

  if (body.method === 'initialize') {
    return response.json({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        serverInfo: { name: 'infrahq-devops-mcp', version: '1.1.0' },
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
      },
    })
  }

  if (body.method === 'notifications/initialized' || body.method === 'ping') {
    return response.json({ jsonrpc: '2.0', id, result: {} })
  }

  if (body.method === 'resources/list') {
    return response.json({
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          { uri: 'infrahq://fleet', name: 'Live Multi-Cloud Fleet Inventory', mimeType: 'application/json' },
          { uri: 'infrahq://deployments', name: 'Projects, Environments & Deployments', mimeType: 'application/json' },
          { uri: 'infrahq://posture', name: 'Security & Cost Posture Findings', mimeType: 'application/json' },
          { uri: 'infrahq://audit/chain', name: 'Cryptographic Audit Chain Verification', mimeType: 'application/json' },
        ],
      },
    })
  }

  if (body.method === 'resources/read') {
    const uri = String(body.params?.uri || 'infrahq://fleet')
    const data = uri === 'infrahq://deployments'
      ? getDeploymentHubSnapshot(g.ctx.teamId)
      : uri === 'infrahq://audit/chain'
        ? verifyAuditLogChain(g.ctx.teamId)
        : await getFleetSnapshot({ teamId: g.ctx.teamId })
    return response.json({
      jsonrpc: '2.0',
      id,
      result: {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
      },
    })
  }

  if (body.method === 'prompts/list') {
    return response.json({
      jsonrpc: '2.0',
      id,
      result: {
        prompts: [
          { name: 'triage_production_incident', description: 'Inspect degraded nodes, recent deployments, AI Build Doctor, and BugHQ status to recommend rollback or scale.' },
          { name: 'cut_monthly_cloud_bill', description: 'Analyze AWS/GCP/Hetzner spend, idle staging servers, and NAT Gateway fees to generate an immediate cost-reduction plan.' },
        ],
      },
    })
  }

  if (body.method === 'tools/list') {
    return response.json({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          { name: 'fleet_overview', description: 'Summarize resources, CPU health, and open alerts across AWS, Google Cloud, and Hetzner.', inputSchema: { type: 'object', properties: { provider: { type: 'string', enum: ['aws', 'gcp', 'hetzner'] } } } },
          { name: 'spend_breakdown', description: 'Return month-to-date spend, monthly forecast, budget circuit-breaker status, and idle waste savings.', inputSchema: { type: 'object', properties: {} } },
          { name: 'posture_findings', description: 'List open security, firewall, encryption, and cost posture findings with CLI remediations.', inputSchema: { type: 'object', properties: {} } },
          { name: 'remediate_posture', description: 'Mark a posture finding fixed or muted and recalculate the live posture score (requires incidents.manage).', inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, status: { type: 'string', enum: ['fixed', 'muted', 'open'] } } } },
          { name: 'connected_accounts', description: 'List configured cloud accounts (credentials stripped).', inputSchema: { type: 'object', properties: {} } },
          { name: 'list_deployments', description: 'List recent immutable deployments, PR previews, and active deploy freezes.', inputSchema: { type: 'object', properties: {} } },
          { name: 'trigger_deploy', description: 'Trigger a deployment for a project (respects deploy freezes and requires deployments.create).', inputSchema: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' }, branch: { type: 'string' }, commitMessage: { type: 'string' }, breakGlassReason: { type: 'string' } } } },
          { name: 'rollback_deployment', description: 'Perform an instant zero-rebuild rollback to a prior deployment ID (requires deployments.rollback).', inputSchema: { type: 'object', required: ['deploymentId'], properties: { deploymentId: { type: 'string' }, reason: { type: 'string' } } } },
          { name: 'diagnose_deployment', description: 'Run AI Build Doctor root-cause analysis on a deployment ID.', inputSchema: { type: 'object', required: ['deploymentId'], properties: { deploymentId: { type: 'string' } } } },
          { name: 'list_servers', description: 'List Forge-managed BYOC servers, sites, daemons, crons, databases, and verified backups.', inputSchema: { type: 'object', properties: {} } },
          { name: 'hq_integrations', description: 'List connected HQ Suite services (BugHQ, LogHQ, StatusHQ, CommsHQ, AnalyticsHQ, StorageHQ, SearchHQ, ProjectsHQ).', inputSchema: { type: 'object', properties: {} } },
          { name: 'diff_environments', description: 'Compare staging vs production env keys, branch, commit SHA, and scaling side-by-side.', inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, leftEnvName: { type: 'string' }, rightEnvName: { type: 'string' } } } },
          { name: 'query_db_studio', description: 'Execute a guarded read-only SELECT query with automatic PII masking.', inputSchema: { type: 'object', required: ['sql'], properties: { sql: { type: 'string' }, maxRows: { type: 'number' } } } },
          { name: 'provision_hq_service', description: 'Run deep 1-click HQ Suite provisioning (requires hq.connect).', inputSchema: { type: 'object', required: ['service'], properties: { service: { type: 'string' }, projectSlug: { type: 'string' }, domain: { type: 'string' } } } },
          { name: 'evaluate_policy', description: 'Evaluate Policy-as-Code guardrails (EU residency, no public DB, staging budget cap, SBOM license gate).', inputSchema: { type: 'object', properties: { environment: { type: 'string' }, region: { type: 'string' }, estimatedMonthlyUsd: { type: 'number' } } } },
          { name: 'cluster_logs', description: 'Cluster raw log lines into canonical Drain3 anomaly templates.', inputSchema: { type: 'object', required: ['lines'], properties: { lines: { type: 'array', items: { type: 'string' } } } } },
          { name: 'compute_pgtune', description: 'Compute optimal PostgreSQL 17 tuning parameters for given RAM and vCPUs.', inputSchema: { type: 'object', properties: { ramGb: { type: 'number' }, vcpus: { type: 'number' } } } },
          { name: 'compare_carbon', description: 'Estimate monthly kg CO2e and green-region recommendation for a workload.', inputSchema: { type: 'object', properties: { region: { type: 'string' }, vcpus: { type: 'number' } } } },
          { name: 'competitor_migrate_plan', description: 'Generate annual savings and migration steps from Vercel, Forge, Vapor, Netlify, Railway, or Coolify.', inputSchema: { type: 'object', properties: { source: { type: 'string' }, currentMonthlyUsd: { type: 'number' }, projectCount: { type: 'number' } } } },
          { name: 'list_marketplace_blueprints', description: 'List 32 verified 1-click self-hosted Marketplace blueprints (Laravel, WordPress, Rails, Plausible, Ghost, n8n, PocketBase, Supabase, vLLM, etc.).', inputSchema: { type: 'object', properties: {} } },
          { name: 'pantry_stack_plan', description: 'Generate a Pantry deps.yaml, zero-downtime atomic deploy script, hardened web config, daemons, and cron plan for Laravel, WordPress, Rails, Stacks, Next.js, Django, FastAPI, Go, Rust, or Phoenix.', inputSchema: { type: 'object', required: ['framework'], properties: { framework: { type: 'string' }, domain: { type: 'string' }, enableOctane: { type: 'boolean' }, enableWooCommerce: { type: 'boolean' }, enableSidekiq: { type: 'boolean' } } } },
          { name: 'vapor_manifest_apply', description: 'Declaratively reconcile a vapor.yml manifest onto InfraHQ environments, DBs, and caches.', inputSchema: { type: 'object', required: ['yaml'], properties: { yaml: { type: 'string' } } } },
          { name: 'cloud_env_power', description: 'Wake (start) or hibernate (stop to $0 compute) a Laravel Cloud compatible environment.', inputSchema: { type: 'object', required: ['environmentId', 'action'], properties: { environmentId: { type: 'string' }, action: { type: 'string', enum: ['start', 'stop'] } } } },
          { name: 'forge_fleet_summary', description: 'List Forge-compatible BYOC servers managed by Pantry across AWS, GCP, and Hetzner.', inputSchema: { type: 'object', properties: {} } },
          { name: 'finops_arbitrage_audit', description: 'Identify cross-cloud right-sizing and AWS/GCP to Hetzner ARM64 savings opportunities.', inputSchema: { type: 'object', properties: {} } },
          { name: 'security_secret_scan', description: 'Scan a build artifact, config, or log snippet for leaked AWS, Stripe, GitHub, or PEM credentials.', inputSchema: { type: 'object', required: ['content'], properties: { content: { type: 'string' } } } },
          { name: 'envoyer_zero_downtime_deploy', description: 'Execute an Envoyer-style 4-stage zero-downtime atomic symlink release across multiple BYOC servers with before/after hooks and 3-region health checks.', inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, branch: { type: 'string' }, commitMessage: { type: 'string' } } } },
        ],
      },
    })
  }

  if (body.method === 'tools/call') {
    const toolName = String(body.params?.name || 'fleet_overview')
    const args = body.params?.arguments || {}
    void trackOwnUsageEvent('mcp.tool_called', { toolName }, { source: 'mcp', teamId: g.ctx.teamId })

    if (toolName === 'remediate_posture') {
      const writeGate = authorizeRequest(request, 'incidents.manage')
      if (!writeGate.ok)
        return jsonStatus({ jsonrpc: '2.0', id, error: { code: -32001, message: writeGate.error } }, writeGate.status)
      if (args.id) {
        setOverride('posture', String(args.id), String(args.status || 'fixed'), g.ctx.teamId)
      }
      return response.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, id: args.id, status: args.status || 'fixed' }, null, 2) }] },
      })
    }

    if (toolName === 'trigger_deploy') {
      const writeGate = authorizeRequest(request, 'deployments.create')
      if (!writeGate.ok)
        return jsonStatus({ jsonrpc: '2.0', id, error: { code: -32001, message: writeGate.error } }, writeGate.status)
      const res = triggerDeployment({
        projectId: String(args.projectId || 'proj-infrahq-web'),
        branch: args.branch ? String(args.branch) : undefined,
        commitMessage: args.commitMessage ? String(args.commitMessage) : 'Triggered via InfraHQ MCP',
        breakGlassReason: args.breakGlassReason ? String(args.breakGlassReason) : undefined,
      }, writeGate.ctx)
      return response.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] },
      })
    }

    if (toolName === 'rollback_deployment') {
      const writeGate = authorizeRequest(request, 'deployments.rollback')
      if (!writeGate.ok)
        return jsonStatus({ jsonrpc: '2.0', id, error: { code: -32001, message: writeGate.error } }, writeGate.status)
      const res = rollbackDeployment(String(args.deploymentId || ''), writeGate.ctx, String(args.reason || 'MCP rollback'))
      return response.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] },
      })
    }

    if (toolName === 'provision_hq_service') {
      const writeGate = authorizeRequest(request, 'hq.connect')
      if (!writeGate.ok)
        return jsonStatus({ jsonrpc: '2.0', id, error: { code: -32001, message: writeGate.error } }, writeGate.status)
      const res = await provisionSingleHqService({
        service: String(args.service || 'bughq') as HqServiceSlug,
        projectSlug: String(args.projectSlug || 'infrahq'),
        domain: args.domain ? String(args.domain) : undefined,
        orgToken: args.orgToken ? String(args.orgToken) : undefined,
      }, writeGate.ctx)
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] } })
    }

    if (toolName === 'diff_environments') {
      const diff = diffEnvironmentsSideBySide({
        teamId: g.ctx.teamId,
        projectId: String(args.projectId || 'proj-infrahq-web'),
        leftEnvName: String(args.leftEnvName || 'staging'),
        rightEnvName: String(args.rightEnvName || 'production'),
      })
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(diff, null, 2) }] } })
    }

    if (toolName === 'query_db_studio') {
      const studio = guard(request, 'databases.manage')
      if (studio.denied)
        return response.json({ jsonrpc: '2.0', id, error: { code: -32003, message: 'Database Studio needs the databases.manage permission.' } })
      const q = executeGuardedStudioQuery({ sql: String(args.sql || 'SELECT id, name FROM projects LIMIT 10'), maxRows: Number(args.maxRows || 25) }, g.ctx)
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(q, null, 2) }] } })
    }

    if (toolName === 'evaluate_policy') {
      const ev = evaluatePolicyAdmission({
        rules: [{ id: 'eu-prod', effect: 'deny', kind: 'require-eu-prod' }, { id: 'staging-cap', effect: 'deny', kind: 'max-staging-usd', limitUsd: 150 }],
        environment: (args.environment || 'production') as any,
        region: String(args.region || 'fsn1'),
        estimatedMonthlyUsd: Number(args.estimatedMonthlyUsd || 20),
      })
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(ev, null, 2) }] } })
    }

    if (toolName === 'cluster_logs') {
      const clusters = clusterLogPatterns(Array.isArray(args.lines) ? args.lines.map(String) : [])
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(clusters, null, 2) }] } })
    }

    if (toolName === 'compute_pgtune') {
      const cfg = computePgTuneConfig({ ramGb: Number(args.ramGb || 16), vcpus: Number(args.vcpus || 4) })
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(cfg, null, 2) }] } })
    }

    if (toolName === 'compare_carbon') {
      const c = estimateRegionCarbonFootprint(String(args.region || 'us-east-1'), Number(args.vcpus || 4))
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(c, null, 2) }] } })
    }

    if (toolName === 'competitor_migrate_plan') {
      const m = planCompetitorMigration({ source: (args.source || 'vercel') as any, currentMonthlyUsd: Number(args.currentMonthlyUsd || 240), projectCount: Number(args.projectCount || 3) })
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(m, null, 2) }] } })
    }

    if (toolName === 'list_marketplace_blueprints') {
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ count: SELF_HOSTED_MARKETPLACE_BLUEPRINTS.length, blueprints: SELF_HOSTED_MARKETPLACE_BLUEPRINTS }, null, 2) }] } })
    }

    if (toolName === 'pantry_stack_plan') {
      const fw = String(args.framework || 'laravel')
      const framework = (fw === 'laravel' || fw === 'wordpress' || fw === 'rails' || fw === 'stacks') ? fw : 'laravel'
      const domain = String(args.domain || `${framework}.infrahq.app`)
      const profile = getPantryStackProfile(framework)
      const plan = {
        manager: 'pantry',
        profile,
        depsYaml: generatePantryDepsYaml({
          framework,
          domain,
          enableOctane: Boolean(args.enableOctane),
          enableWooCommerce: Boolean(args.enableWooCommerce),
          enableSidekiq: Boolean(args.enableSidekiq),
        }),
        webConfig: generatePantrySiteWebConfig({
          framework,
          domain,
          rootPath: `/srv/sites/${domain}/current`,
          loopbackPort: profile.defaultPort,
        }),
        atomicDeployScript: generatePantryAtomicDeployScript({
          framework,
          domain,
          rootPath: `/srv/sites/${domain}/current`,
          commitSha: 'main',
        }),
      }
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(plan, null, 2) }] } })
    }

    if (toolName === 'vapor_manifest_apply') {
      const writeGate = authorizeRequest(request, 'deployments.create')
      if (!writeGate.ok)
        return response.json({ jsonrpc: '2.0', id, error: { code: -32001, message: writeGate.error } }, writeGate.status)
      const res = applyVaporManifestYaml(String(args.yaml || ''), writeGate.ctx)
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] } })
    }

    if (toolName === 'cloud_env_power') {
      const writeGate = authorizeRequest(request, 'deployments.create')
      if (!writeGate.ok)
        return response.json({ jsonrpc: '2.0', id, error: { code: -32001, message: writeGate.error } }, writeGate.status)
      const res = setCloudEnvironmentPower(String(args.environmentId || ''), args.action !== 'stop', writeGate.ctx)
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res || { error: 'Environment not found' }, null, 2) }] } })
    }

    if (toolName === 'forge_fleet_summary') {
      const servers = listServers(g.ctx.teamId)
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ count: servers.length, servers }, null, 2) }] } })
    }

    if (toolName === 'finops_arbitrage_audit') {
      const snap = await getFleetSnapshot({ teamId: g.ctx.teamId })
      const report = analyzeCrossCloudArbitrage(snap.resources)
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] } })
    }

    if (toolName === 'security_secret_scan') {
      const report = scanPayloadForSecretLeaks(String(args.content || ''))
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] } })
    }

    if (toolName === 'envoyer_zero_downtime_deploy') {
      const writeGate = authorizeRequest(request, 'deployments.create')
      if (!writeGate.ok)
        return response.json({ jsonrpc: '2.0', id, error: { code: -32001, message: writeGate.error } }, writeGate.status)
      const projId = String(args.projectId || listEnvoyerProjects(writeGate.ctx.teamId)[0]?.id || '')
      const res = await triggerEnvoyerZeroDowntimeDeploy(projId, {
        branch: args.branch ? String(args.branch) : undefined,
        commitMessage: args.commitMessage ? String(args.commitMessage) : undefined,
      }, writeGate.ctx)
      return response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] } })
    }

    const snap = await getFleetSnapshot({
      teamId: g.ctx.teamId,
      provider: args.provider ? String(args.provider) : undefined,
    })
    const postureOverrides = getOverrideMap('posture', g.ctx.teamId)
    const { score: postureScore, findings: postureFindings } = computeAdjustedPosture(snap.posture, postureOverrides)

    const payload = toolName === 'spend_breakdown'
      ? { totals: snap.totals, budget: getBudgetSettings(g.ctx.teamId), byProvider: snap.byProvider, services: snap.spend }
      : toolName === 'posture_findings'
        ? { score: postureScore, findings: postureFindings }
        : toolName === 'connected_accounts'
          ? { accounts: listStoredAccounts(g.ctx.teamId).map(a => ({ id: a.id, provider: a.provider, label: a.label, region: a.region, allowWriteActions: a.allowWriteActions, status: a.status })) }
          : toolName === 'list_deployments'
            ? getDeploymentHubSnapshot(g.ctx.teamId)
            : toolName === 'diagnose_deployment'
              ? diagnoseDeploymentById(String(args.deploymentId || 'dep-9f82a1'), g.ctx.teamId)
              : toolName === 'list_servers'
                ? getForgeInventory(g.ctx.teamId)
                : toolName === 'hq_integrations'
                  ? { services: listHqEcosystemCatalog(g.ctx.teamId) }
                  : { totals: { ...snap.totals, postureScore }, byProvider: snap.byProvider, resources: snap.resources }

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
}).skipCsrf().rateLimit(60, 'minute')
