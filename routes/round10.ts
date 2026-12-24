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
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { route } from '@stacksjs/router'
import { evaluateAiGatewayBudgetGuardrail, investigateDeploymentOrCrashIncident } from '../app/Services/AiCopilotService'
import { inspectLocalCredentialHealth } from '../app/Desktop/local-discovery'
import { isCron } from '../app/Support/cron'
import { configureSso, describeSso, disableSso, verifySsoDomain } from '../app/Services/SsoService'
import { publicStatusPage, renderStatusPage, setPublicStatusPage } from '../app/Services/PublicStatusService'
import { teamCloudAccess } from '../app/Services/CloudAccountAccess'
import { buildAwsS3PresignedUrl,
  listS3Objects, checkReleaseHealth, evaluateCanaryTrafficGate, provisionHetznerInfraResource } from '../app/Services/CloudRuntimeEngineService'
import { compatJson, compatValidationError, conditionalJsonResponse, guardCompat, missingInput, normalizeBaseHost, readCompatBody, readCompatParam, readCompatQuery } from '../app/Services/Compat/CompatHttp'
import {
  buildActiveActiveOriginPool,
  buildEnvironmentParityMatrix,
  buildTunnelWebhookReplayPlan,
  diffMultiCloudFirewallDrift,
  evaluateDeploymentCostPreFlight,
  planPrEphemeralDbBranch,
} from '../app/Services/NextGenPaaSService'
import { buildSdkGeneratorManifest, exportWorkspaceTerraformHcl, generateGitHubActionsOidcWorkflow, generateGitLabCiOidcPipeline } from '../app/Services/DevWorkflowExportService'
import { auditDomainCertificatesExpiry, MAX_AUDITED_DOMAINS } from '../app/Services/DnsProviderService'
import {
  buildExternalSecretsSyncPlan,
  evaluateApprovalQuorum,
  generateComplianceEvidenceBundle,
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
import { eventStreamResponse } from '../app/Support/event-stream'
import { activeRealtimeChannelStats, currentRealtimePosition, getRealtimeChannelHistory, subscribeRealtimeChannel } from '../app/Support/realtime-bus'
import { getEnvironment, getStateDb, listEnvSecrets, listServers, recordAuditLog } from '../app/Support/state-store'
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
  const oneshot = readCompatQuery(request, 'oneshot') === '1'
  return eventStreamResponse((stream) => {
    // The id lets a browser that reconnects ask for what it missed and nothing else.
    stream.send('connected', { teamId: g.ctx.teamId, channels, resumedAfter: lastEventId || null, ts: new Date().toISOString() }, currentRealtimePosition())
    if (lastEventId || oneshot) {
      channels
        .flatMap(channel => getRealtimeChannelHistory(channel, lastEventId))
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
        .forEach(message => stream.send(message.event, message.data, message.id))
    }
    if (oneshot) {
      stream.close()
      return
    }
    for (const channel of channels)
      stream.onClose(subscribeRealtimeChannel(channel, message => stream.send(message.event, message.data, message.id)))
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
  const g = guardCompat(request, 'teams.manage')
  if (g.denied)
    return g.denied
  return compatJson({ sso: describeSso(g.ctx.teamId) })
})

route.put('/api/enterprise/sso', (request: any) => {
  const g = guardCompat(request, 'sso.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (body.protocol && body.protocol !== 'oidc')
    return compatValidationError('protocol', 'InfraHQ signs people in with OpenID Connect. SAML is not supported.')
  const res = configureSso({
    issuerUrl: String(body.issuerUrl || ''),
    clientId: String(body.clientId || ''),
    clientSecret: body.clientSecret ? String(body.clientSecret) : undefined,
    domain: String(body.domain || ''),
    enforced: typeof body.enforced === 'boolean' ? body.enforced : undefined,
    groupRoleMap: body.groupRoleMap && typeof body.groupRoleMap === 'object' ? body.groupRoleMap : undefined,
  }, g.ctx)
  if (!res.ok)
    return res.field ? compatValidationError(res.field, res.error) : compatJson({ message: res.error }, res.status)
  return compatJson({ sso: res.sso })
})

route.delete('/api/enterprise/sso', (request: any) => {
  const g = guardCompat(request, 'sso.manage')
  if (g.denied)
    return g.denied
  disableSso(g.ctx)
  return compatJson({ sso: describeSso(g.ctx.teamId) })
})

route.post('/api/enterprise/sso/verify-domain', async (request: any) => {
  const g = guardCompat(request, 'sso.manage')
  if (g.denied)
    return g.denied
  const res = await verifySsoDomain(g.ctx)
  return res.ok ? compatJson({ sso: res.sso }) : compatJson({ message: res.error }, res.status)
}).rateLimit(20, 'minute')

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
    : listEnvSecrets(String(body.projectId || ''), g.ctx.teamId).map(s => s.key)
  return compatJson(buildExternalSecretsSyncPlan({
    provider: (body.provider || 'aws-secrets-manager') as any,
    projectId: String(body.projectId || ''),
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
  const missing = missingInput(body, { servers: 'Send the servers with the versions installed on them.' })
  if (missing)
    return missing
  return compatJson(auditFleetPantryDrift(Array.isArray(body.servers) ? body.servers : []))
})

route.post('/api/pantry/canary-upgrade', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const missing = missingInput(body, { serverIds: 'Name the servers to upgrade.', pkg: 'Name the package to upgrade.', targetVersion: 'Name the version to upgrade to.' })
  if (missing)
    return missing
  return compatJson(planRollingCanaryRuntimeUpgrade({
    serverIds: Array.isArray(body.serverIds) ? body.serverIds.map(String) : [],
    pkg: String(body.pkg),
    targetVersion: String(body.targetVersion),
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
    envKeys: Array.isArray(body.envKeys) ? body.envKeys.map(String) : [],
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
  if (!body.name)
    return compatValidationError('name', 'A name is required.')
  const account = teamCloudAccess(g.ctx.teamId, 'hetzner', body.accountId ? String(body.accountId) : undefined)
  if (!account.ok)
    return compatJson({ ok: false, error: account.error }, 422)
  const made = await provisionHetznerInfraResource(kind, {
    name: String(body.name),
    location: body.location ? String(body.location) : undefined,
    sizeGb: body.sizeGb ? Number(body.sizeGb) : undefined,
    rules: Array.isArray(body.rules) ? body.rules : undefined,
  }, account.access.token)
  recordAuditLog({ teamId: g.ctx.teamId, actor: g.ctx.actorEmail, role: g.ctx.role, action: made.ok ? 'cloud.hetzner_resource_created' : 'cloud.hetzner_resource_failed', targetType: kind, targetId: made.ok ? made.resourceId : String(body.name), metadata: {} })
  return compatJson(made, made.ok ? 201 : 502)
})

route.post('/api/cloud-ops/atomic-health-gate', async (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.healthUrl)
    return compatValidationError('healthUrl', 'The address to check is required.')
  return compatJson(await checkReleaseHealth({ healthUrl: String(body.healthUrl), requiredConsecutivePasses: Number(body.requiredConsecutivePasses) || 3 }))
})

route.post('/api/cloud-ops/canary-gate', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const missing = missingInput(body, { currentWeightPct: 'Send the share of traffic it has now.', errorRatePct: 'Send the measured error rate.', p95LatencyMs: 'Send the measured latency.' })
  if (missing)
    return missing
  return compatJson(evaluateCanaryTrafficGate({
    currentWeightPct: Number(body.currentWeightPct),
    errorRatePct: Number(body.errorRatePct),
    p95LatencyMs: Number(body.p95LatencyMs),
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
  if (!body.command || !listServers(g.ctx.teamId).some(server => server.id === body.serverId))
    return compatValidationError('serverId', 'Name the server and the command that was run.')
  return compatJson({
    recording: recordSshSessionCast({
      teamId: g.ctx.teamId,
      serverId: String(body.serverId),
      actorEmail: g.ctx.actorEmail,
      command: String(body.command),
      stdout: String(body.stdout || ''),
      stderr: body.stderr ? String(body.stderr) : undefined,
      durationMs: Number(body.durationMs || 0),
    }),
  }, 201)
})

route.post('/api/backups/drill-plan', (request: any) => {
  const g = guardCompat(request, 'backups.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const missing = missingInput(body, { dbName: 'Name the database.', bucket: 'Name the bucket that holds its backups.' })
  if (missing)
    return missing
  return compatJson(buildDatabaseBackupAndRestoreDrill({
    engine: (body.engine || 'postgres') as any,
    dbName: String(body.dbName),
    bucket: String(body.bucket),
    region: body.region ? String(body.region) : 'us-east-1',
  }))
})

route.post('/api/dns/cert-audit', async (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const domains = Array.isArray(body.domains) ? body.domains.map(String) : []
  if (domains.length > MAX_AUDITED_DOMAINS)
    return compatValidationError('domains', `Check at most ${MAX_AUDITED_DOMAINS} domains at a time.`)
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
  const missing = missingInput(body, { dailySpendCents: 'Send what was spent each day, in cents.' })
  if (missing)
    return missing
  return compatJson(detectSpendAnomaly([body.dailySpendCents].flat().map(Number)))
})

route.post('/api/finops/staging-sleep', (request: any) => {
  const g = guardCompat(request, 'billing.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const missing = missingInput(body, { environmentId: 'Name the environment.' })
  if (missing)
    return missing
  const env = getEnvironment(String(body.environmentId), g.ctx.teamId)
  if (!env)
    return compatJson({ message: 'Environment not found' }, 404)
  if ([body.sleepCron, body.wakeCron].some(cron => cron && !isCron(String(cron))))
    return compatValidationError('sleepCron', 'Write both times as cron expressions, such as 0 20 * * 1-5.')
  return compatJson(buildStagingSleepSchedule({
    environmentId: env.id,
    sleepCron: body.sleepCron ? String(body.sleepCron) : undefined,
    wakeCron: body.wakeCron ? String(body.wakeCron) : undefined,
    estimatedMonthlyCents: env.monthlyEstimateCents,
  }))
})

route.post('/api/ops/postmortem-draft', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const missing = missingInput(body, { incidentTitle: 'Say what happened.', durationMinutes: 'Say how many minutes it lasted.' })
  if (missing)
    return missing
  return compatJson(generatePostmortemDraft({
    incidentTitle: String(body.incidentTitle),
    deploymentId: body.deploymentId ? String(body.deploymentId) : undefined,
    commitSha: body.commitSha ? String(body.commitSha) : undefined,
    rollbackToSha: body.rollbackToSha ? String(body.rollbackToSha) : undefined,
    topErrorMessage: body.topErrorMessage ? String(body.topErrorMessage) : undefined,
    durationMinutes: Number(body.durationMinutes),
  }))
})

route.post('/api/ops/failover-drill', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const missing = missingInput(body, { regions: 'Send the regions to weigh up, the current one first.' })
  if (missing)
    return missing
  return compatJson(simulateMultiRegionFailoverDrill(Array.isArray(body.regions) ? body.regions : []))
})

// --- #960-#966 HQ Release Markers, Regression Guard & AI Incident Ops ---
route.post('/api/hq/release-markers', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const missing = missingInput(body, { projectSlug: 'Name the project.', deploymentId: 'Name the deployment.', commitSha: 'Name the commit that was released.' })
  if (missing)
    return missing
  return compatJson(emitDeployReleaseMarkersAcrossHq({
    teamId: g.ctx.teamId,
    projectSlug: String(body.projectSlug),
    deploymentId: String(body.deploymentId),
    commitSha: String(body.commitSha),
    environment: String(body.environment || 'production'),
    actorEmail: g.ctx.actorEmail,
  }))
})

route.post('/api/hq/bughq-regression-guard', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const missing = missingInput(body, { deploymentId: 'Name the deployment.', releaseSha: 'Name the commit that was released.', baselineErrorRatePerMin: 'Send the errors per minute from before the release.', currentErrorRatePerMin: 'Send the errors per minute now.', minutesSinceDeploy: 'Say how many minutes ago it was released.' })
  if (missing)
    return missing
  return compatJson(evaluateBugHqRegressionGuard({
    deploymentId: String(body.deploymentId),
    releaseSha: String(body.releaseSha),
    baselineErrorRatePerMin: Number(body.baselineErrorRatePerMin),
    currentErrorRatePerMin: Number(body.currentErrorRatePerMin),
    minutesSinceDeploy: Number(body.minutesSinceDeploy),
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
    projectId: String(body.projectId || ''),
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
  const missing = missingInput(body, { subject: 'Say what the ticket is about.', resourceId: 'Name what the ticket is about.' })
  if (missing)
    return missing
  return compatJson(buildSupportHqEscalationTicket({
    teamId: g.ctx.teamId,
    subject: String(body.subject),
    resourceType: (body.resourceType || 'deployment') as any,
    resourceId: String(body.resourceId),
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
  const slug = readCompatQuery(request, 'project')
  if (!slug)
    return compatValidationError('project', 'Name the project.')
  const host = normalizeBaseHost(request)
  const branch = readCompatQuery(request, 'branch') || undefined
  if (![slug, branch ?? 'main'].every(value => /^[\w./-]+$/.test(value)))
    return compatValidationError('project', 'The project and branch may only hold letters, digits, dots, dashes, underscores and slashes.')
  const yaml = ci === 'gitlab'
    ? generateGitLabCiOidcPipeline({ projectSlug: slug, branch, baseUrl: host })
    : generateGitHubActionsOidcWorkflow({ projectSlug: slug, branch, baseUrl: host })
  return new Response(yaml, {
    status: 200,
    headers: { 'content-type': 'text/yaml; charset=utf-8' },
  })
})

route.get('/install.sh', () => new Response(readFileSync(join(import.meta.dir, '../scripts/install.sh'), 'utf8'), {
  headers: { 'content-type': 'text/x-shellscript; charset=utf-8', 'cache-control': 'public, max-age=300' },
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
  const missing = missingInput(body, { parentDbName: 'Name the database to branch from.', prNumber: 'Name the pull request.' })
  if (missing)
    return missing
  return compatJson(planPrEphemeralDbBranch({
    parentDbName: String(body.parentDbName),
    prNumber: Number(body.prNumber),
    engine: (body.engine || 'postgres') as any,
    sampleSeedSql: body.sampleSeedSql ? String(body.sampleSeedSql) : undefined,
  }))
})

route.post('/api/edge/origin-pool', (request: any) => {
  const g = guardCompat(request, 'domains.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const missing = missingInput(body, { domain: 'Name the domain.', origins: 'Send the servers behind it.' })
  if (missing)
    return missing
  return compatJson(buildActiveActiveOriginPool({
    domain: String(body.domain),
    origins: Array.isArray(body.origins) ? body.origins : [],
  }))
})

/** An S3 bucket named in a request, with the workspace's own keys to it. */
function requestedBucket(teamId: string, input: { bucket: string, region: string, accountId?: string }) {
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(input.bucket))
    return { refused: compatValidationError('bucket', 'Name a bucket of 3 to 63 lowercase letters, digits and dashes.') }
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(input.region))
    return { refused: compatValidationError('region', 'Name an AWS region, such as eu-central-1.') }
  const account = teamCloudAccess(teamId, 'aws', input.accountId)
  if (!account.ok)
    return { refused: compatJson({ ok: false, error: account.error }, 422) }
  if (account.access.kind !== 'keys')
    return { refused: compatJson({ ok: false, error: 'This account signs in with a CLI profile. Connect one with an access key to reach its buckets.' }, 422) }
  return { bucket: input.bucket, region: input.region, keys: account.access.keys }
}

route.get('/api/storage/objects', async (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const provider = readCompatQuery(request, 'provider') || 'aws-s3'
  if (provider !== 'aws-s3')
    return compatJson({ ok: false, error: 'InfraHQ can list AWS S3 buckets only.' }, 422)
  const target = requestedBucket(g.ctx.teamId, {
    bucket: readCompatQuery(request, 'bucket') || '',
    region: readCompatQuery(request, 'region') || 'us-east-1',
    accountId: readCompatQuery(request, 'accountId') || undefined,
  })
  if (target.refused)
    return target.refused
  const prefix = readCompatQuery(request, 'prefix') || ''
  const listing = await listS3Objects({ ...target, prefix })
  if (!listing.ok)
    return compatJson(listing, 502)
  return conditionalJsonResponse(request, { provider, bucket: target.bucket, prefix, objects: listing.objects, truncated: listing.truncated })
})

route.post('/api/storage/presign', (request: any) => {
  // The address works for anyone who has it, so making one takes the right to hand out what is behind it.
  const g = guardCompat(request, 'secrets.export')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const key = String(body.key || '')
  if (!key)
    return compatValidationError('key', 'Name the object.')
  const target = requestedBucket(g.ctx.teamId, { bucket: String(body.bucket || ''), region: String(body.region || 'us-east-1'), accountId: body.accountId ? String(body.accountId) : undefined })
  if (target.refused)
    return target.refused
  const method = body.method === 'PUT' ? 'PUT' : 'GET'
  const signed = buildAwsS3PresignedUrl({ ...target, key, method, expiresSec: Number(body.expiresSec || 900) })
  recordAuditLog({ teamId: g.ctx.teamId, actor: g.ctx.actorEmail, role: g.ctx.role, action: 'storage.url_signed', targetType: 's3_object', targetId: `${target.bucket}/${key}`, metadata: { method, expiresSec: signed.expiresSec } })
  return compatJson(signed)
})

route.post('/api/security/firewall-drift', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const missing = missingInput(body, {
    serverName: 'Name the server.',
    desiredPorts: 'List the ports that should be open.',
    liveOpenRules: 'List the rules that are in force now.',
  })
  if (missing)
    return missing
  return compatJson(diffMultiCloudFirewallDrift({
    serverName: String(body.serverName),
    provider: body.provider || 'hetzner',
    desiredPorts: [body.desiredPorts].flat().map(Number),
    liveOpenRules: Array.isArray(body.liveOpenRules) ? body.liveOpenRules : [],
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
  const data = publicStatusPage(readCompatParam(request, 'slug'))
  return data ? conditionalJsonResponse(request, data) : compatJson({ message: 'No status page here' }, 404)
})

route.get('/status/{slug}', (request: any) => {
  const data = publicStatusPage(readCompatParam(request, 'slug'))
  const headers = { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff' }
  return data
    ? new Response(renderStatusPage(data), { status: 200, headers })
    : new Response('<!doctype html><html lang="en"><title>Not found</title><p>There is no status page here.</p></html>', { status: 404, headers })
})

route.put('/api/projects/{project}/status-page', (request: any) => {
  const g = guardCompat(request, 'domains.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const res = setPublicStatusPage(readCompatParam(request, 'project'), body.enabled === true, g.ctx)
  return res.ok ? compatJson(res) : compatJson({ message: res.error }, res.status)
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
