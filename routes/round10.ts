/**
 * Round 10 Platform Routes:
 *   - Multiplexed Live Fleet EventStream SSE (`GET /api/events/stream`, #915)
 *   - Enterprise Security APIs: secret leak scan, audit chain verify, SOC 2 evidence,
 *     SSO/SCIM config, 2-person approval quorum, WAF rule packs, dual-key rotation (#942-#949)
 *   - Pantry Polyglot Drift/CVE Audit, Canary Runtime Upgrades & Recipe Marketplace (#904-#913)
 *   - FinOps Arbitrage, Anomaly Detection, Staging Sleep, Postmortems & Failover Drills (#950-#958)
 *   - HQ Release Markers, BugHQ Regression Guard, AI Incident Investigator & Support Ticket (#959-#966)
 *   - Terraform HCL Export, CI/CD OIDC Workflows, Self-Host `install.sh` & SDK Manifest (#968-#971)
 */
import { route } from '@stacksjs/router'
import { evaluateAiGatewayBudgetGuardrail, investigateDeploymentOrCrashIncident } from '../app/Services/AiCopilotService'
import { inspectLocalCredentialHealth } from '../app/Desktop/local-discovery'
import { evaluateCanaryTrafficGate, executeAtomicReleaseWithHealthGate, provisionHetznerInfraResource } from '../app/Services/CloudRuntimeEngineService'
import { compatJson, compatValidationError, conditionalJsonResponse, guardCompat, normalizeBaseHost, readCompatBody, readCompatParam, readCompatQuery } from '../app/Services/Compat/CompatHttp'
import {
  buildActiveActiveOriginPool,
  buildEnvironmentParityMatrix,
  buildPublicProjectStatusPage,
  buildTunnelWebhookReplayPlan,
  diffMultiCloudFirewallDrift,
  evaluateDeploymentCostPreFlight,
  listObjectStorageObjects,
  mintStorageStudioPresignedUrl,
  planPrEphemeralDbBranch,
} from '../app/Services/NextGenPaaSService'
import { buildSdkGeneratorManifest, exportWorkspaceTerraformHcl, generateGitHubActionsOidcWorkflow, generateGitLabCiOidcPipeline, generateSelfHostInstallScript } from '../app/Services/DevWorkflowExportService'
import { auditDomainCertificatesExpiry } from '../app/Services/DnsProviderService'
import {
  buildExternalSecretsSyncPlan,
  configureEnterpriseSso,
  evaluateApprovalQuorum,
  generateComplianceEvidenceBundle,
  getEnterpriseSsoConfig,
  listWafRulePacks,
  planZeroDowntimeKeyRotation,
  scanPayloadForSecretLeaks,
  toggleWafRulePack,
  verifyAuditLogHashChain,
} from '../app/Services/EnterpriseSecurityService'
import { buildSupportHqEscalationTicket, emitDeployReleaseMarkersAcrossHq, evaluateBugHqRegressionGuard } from '../app/Services/HqProvisioningService'
import { getFleetSnapshot } from '../app/Services/InfraInventoryService'
import {
  auditFleetPantryDrift,
  exportLocalDevParityBundle,
  generateSystemdWatchdogUnit,
  listPantryStackProfiles,
  PANTRY_RECIPE_MARKETPLACE,
  planRollingCanaryRuntimeUpgrade,
} from '../app/Services/PantryStackOptimizerService'
import {
  analyzeCrossCloudArbitrage,
  buildStagingSleepSchedule,
  detectSpendAnomaly,
  generatePostmortemDraft,
  simulateMultiRegionFailoverDrill,
} from '../app/Services/ReliabilityFinOpsMoatService'
import { buildDatabaseBackupAndRestoreDrill, listSshSessionRecordings, recordSshSessionCast } from '../app/Services/SshExecutorService'
import { activeRealtimeChannelStats, getRealtimeChannelHistory, subscribeRealtimeChannel } from '../app/Support/realtime-bus'
import { getStateDb, listEnvironments, listEnvSecrets } from '../app/Support/state-store'
import { globalShutdownController } from '../app/Middleware/PlatformSecurityMiddleware'
import { readRequestHeader } from '../app/Support/team-permissions'

// --- #1008 Production Liveness, Readiness & Prometheus Metrics Probes ---
route.get('/healthz', () => compatJson({
  status: 'ok',
  service: 'infrahq',
  uptimeSec: Math.round(process.uptime()),
  ts: new Date().toISOString(),
}))

route.get('/readyz', () => {
  if (globalShutdownController.isDraining()) {
    return compatJson({ status: 'draining', ready: false }, 503)
  }
  try {
    const db = getStateDb()
    const row = db.query('SELECT 1 AS ok').get() as { ok?: number } | null
    return compatJson({
      status: row?.ok === 1 ? 'ready' : 'degraded',
      ready: row?.ok === 1,
      storage: 'sqlite-wal',
      ts: new Date().toISOString(),
    }, row?.ok === 1 ? 200 : 503)
  }
  catch (err) {
    return compatJson({ status: 'error', ready: false, error: err instanceof Error ? err.message : 'db unavailable' }, 503)
  }
})

route.get('/metrics', () => {
  const stats = activeRealtimeChannelStats()
  const mem = process.memoryUsage()
  const lines = [
    '# HELP infrahq_process_uptime_seconds Process uptime in seconds',
    '# TYPE infrahq_process_uptime_seconds gauge',
    `infrahq_process_uptime_seconds ${Math.round(process.uptime())}`,
    '# HELP infrahq_process_rss_bytes Resident set size in bytes',
    '# TYPE infrahq_process_rss_bytes gauge',
    `infrahq_process_rss_bytes ${mem.rss}`,
    '# HELP infrahq_realtime_channels Active realtime pub/sub channels',
    '# TYPE infrahq_realtime_channels gauge',
    `infrahq_realtime_channels ${stats.channels}`,
    '# HELP infrahq_realtime_subscribers Active realtime SSE/WS subscribers',
    '# TYPE infrahq_realtime_subscribers gauge',
    `infrahq_realtime_subscribers ${stats.subscribers}`,
  ]
  return new Response(`${lines.join('\n')}\n`, {
    status: 200,
    headers: { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' },
  })
})

// --- #915, #1001, #1002 Multiplexed Live Fleet EventStream SSE (fleet + events + jobs + keepalive + Last-Event-ID) ---
route.get('/api/events/stream', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const channels = [
    `private-team.${g.ctx.teamId}.fleet`,
    `private-team.${g.ctx.teamId}.events`,
    `private-team.${g.ctx.teamId}.jobs`,
  ]
  const lastEventId = readRequestHeader(request, 'last-event-id') || readCompatQuery(request, 'lastEventId') || undefined
  const encoder = new TextEncoder()
  const oneshot = readCompatQuery(request, 'oneshot') === '1'
  const unsubs: Array<() => void> = []
  let keepaliveTimer: ReturnType<typeof setInterval> | undefined

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown, id?: string) => {
        const lines: string[] = []
        if (id)
          lines.push(`id: ${id}`)
        lines.push(`event: ${event}`)
        lines.push(`data: ${JSON.stringify(data)}`)
        lines.push('', '')
        controller.enqueue(encoder.encode(lines.join('\n')))
      }
      send('connected', { teamId: g.ctx.teamId, channels, resumedAfter: lastEventId || null, ts: new Date().toISOString() }, `init-${Date.now()}`)
      for (const ch of channels) {
        for (const msg of getRealtimeChannelHistory(ch, lastEventId).slice(-10)) {
          send(msg.event, msg.data, msg.id)
        }
      }
      if (oneshot) {
        controller.close()
        return
      }
      for (const ch of channels) {
        unsubs.push(subscribeRealtimeChannel(ch, (msg) => {
          try {
            send(msg.event, msg.data, msg.id)
          }
          catch {}
        }))
      }
      keepaliveTimer = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': keepalive\n\n'))
        }
        catch {}
      }, 25_000)
    },
    cancel() {
      if (keepaliveTimer)
        clearInterval(keepaliveTimer)
      for (const fn of unsubs)
        fn()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  })
})

// --- #942-#949 Enterprise Security & Governance ---
route.post('/api/security/secret-scan', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(scanPayloadForSecretLeaks(String(body.content || '')))
})

route.get('/api/audit/verify', (request: any) => {
  const g = guardCompat(request, 'audit.view')
  if (g.denied)
    return g.denied
  return compatJson(verifyAuditLogHashChain(g.ctx.teamId))
})

route.get('/api/compliance/evidence', (request: any) => {
  const g = guardCompat(request, 'audit.view')
  if (g.denied)
    return g.denied
  const profile = readCompatQuery(request, 'profile') === 'hipaa' ? 'hipaa' : 'soc2'
  return compatJson(generateComplianceEvidenceBundle(g.ctx.teamId, profile))
})

route.get('/api/enterprise/sso', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson({ sso: getEnterpriseSsoConfig(g.ctx.teamId) })
})

route.put('/api/enterprise/sso', (request: any) => {
  const g = guardCompat(request, 'teams.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.issuerUrl || !body.domain)
    return compatValidationError('issuerUrl', 'issuerUrl and domain are required.')
  const cfg = configureEnterpriseSso({
    provider: (body.provider || 'okta') as any,
    protocol: body.protocol === 'saml2' ? 'saml2' : 'oidc',
    issuerUrl: String(body.issuerUrl),
    domain: String(body.domain),
    enforced: Boolean(body.enforced),
    scimEnabled: Boolean(body.scimEnabled),
    groupRoleMap: (body.groupRoleMap && typeof body.groupRoleMap === 'object') ? body.groupRoleMap : { admins: 'admin', engineers: 'operator' },
  }, g.ctx)
  return compatJson({ sso: cfg })
})

route.post('/api/security/quorum/evaluate', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(evaluateApprovalQuorum({
    requesterEmail: String(body.requesterEmail || g.ctx.actorEmail),
    approverEmails: Array.isArray(body.approverEmails) ? body.approverEmails.map(String) : [],
    requiredApprovals: Number(body.requiredApprovals || 2),
  }))
})

route.post('/api/security/key-rotation/plan', (request: any) => {
  const g = guardCompat(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(planZeroDowntimeKeyRotation({
    keyType: (body.keyType || 'laravel_app_key') as any,
    currentKeyMask: String(body.currentKeyMask || 'base64:****'),
  }))
})

route.post('/api/security/external-secrets/plan', (request: any) => {
  const g = guardCompat(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const localKeys = Array.isArray(body.localKeys)
    ? body.localKeys.map(String)
    : listEnvSecrets(String(body.projectId || 'proj-infrahq-web'), g.ctx.teamId).map(s => s.key)
  return compatJson(buildExternalSecretsSyncPlan({
    provider: (body.provider || 'aws-secrets-manager') as any,
    projectId: String(body.projectId || 'proj-infrahq-web'),
    environment: String(body.environment || 'production'),
    direction: (body.direction || 'bidirectional') as any,
    localKeys,
    remoteKeys: Array.isArray(body.remoteKeys) ? body.remoteKeys.map(String) : [],
  }))
})

route.get('/api/security/waf-packs', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson({ packs: listWafRulePacks(g.ctx.teamId) })
})

route.patch('/api/security/waf-packs/{packId}', (request: any) => {
  const g = guardCompat(request, 'waf.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson({ packs: toggleWafRulePack(g.ctx.teamId, readCompatParam(request, 'packId'), body, g.ctx) })
})

// --- #904-#913 Pantry Polyglot, Drift/CVE, Canary Upgrades & Recipes ---
route.get('/api/pantry/profiles', () => compatJson({ profiles: listPantryStackProfiles(), recipes: PANTRY_RECIPE_MARKETPLACE }))

route.post('/api/pantry/drift-audit', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const servers = Array.isArray(body.servers) ? body.servers : []
  return compatJson(auditFleetPantryDrift(servers))
})

route.post('/api/pantry/canary-upgrade', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(planRollingCanaryRuntimeUpgrade({
    serverIds: Array.isArray(body.serverIds) ? body.serverIds.map(String) : [],
    pkg: String(body.pkg || 'php'),
    targetVersion: String(body.targetVersion || '8.4.5'),
    healthPath: body.healthPath ? String(body.healthPath) : '/up',
  }))
})

route.post('/api/pantry/systemd-watchdog', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson({
    unit: generateSystemdWatchdogUnit({
      serviceName: String(body.serviceName || 'app'),
      execStart: String(body.execStart || 'bun run start'),
      workingDir: String(body.workingDir || '/var/www/app/current'),
      hostRamMb: Number(body.hostRamMb || 4096),
      ramSharePct: Number(body.ramSharePct || 40),
    }),
  })
})

route.post('/api/pantry/dev-parity', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(exportLocalDevParityBundle({
    framework: (body.framework || 'laravel') as any,
    domain: String(body.domain || 'app.local'),
    envKeys: Array.isArray(body.envKeys) ? body.envKeys.map(String) : ['APP_KEY', 'DATABASE_URL', 'REDIS_URL'],
    database: body.database as any,
  }))
})

// --- #894-#903 Live Execution, SSH Cast, Backup Drills & Cert Audit ---
route.post('/api/cloud-ops/hetzner/{kind}', async (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const kind = readCompatParam(request, 'kind') as any
  if (!['firewall', 'volume', 'floating_ip', 'load_balancer'].includes(kind))
    return compatValidationError('kind', 'Unsupported Hetzner resource kind.')
  const body = readCompatBody(request)
  return compatJson(await provisionHetznerInfraResource(kind, body as any))
})

route.post('/api/cloud-ops/atomic-health-gate', async (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(await executeAtomicReleaseWithHealthGate({
    releaseId: String(body.releaseId || 'rel-next'),
    previousReleaseId: String(body.previousReleaseId || 'rel-prev'),
    healthUrl: String(body.healthUrl || 'https://infrahq.org/health'),
    requiredConsecutivePasses: Number(body.requiredConsecutivePasses || 3),
    probeFn: body.simulateFail ? async () => ({ ok: false, status: 502, latencyMs: 12 }) : async () => ({ ok: true, status: 200, latencyMs: 18 }),
  }))
})

route.post('/api/cloud-ops/canary-gate', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(evaluateCanaryTrafficGate({
    currentWeightPct: Number(body.currentWeightPct || 10),
    errorRatePct: Number(body.errorRatePct || 0.1),
    p95LatencyMs: Number(body.p95LatencyMs || 95),
  }))
})

route.get('/api/ssh/recordings', (request: any) => {
  const g = guardCompat(request, 'audit.view')
  if (g.denied)
    return g.denied
  return compatJson({ recordings: listSshSessionRecordings(g.ctx.teamId, readCompatQuery(request, 'serverId') || undefined) })
})

route.post('/api/ssh/recordings', (request: any) => {
  const g = guardCompat(request, 'servers.ssh')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson({
    recording: recordSshSessionCast({
      teamId: g.ctx.teamId,
      serverId: String(body.serverId || 'srv-1'),
      actorEmail: g.ctx.actorEmail,
      command: String(body.command || 'uptime'),
      stdout: String(body.stdout || 'up 14 days'),
      stderr: body.stderr ? String(body.stderr) : undefined,
      durationMs: Number(body.durationMs || 120),
    }),
  }, 201)
})

route.post('/api/backups/drill-plan', (request: any) => {
  const g = guardCompat(request, 'backups.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(buildDatabaseBackupAndRestoreDrill({
    engine: (body.engine || 'postgres') as any,
    dbName: String(body.dbName || 'production'),
    bucket: String(body.bucket || 'infrahq-backups'),
    region: body.region ? String(body.region) : 'us-east-1',
  }))
})

route.post('/api/dns/cert-audit', async (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const domains = Array.isArray(body.domains) ? body.domains.map(String) : []
  return compatJson(await auditDomainCertificatesExpiry(domains))
})

// --- #951-#958 FinOps Intelligence & Reliability ---
route.get('/api/finops/arbitrage', async (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const snap = await getFleetSnapshot({ teamId: g.ctx.teamId })
  return compatJson(analyzeCrossCloudArbitrage(snap.resources))
})

route.post('/api/finops/anomaly-check', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const series = Array.isArray(body.dailySpendCents) ? body.dailySpendCents.map(Number) : [320, 340, 310, 350]
  return compatJson(detectSpendAnomaly(series))
})

route.post('/api/finops/staging-sleep', (request: any) => {
  const g = guardCompat(request, 'billing.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const envs = listEnvironments(g.ctx.teamId)
  return compatJson(buildStagingSleepSchedule({
    environmentId: String(body.environmentId || envs[0]?.id || 'env-staging'),
    sleepCron: body.sleepCron ? String(body.sleepCron) : undefined,
    wakeCron: body.wakeCron ? String(body.wakeCron) : undefined,
    estimatedMonthlyCents: Number(body.estimatedMonthlyCents || 4500),
  }))
})

route.post('/api/ops/postmortem-draft', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(generatePostmortemDraft({
    incidentTitle: String(body.incidentTitle || 'Production Latency Spike'),
    deploymentId: body.deploymentId ? String(body.deploymentId) : undefined,
    commitSha: body.commitSha ? String(body.commitSha) : undefined,
    rollbackToSha: body.rollbackToSha ? String(body.rollbackToSha) : undefined,
    topErrorMessage: body.topErrorMessage ? String(body.topErrorMessage) : undefined,
    durationMinutes: Number(body.durationMinutes || 4),
  }))
})

route.post('/api/ops/failover-drill', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const regions = Array.isArray(body.regions)
    ? body.regions
    : [
        { region: 'us-east-1', provider: 'aws', latencyMs: 18, healthy: true },
        { region: 'fsn1', provider: 'hetzner', latencyMs: 24, healthy: true },
        { region: 'europe-west3', provider: 'gcp', latencyMs: 29, healthy: true },
      ]
  return compatJson(simulateMultiRegionFailoverDrill(regions))
})

// --- #960-#966 HQ Release Markers, Regression Guard & AI Incident Ops ---
route.post('/api/hq/release-markers', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(emitDeployReleaseMarkersAcrossHq({
    teamId: g.ctx.teamId,
    projectSlug: String(body.projectSlug || 'infrahq-web'),
    deploymentId: String(body.deploymentId || `dep-${Date.now().toString(36)}`),
    commitSha: String(body.commitSha || 'a1b2c3d'),
    environment: String(body.environment || 'production'),
    actorEmail: g.ctx.actorEmail,
  }))
})

route.post('/api/hq/bughq-regression-guard', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(evaluateBugHqRegressionGuard({
    deploymentId: String(body.deploymentId || 'dep-latest'),
    releaseSha: String(body.releaseSha || 'a1b2c3d'),
    baselineErrorRatePerMin: Number(body.baselineErrorRatePerMin ?? 0.5),
    currentErrorRatePerMin: Number(body.currentErrorRatePerMin ?? 0.5),
    minutesSinceDeploy: Number(body.minutesSinceDeploy ?? 5),
  }))
})

route.post('/api/ai/investigate-incident', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(investigateDeploymentOrCrashIncident({
    deploymentId: body.deploymentId ? String(body.deploymentId) : undefined,
    framework: body.framework ? String(body.framework) : undefined,
    logs: String(body.logs || ''),
    gitDiffSummary: body.gitDiffSummary ? String(body.gitDiffSummary) : undefined,
  }))
})

route.post('/api/ai-gateway/guardrail', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(evaluateAiGatewayBudgetGuardrail({
    projectId: String(body.projectId || 'proj-infrahq-web'),
    spentUsd: Number(body.spentUsd ?? 0),
    monthlyCapUsd: Number(body.monthlyCapUsd ?? 100),
    primaryProvider: (body.primaryProvider || 'anthropic') as any,
    rateLimited: Boolean(body.rateLimited),
  }))
})

route.post('/api/hq/support-escalate', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(buildSupportHqEscalationTicket({
    teamId: g.ctx.teamId,
    subject: String(body.subject || 'Deployment failure diagnostics'),
    resourceType: (body.resourceType || 'deployment') as any,
    resourceId: String(body.resourceId || 'dep-1'),
    sanitizedLogs: String(body.sanitizedLogs || ''),
    region: body.region ? String(body.region) : undefined,
  }), 201)
})

// --- #968-#971 CI/CD OIDC Workflows, Terraform HCL Export, Self-Host Installer & SDKs ---
route.get('/api/export/terraform', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return new Response(exportWorkspaceTerraformHcl(g.ctx.teamId), {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
})

route.get('/api/export/workflow', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const ci = readCompatQuery(request, 'ci') || 'github'
  const slug = readCompatQuery(request, 'project') || 'infrahq-web'
  const mode = (readCompatQuery(request, 'mode') || 'infrahq') as any
  const host = normalizeBaseHost(request)
  const yaml = ci === 'gitlab'
    ? generateGitLabCiOidcPipeline({ projectSlug: slug, baseUrl: host })
    : generateGitHubActionsOidcWorkflow({ projectSlug: slug, mode, baseUrl: host })
  return new Response(yaml, {
    status: 200,
    headers: { 'content-type': 'text/yaml; charset=utf-8' },
  })
})

route.get('/install.sh', (request: any) => new Response(generateSelfHostInstallScript(normalizeBaseHost(request)), {
  status: 200,
  headers: { 'content-type': 'text/x-shellscript; charset=utf-8' },
}))

route.get('/api/sdk/manifest', (request: any) => conditionalJsonResponse(request, buildSdkGeneratorManifest(normalizeBaseHost(request))))

// --- Round 11 Next-Gen PaaS Differentiator Routes (#1009-#1021) ---
route.post('/api/tunnels/{tunnelId}/replay', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(buildTunnelWebhookReplayPlan(
    readCompatParam(request, 'tunnelId'),
    String(body.requestId || ''),
    String(body.localTargetUrl || 'http://127.0.0.1:3000'),
    g.ctx.teamId,
  ))
})

route.post('/api/databases/pr-branch-plan', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(planPrEphemeralDbBranch({
    parentDbName: String(body.parentDbName || 'production'),
    prNumber: Number(body.prNumber || 42),
    engine: (body.engine || 'postgres') as any,
    sampleSeedSql: body.sampleSeedSql ? String(body.sampleSeedSql) : undefined,
  }))
})

route.post('/api/edge/origin-pool', (request: any) => {
  const g = guardCompat(request, 'domains.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(buildActiveActiveOriginPool({
    domain: String(body.domain || 'app.infrahq.org'),
    origins: Array.isArray(body.origins)
      ? body.origins
      : [
          { id: 'hz-1', provider: 'hetzner', region: 'fsn1', host: 'eu.infrahq.org', weight: 80, healthy: true },
          { id: 'aws-1', provider: 'aws', region: 'us-east-1', host: 'us.infrahq.org', weight: 20, healthy: true },
        ],
  }))
})

route.get('/api/storage/objects', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const provider = (readCompatQuery(request, 'provider') || 'cloudflare-r2') as any
  const bucket = readCompatQuery(request, 'bucket') || 'infrahq-assets'
  const prefix = readCompatQuery(request, 'prefix') || ''
  return conditionalJsonResponse(request, listObjectStorageObjects({ provider, bucket, prefix }))
})

route.post('/api/storage/presign', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(mintStorageStudioPresignedUrl({
    bucket: String(body.bucket || 'infrahq-assets'),
    key: String(body.key || 'assets/app.js'),
    region: body.region ? String(body.region) : 'us-east-1',
    method: body.method === 'PUT' ? 'PUT' : 'GET',
    expiresSec: Number(body.expiresSec || 900),
  }))
})

route.post('/api/security/firewall-drift', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(diffMultiCloudFirewallDrift({
    serverName: String(body.serverName || 'web-01'),
    provider: (body.provider || 'hetzner') as any,
    desiredPorts: Array.isArray(body.desiredPorts) ? body.desiredPorts.map(Number) : [22, 80, 443, 51820],
    liveOpenRules: Array.isArray(body.liveOpenRules) ? body.liveOpenRules : [{ port: 22, cidr: '0.0.0.0/0' }, { port: 80, cidr: '0.0.0.0/0' }, { port: 443, cidr: '0.0.0.0/0' }],
  }))
})

route.get('/api/projects/{project}/parity-matrix', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const matrix = buildEnvironmentParityMatrix(readCompatParam(request, 'project'), g.ctx.teamId)
  return matrix ? conditionalJsonResponse(request, matrix) : compatJson({ error: 'Project not found' }, 404)
})

route.get('/api/status/{slug}', (request: any) => {
  return conditionalJsonResponse(request, buildPublicProjectStatusPage(readCompatParam(request, 'slug')))
})

route.get('/status/{slug}', (request: any) => {
  const data = buildPublicProjectStatusPage(readCompatParam(request, 'slug'))
  const html = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${data.name} Status</title>`,
    '<style>body{font-family:system-ui,-apple-system,sans-serif;background:#0f0e0d;color:#f5f2ed;max-width:760px;margin:48px auto;padding:0 20px}h1{margin:0 0 8px}.card{background:#1b1814;border:1px solid #2e2822;border-radius:12px;padding:18px;margin-bottom:16px}.ok{color:#34d399;font-family:monospace;font-size:13px}.muted{color:#a8a29e;font-size:13px;font-family:monospace}</style></head><body>',
    `<div class="card"><h1>${data.name}</h1><p class="ok">${data.overallStatus.toUpperCase()} · ${data.uptime90dPct}% 90d uptime</p><p class="muted">Updated ${data.updatedAt}</p></div>`,
    `<div class="card"><h3>Environments (${data.components.length})</h3>${data.components.map(c => `<p><strong>${c.name}</strong> <span class="muted">${c.url}</span> <span class="ok">${c.status}</span></p>`).join('')}</div>`,
    '</body></html>',
  ].join('')
  return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
})

route.post('/api/finops/preflight', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(evaluateDeploymentCostPreFlight({
    provider: (body.provider || 'hetzner') as any,
    instanceType: String(body.instanceType || 'cax21'),
    includeNatGateway: Boolean(body.includeNatGateway),
    currentMonthlySpendCents: Number(body.currentMonthlySpendCents || 0),
    teamId: g.ctx.teamId,
  }))
})

route.get('/api/clouds/credential-health', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson({ credentials: inspectLocalCredentialHealth() })
})
