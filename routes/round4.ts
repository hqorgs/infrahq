/**
 * Modular Round 4 & 5 Routes (`routes/round4.ts`):
 *   - 1-Click HQ Stack Provisioning, Verify All, Key Rotation, Teardown
 *   - InfraHQ Self-Dogfooding Observability Matrix, Usage Summary & First-Party /_hq/a.js Proxy
 *   - Turborepo/Bun Remote Build Cache (/v8/artifacts/:hash)
 *   - Guarded Database Studio SQL Runner, Slow Query Advisor, Environment Diff
 *   - AI FinOps Gateway Metering, Drain3 Log Clustering, Policy-as-Code Admission
 *   - 30-App Self-Hosted Marketplace Blueprints, Multi-Framework OSCAL Export, MCP OAuth 2.1 Discovery
 *   - Public /docs and /changelog routes
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HqServiceSlug } from '../app/Support/state-store'
import { secureJsonResponse } from '../app/Middleware/PlatformSecurityMiddleware'
import { route } from '@stacksjs/router'
import { mayUseHostCredentials } from '../app/Services/InfraInventoryService'
import {
  buildUnifiedWarRoomTimeline,
  computeDoraMetrics,
  detectSpendAnomalyZScore,
  scanDanglingDnsRecords,
} from '../app/Services/ReliabilityFinOpsMoatService'
import { getStorageDialectInfo } from '../app/Support/storage-dialect'
import {
  buildPitrRestorePlan,
  computePgTuneConfig,
  detectAffectedMonorepoProjects,
  evaluateCanaryHealthStep,
  getRemoteCacheArtifact,
  putRemoteCacheArtifact,
} from '../app/Services/CloudRuntimeEngineService'
import {
  analyzeSlowQueriesAndIndexes,
  clusterLogPatterns,
  diffEnvironmentsSideBySide,
  evaluatePolicyAdmission,
  meterAndGuardAiGateway,
  planExternalSecretsSync,
} from '../app/Services/DevDatabaseAndAiService'
import { executeGuardedStudioQuery } from '../app/Services/DatabaseStudioService'
import {
  auditSbomLicenses,
  buildChatOpsApprovalPayload,
  buildMcpOAuthProtectedResourceMetadata,
  buildMultiFrameworkOscalExport,
  computeCronNextRuns,
  estimateRegionCarbonFootprint,
  generateGitHubOidcActionYaml,
  generateInfraHqTerraformHcl,
  planCompetitorMigration,
  SELF_HOSTED_MARKETPLACE_BLUEPRINTS,
} from '../app/Services/EnterpriseAndEcosystemService'
import {
  provisionFullHqStack,
  provisionSingleHqService,
  rotateHqServiceKeys,
  teardownHqService,
  verifyAllHqConnections,
} from '../app/Services/HqProvisioningService'
import {
  getFleetSnapshot,
  getLocalCloudDiscoveryStatus,
  saveLocalCloudSelection,
} from '../app/Services/InfraInventoryService'
import {
  getSelfObservabilityMatrix,
  getSelfUsageSummary,
  trackOwnUsageEvent,
} from '../app/Services/SelfTelemetryService'
import { listBackupSnapshots, verifyAuditLogChain } from '../app/Support/state-store'
import { authorizeRequest } from '../app/Support/team-permissions'

function jsonRes(data: unknown, status = 200): Response {
  return secureJsonResponse(data, status)
}

function getBody(request: any): Record<string, any> {
  return (typeof request?.all === 'function' ? request.all() : request?.jsonBody || {}) as Record<string, any>
}

// ---------------------------------------------------------------------------
// Public Discovery: MCP OAuth 2.1, First-Party AnalyticsHQ Proxy, Docs & Changelog
// ---------------------------------------------------------------------------
route.get('/.well-known/oauth-protected-resource', () => {
  const origin = (process.env.APP_URL || 'https://infrahq.org').replace(/\/+$/, '')
  return jsonRes(buildMcpOAuthProtectedResourceMetadata(origin))
})

route.get('/_hq/a.js', () => {
  const analyticsUrl = (process.env.ANALYTICSHQ_URL || 'https://analyticshq.org').replace(/\/+$/, '')
  const js = `/* InfraHQ First-Party AnalyticsHQ Proxy */\n(function(){if(navigator.doNotTrack==="1")return;var s=document.currentScript;var id=s&&s.getAttribute("data-site");if(!id)return;fetch("/api/self/telemetry",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({event:"page.view",source:"web",meta:{siteId:id,path:location.pathname,upstream:"${analyticsUrl}"}}),keepalive:true}).catch(function(){});})();\n`
  return new Response(js, {
    status: 200,
    headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=300' },
  })
})

route.view('/docs', 'docs/index')
route.view('/changelog', 'changelog')
route.view('/demo', 'dashboard/index')
route.view('/dashboard/fleet', 'dashboard/index')
route.view('/dashboard/security', 'dashboard/posture')
route.view('/dashboard/settings', 'dashboard/settings')
route.view('/dashboard/studio', 'dashboard/studio')
route.view('/dashboard/marketplace', 'dashboard/marketplace')
route.view('/dashboard/governance', 'dashboard/governance')
route.view('/dashboard/ai-gateway', 'dashboard/ai-gateway')
route.view('/dashboard/agency', 'dashboard/agency')
route.view('/tools/migrate', 'tools/migrate')
route.view('/compare/railway', 'compare/railway')
route.view('/compare/coolify', 'compare/coolify')
route.view('/compare/render', 'compare/render')
route.view('/compare/fly-io', 'compare/fly-io')

route.get('/install.sh', () => {
  const scriptPath = join(process.cwd(), 'scripts', 'install.sh')
  const body = existsSync(scriptPath)
    ? readFileSync(scriptPath, 'utf8')
    : '#!/usr/bin/env bash\necho "InfraHQ installer not found"\nexit 1\n'
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/x-shellscript; charset=utf-8', 'cache-control': 'public, max-age=300' },
  })
})

// ---------------------------------------------------------------------------
// Deep 1-Click HQ Provisioning & Self-Dogfooding Telemetry
// ---------------------------------------------------------------------------
route.post('/api/hq/provision', async (request: any) => {
  const auth = authorizeRequest(request, 'hq.connect')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  const service = String(b.service || '').trim() as HqServiceSlug
  if (!service)
    return jsonRes({ error: 'service is required' }, 400)
  const data = await provisionSingleHqService({
    service,
    projectId: b.projectId ? String(b.projectId) : undefined,
    projectSlug: String(b.projectSlug || 'infrahq'),
    domain: b.domain ? String(b.domain) : undefined,
    url: b.url ? String(b.url) : undefined,
    orgToken: b.orgToken ? String(b.orgToken) : undefined,
    cloudflareZoneId: b.cloudflareZoneId ? String(b.cloudflareZoneId) : undefined,
    cloudflareToken: b.cloudflareToken ? String(b.cloudflareToken) : undefined,
  }, auth.ctx)
  if (!data.ok)
    return jsonRes({ ok: false, error: data.error, data }, 422)
  void trackOwnUsageEvent('hq_addon.enabled', { service }, { teamId: auth.ctx.teamId })
  return jsonRes({ ok: true, data })
}).skipCsrf()

route.post('/api/hq/provision-stack', async (request: any) => {
  const auth = authorizeRequest(request, 'hq.connect')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  const out = await provisionFullHqStack({
    projectId: b.projectId ? String(b.projectId) : undefined,
    projectSlug: String(b.projectSlug || 'infrahq'),
    domain: b.domain ? String(b.domain) : undefined,
    services: Array.isArray(b.services) ? b.services : undefined,
    orgToken: b.orgToken ? String(b.orgToken) : undefined,
    cloudflareZoneId: b.cloudflareZoneId ? String(b.cloudflareZoneId) : undefined,
    cloudflareToken: b.cloudflareToken ? String(b.cloudflareToken) : undefined,
  }, auth.ctx)
  if (out.summary.provisioned)
    void trackOwnUsageEvent('hq_stack.provisioned', { count: out.summary.provisioned }, { teamId: auth.ctx.teamId })
  return jsonRes(out, out.ok ? 200 : 422)
}).skipCsrf()

route.post('/api/hq/verify-all', async (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  return jsonRes(await verifyAllHqConnections(auth.ctx.teamId))
}).skipCsrf()

route.post('/api/hq/rotate', async (request: any) => {
  const auth = authorizeRequest(request, 'hq.connect')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  const data = await rotateHqServiceKeys({
    service: String(b.service || 'bughq') as HqServiceSlug,
    projectId: b.projectId ? String(b.projectId) : undefined,
    projectSlug: String(b.projectSlug || 'infrahq'),
    domain: b.domain ? String(b.domain) : undefined,
    orgToken: b.orgToken ? String(b.orgToken) : undefined,
    cloudflareZoneId: b.cloudflareZoneId ? String(b.cloudflareZoneId) : undefined,
    cloudflareToken: b.cloudflareToken ? String(b.cloudflareToken) : undefined,
  }, auth.ctx)
  return data.ok ? jsonRes({ ok: true, data }) : jsonRes({ ok: false, error: data.error, data }, 422)
}).skipCsrf()

route.post('/api/hq/teardown', (request: any) => {
  const auth = authorizeRequest(request, 'hq.connect')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes(teardownHqService({
    service: String(b.service || '') as HqServiceSlug,
    projectId: b.projectId ? String(b.projectId) : undefined,
  }, auth.ctx))
}).skipCsrf()

route.get('/api/self/observability', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  return jsonRes({ ok: true, data: getSelfObservabilityMatrix(auth.ctx.teamId) })
})

route.get('/api/self/usage', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  return jsonRes({ ok: true, data: getSelfUsageSummary() })
})

route.post('/api/self/telemetry', async (request: any) => {
  const b = getBody(request)
  const event = String(b.event || '').trim().slice(0, 80)
  if (!event)
    return jsonRes({ ok: false, error: 'event required' }, 400)
  const res = await trackOwnUsageEvent(event, (b.meta && typeof b.meta === 'object') ? b.meta : {}, {
    source: String(b.source || 'web').slice(0, 32),
  })
  return jsonRes(res)
}).skipCsrf().rateLimit(120, 'minute')

// ---------------------------------------------------------------------------
// Built-in Turborepo / Bun Remote Build Cache (/v8/artifacts/:hash)
// ---------------------------------------------------------------------------
route.put('/v8/artifacts/{hash}', async (request: any) => {
  const auth = authorizeRequest(request, 'deployments.create')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const hash = String(request?.param?.('hash') || request?.params?.hash || '')
  const raw = typeof request?.arrayBuffer === 'function'
    ? new Uint8Array(await request.arrayBuffer())
    : Buffer.from(JSON.stringify(getBody(request)))
  return jsonRes(putRemoteCacheArtifact(auth.ctx.teamId, hash, raw))
}).skipCsrf()

route.get('/v8/artifacts/{hash}', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const hash = String(request?.param?.('hash') || request?.params?.hash || '')
  const hit = getRemoteCacheArtifact(auth.ctx.teamId, hash)
  if (!hit.hit || !hit.data)
    return jsonRes({ error: 'Artifact not found' }, 404)
  return new Response(Buffer.from(hit.data), {
    status: 200,
    headers: { 'content-type': 'application/octet-stream', 'content-length': String(hit.bytes) },
  })
})

// ---------------------------------------------------------------------------
// Database Studio, Environment Diff, AI Gateway, Policy-as-Code, OSCAL & Marketplace
// ---------------------------------------------------------------------------
route.post('/api/database/studio/query', (request: any) => {
  const auth = authorizeRequest(request, 'databases.manage')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  const out = executeGuardedStudioQuery({ sql: String(b.sql || ''), maxRows: Number(b.maxRows || 50) }, auth.ctx)
  return jsonRes(out, out.ok ? 200 : 400)
})

route.post('/api/database/slow-query-advisor', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({ ok: true, data: analyzeSlowQueriesAndIndexes(Array.isArray(b.queries) ? b.queries : []) })
}).skipCsrf()

route.post('/api/database/pgtune', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({ ok: true, data: computePgTuneConfig({ ramGb: Number(b.ramGb || 16), vcpus: Number(b.vcpus || 4), storage: b.storage }) })
}).skipCsrf()

route.post('/api/database/pitr-plan', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({
    ok: true,
    data: buildPitrRestorePlan({
      engine: b.engine === 'postgres' ? 'postgres' : 'sqlite',
      bucketUrl: String(b.bucketUrl || 's3://infrahq-backups/main'),
      targetTimestampIso: String(b.targetTimestampIso || new Date().toISOString()),
      targetBranchName: String(b.targetBranchName || 'pitr-restore'),
    }),
  })
}).skipCsrf()

route.post('/api/environments/diff', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({
    ok: true,
    data: diffEnvironmentsSideBySide({
      teamId: auth.ctx.teamId,
      projectId: String(b.projectId || 'proj-infrahq-web'),
      leftEnvName: String(b.leftEnvName || 'staging'),
      rightEnvName: String(b.rightEnvName || 'production'),
    }),
  })
}).skipCsrf()

route.post('/api/logs/cluster', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({ ok: true, data: clusterLogPatterns(Array.isArray(b.lines) ? b.lines : []) })
}).skipCsrf()

route.post('/api/ai-gateway/meter', (request: any) => {
  const auth = authorizeRequest(request, 'deployments.create')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  const out = meterAndGuardAiGateway({
    projectId: String(b.projectId || 'proj-infrahq-web'),
    provider: b.provider || 'anthropic',
    model: String(b.model || 'claude-3-7-sonnet'),
    inputTokens: Number(b.inputTokens || 1000),
    outputTokens: Number(b.outputTokens || 500),
    monthlyHardCapCents: Number(b.monthlyHardCapCents || 5000),
  })
  return jsonRes({ ok: out.allowed, data: out }, out.allowed ? 200 : 429)
}).skipCsrf()

route.post('/api/policy/evaluate', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({
    ok: true,
    data: evaluatePolicyAdmission({
      rules: Array.isArray(b.rules) ? b.rules : [],
      environment: b.environment || 'production',
      region: String(b.region || 'fsn1'),
      publicDatabasePorts: Boolean(b.publicDatabasePorts),
      estimatedMonthlyUsd: Number(b.estimatedMonthlyUsd || 0),
      licenses: Array.isArray(b.licenses) ? b.licenses : [],
    }),
  })
}).skipCsrf()

route.post('/api/secrets/sync-plan', (request: any) => {
  const auth = authorizeRequest(request, 'secrets.manage')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({
    ok: true,
    data: planExternalSecretsSync({
      provider: b.provider || '1password',
      localKeys: Array.isArray(b.localKeys) ? b.localKeys : [],
      remoteKeys: Array.isArray(b.remoteKeys) ? b.remoteKeys : [],
      direction: b.direction || 'two-way',
    }),
  })
}).skipCsrf()

route.post('/api/monorepo/affected', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({ ok: true, data: detectAffectedMonorepoProjects({ changedFiles: b.changedFiles || [], projects: b.projects || [] }) })
}).skipCsrf()

route.post('/api/canary/evaluate', (request: any) => {
  const auth = authorizeRequest(request, 'deployments.create')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({ ok: true, data: evaluateCanaryHealthStep(b as any) })
}).skipCsrf()

route.get('/api/marketplace/blueprints', () => {
  return jsonRes({ ok: true, count: SELF_HOSTED_MARKETPLACE_BLUEPRINTS.length, data: SELF_HOSTED_MARKETPLACE_BLUEPRINTS })
})

route.get('/api/compliance/oscal.json', async (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const snap = await getFleetSnapshot({ teamId: auth.ctx.teamId })
  const chain = verifyAuditLogChain(auth.ctx.teamId)
  const backups = listBackupSnapshots(auth.ctx.teamId).filter(b => b.status === 'verified')
  return jsonRes(buildMultiFrameworkOscalExport({
    teamId: auth.ctx.teamId,
    postureScore: snap.totals.postureScore,
    auditChainValid: chain.valid,
    auditEntries: chain.checked,
    verifiedBackups: backups.length,
  }))
})

route.post('/api/compliance/license-gate', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({ ok: true, data: auditSbomLicenses(Array.isArray(b.packages) ? b.packages : [], b.blockedLicenses) })
}).skipCsrf()

route.post('/api/cron/preview', (request: any) => {
  const b = getBody(request)
  return jsonRes(computeCronNextRuns(String(b.expression || '*/15 * * * *'), Number(b.count || 5)))
}).skipCsrf()

route.post('/api/migrate/competitor-plan', (request: any) => {
  const b = getBody(request)
  return jsonRes({
    ok: true,
    data: planCompetitorMigration({
      source: b.source || 'vercel',
      currentMonthlyUsd: Number(b.currentMonthlyUsd || 240),
      projectCount: Number(b.projectCount || 3),
    }),
  })
}).skipCsrf()

route.post('/api/finops/carbon', (request: any) => {
  const b = getBody(request)
  return jsonRes({ ok: true, data: estimateRegionCarbonFootprint(String(b.region || 'us-east-1'), Number(b.vcpus || 4)) })
}).skipCsrf()

function readRound4Query(request: any, key: string, fallback: string): string {
  if (typeof request?.query === 'function')
    return String(request.query(key) || fallback)
  if (request?.query && typeof request.query === 'object' && request.query[key] !== undefined)
    return String(request.query[key] || fallback)
  if (typeof request?.get === 'function')
    return String(request.get(key) || fallback)
  try {
    const rawUrl = String(request?.url || '')
    if (rawUrl) {
      const u = new URL(rawUrl, 'http://localhost')
      return String(u.searchParams.get(key) || fallback)
    }
  }
  catch {}
  return fallback
}

route.get('/api/export/terraform', (request: any) => {
  const slug = readRound4Query(request, 'project', 'infrahq-web')
  const provider = readRound4Query(request, 'provider', 'hetzner')
  const region = readRound4Query(request, 'region', 'fsn1')
  return new Response(generateInfraHqTerraformHcl({ projectSlug: slug, provider, region }), {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
})

route.get('/api/export/github-action.yml', (request: any) => {
  const slug = readRound4Query(request, 'project', 'infrahq-web')
  return new Response(generateGitHubOidcActionYaml(slug), {
    status: 200,
    headers: { 'content-type': 'text/yaml; charset=utf-8' },
  })
})

route.post('/api/chatops/approval-card', (request: any) => {
  const b = getBody(request)
  return jsonRes(buildChatOpsApprovalPayload({
    approvalId: String(b.approvalId || 'apr-1'),
    project: String(b.project || 'infrahq-web'),
    branch: String(b.branch || 'main'),
    sha: String(b.sha || 'a1b2c3d'),
    requestedBy: String(b.requestedBy || 'ops@infrahq.org'),
  }))
}).skipCsrf()

// ---------------------------------------------------------------------------
// Round 6 Reliability, FinOps, Security, DORA, War Room & Collection Export APIs
// ---------------------------------------------------------------------------
route.get('/api/clouds/local-status', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  return jsonRes({ ok: true, data: getLocalCloudDiscoveryStatus(auth.ctx.teamId) })
})

route.post('/api/clouds/local-selection', (request: any) => {
  const auth = authorizeRequest(request, 'accounts.manage')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  if (!mayUseHostCredentials(auth.ctx.teamId))
    return jsonRes({ error: 'This workspace may not use the cloud logins of the server InfraHQ runs on.' }, 403)
  const b = getBody(request)
  const saved = saveLocalCloudSelection(auth.ctx.teamId, {
    awsProfiles: Array.isArray(b.awsProfiles) ? b.awsProfiles : [],
    gcpProjects: Array.isArray(b.gcpProjects) ? b.gcpProjects : [],
  })
  return jsonRes({ ok: true, data: saved })
}).skipCsrf()

route.get('/api/storage/dialect', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  return jsonRes({ ok: true, data: getStorageDialectInfo() })
})

route.post('/api/dora', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({
    ok: true,
    data: computeDoraMetrics(Array.isArray(b.deployments) ? b.deployments : [], Number(b.windowDays || 30)),
  })
}).skipCsrf()

route.post('/api/war-room', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({
    ok: true,
    data: buildUnifiedWarRoomTimeline(Array.isArray(b.events) ? b.events : []),
  })
}).skipCsrf()

route.post('/api/finops/anomalies', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({
    ok: true,
    data: detectSpendAnomalyZScore(Array.isArray(b.historicalDailyUsd) ? b.historicalDailyUsd : [100, 102, 98], Number(b.currentDayUsd || 100)),
  })
}).skipCsrf()

route.post('/api/security/dangling-dns', (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonRes({ error: auth.error }, auth.status)
  const b = getBody(request)
  return jsonRes({
    ok: true,
    data: scanDanglingDnsRecords(Array.isArray(b.records) ? b.records : []),
  })
}).skipCsrf()

route.get('/api/export/collection.json', () => {
  const origin = (process.env.APP_URL || 'https://infrahq.org').replace(/\/+$/, '')
  return jsonRes({
    info: {
      name: 'InfraHQ Control Plane API',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    variable: [{ key: 'baseUrl', value: origin }, { key: 'apiToken', value: 'ihq_pat_replace_me' }],
    item: [
      { name: 'Fleet Snapshot', request: { method: 'GET', url: '{{baseUrl}}/api/fleet' } },
      { name: 'MCP v2 Tools List', request: { method: 'POST', url: '{{baseUrl}}/api/mcp', body: { mode: 'raw', raw: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' } } },
      { name: 'Provision Full HQ Stack', request: { method: 'POST', url: '{{baseUrl}}/api/hq/provision-stack' } },
      { name: 'Database Studio Query', request: { method: 'POST', url: '{{baseUrl}}/api/database/studio/query' } },
      { name: 'Marketplace Blueprints', request: { method: 'GET', url: '{{baseUrl}}/api/marketplace/blueprints' } },
      { name: 'DORA Metrics', request: { method: 'POST', url: '{{baseUrl}}/api/dora' } },
      { name: 'War Room Timeline', request: { method: 'POST', url: '{{baseUrl}}/api/war-room' } },
      { name: 'Spend Anomalies', request: { method: 'POST', url: '{{baseUrl}}/api/finops/anomalies' } },
      { name: 'Dangling DNS Scan', request: { method: 'POST', url: '{{baseUrl}}/api/security/dangling-dns' } },
    ],
  })
})
