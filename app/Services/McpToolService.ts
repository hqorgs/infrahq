/** The tools an AI assistant can call over MCP, and what each one needs. */
import type { AuthContext, InfraPermission } from '../Support/team-permissions'
import type { OptimizedFramework } from './PantryStackOptimizerService'
import type { HqServiceSlug } from '../Support/state-store'
import { computePgTuneConfig } from './CloudRuntimeEngineService'
import { setCloudEnvironmentPower } from './Compat/CloudCompatService'
import { applyVaporManifestYaml } from './Compat/VaporCompatService'
import { executeGuardedStudioQuery } from './DatabaseStudioService'
import { getDeploymentHubSnapshot, rollbackDeployment, triggerDeployment } from './DeploymentEngineService'
import { clusterLogPatterns, diffEnvironmentsSideBySide, evaluatePolicyAdmission } from './DevDatabaseAndAiService'
import { estimateRegionCarbonFootprint, planCompetitorMigration, SELF_HOSTED_MARKETPLACE_BLUEPRINTS } from './EnterpriseAndEcosystemService'
import { scanPayloadForSecretLeaks } from './EnterpriseSecurityService'
import { triggerEnvoyerZeroDowntimeDeploy } from './EnvoyerDeploymentService'
import { getForgeInventory } from './ForgeServerService'
import { provisionSingleHqService } from './HqProvisioningService'
import { computeAdjustedPosture, getFleetSnapshot } from './InfraInventoryService'
import { generatePantryAtomicDeployScript, generatePantryDepsYaml, generatePantrySiteWebConfig, getPantryStackProfile, listPantryStackProfiles } from './PantryStackOptimizerService'
import { analyzeCrossCloudArbitrage } from './ReliabilityFinOpsMoatService'
import { diagnoseDeploymentById, listHqEcosystemCatalog } from './ServerlessAndAiService'
import {
  getBudgetSettings,
  getOverrideMap,
  listServers,
  listStoredAccounts,
  setOverride,
} from '../Support/state-store'

type Args = Record<string, unknown>

export interface McpTool {
  description: string
  inputSchema: { type: 'object', required?: string[], properties: Record<string, { type: string, enum?: string[], items?: object }> }
  /** On top of `inventory.view`, which every call needs. */
  permission?: InfraPermission
  run: (args: Args, caller: { ctx: AuthContext }) => unknown
}

export const MCP_TOOLS: Record<string, McpTool> = {
  fleet_overview: {
    description: 'Summarize resources, CPU health, and open alerts across AWS, Google Cloud, and Hetzner.',
    inputSchema: { type: 'object', properties: { provider: { type: 'string', enum: ['aws', 'gcp', 'hetzner'] } } },
    run: async (args, { ctx }) => {
      const snap = await getFleetSnapshot({ teamId: ctx.teamId, provider: args.provider ? String(args.provider) : undefined })
      const { score } = computeAdjustedPosture(snap.posture, getOverrideMap('posture', ctx.teamId))
      return { totals: { ...snap.totals, postureScore: score }, byProvider: snap.byProvider, resources: snap.resources }
    },
  },
  spend_breakdown: {
    description: 'Return month-to-date spend, monthly forecast, budget circuit-breaker status, and idle waste savings.',
    inputSchema: { type: 'object', properties: {} },
    run: async (_args, { ctx }) => {
      const snap = await getFleetSnapshot({ teamId: ctx.teamId })
      return { totals: snap.totals, budget: getBudgetSettings(ctx.teamId), byProvider: snap.byProvider, services: snap.spend }
    },
  },
  posture_findings: {
    description: 'List open security, firewall, encryption, and cost posture findings with CLI remediations.',
    inputSchema: { type: 'object', properties: {} },
    run: async (_args, { ctx }) => {
      const snap = await getFleetSnapshot({ teamId: ctx.teamId })
      return computeAdjustedPosture(snap.posture, getOverrideMap('posture', ctx.teamId))
    },
  },
  remediate_posture: {
    description: 'Mark a posture finding fixed or muted, which leaves it out of the posture score. It changes nothing on the resource itself.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, status: { type: 'string', enum: ['fixed', 'muted', 'open'] } } },
    permission: 'incidents.manage',
    run: (args, { ctx }) => {
      const status = String(args.status || 'fixed')
      setOverride('posture', String(args.id), status, ctx.teamId)
      return { ok: true, id: args.id, status }
    },
  },
  connected_accounts: {
    description: 'List configured cloud accounts (credentials stripped).',
    inputSchema: { type: 'object', properties: {} },
    run: (_args, { ctx }) => ({
      accounts: listStoredAccounts(ctx.teamId).map(a => ({ id: a.id, provider: a.provider, label: a.label, region: a.region, allowWriteActions: a.allowWriteActions, status: a.status })),
    }),
  },
  list_deployments: {
    description: 'List recent immutable deployments, PR previews, and active deploy freezes.',
    inputSchema: { type: 'object', properties: {} },
    run: (_args, { ctx }) => getDeploymentHubSnapshot(ctx.teamId),
  },
  trigger_deploy: {
    description: 'Trigger a deployment for a project. Deploy freezes and approvals apply.',
    inputSchema: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' }, branch: { type: 'string' }, commitMessage: { type: 'string' }, breakGlassReason: { type: 'string' } } },
    permission: 'deployments.create',
    run: (args, { ctx }) => triggerDeployment({
      projectId: String(args.projectId),
      branch: args.branch ? String(args.branch) : undefined,
      commitMessage: args.commitMessage ? String(args.commitMessage) : 'Triggered via InfraHQ MCP',
      breakGlassReason: args.breakGlassReason ? String(args.breakGlassReason) : undefined,
    }, ctx),
  },
  rollback_deployment: {
    description: 'Roll back to a prior deployment.',
    inputSchema: { type: 'object', required: ['deploymentId'], properties: { deploymentId: { type: 'string' }, reason: { type: 'string' } } },
    permission: 'deployments.rollback',
    run: (args, { ctx }) => rollbackDeployment(String(args.deploymentId), ctx, String(args.reason || 'MCP rollback')),
  },
  diagnose_deployment: {
    description: 'Run AI Build Doctor root-cause analysis on a deployment ID.',
    inputSchema: { type: 'object', required: ['deploymentId'], properties: { deploymentId: { type: 'string' } } },
    run: (args, { ctx }) => diagnoseDeploymentById(String(args.deploymentId), ctx.teamId) ?? { ok: false, error: 'Deployment not found' },
  },
  list_servers: {
    description: 'List servers with their sites, daemons, crons, databases and backups.',
    inputSchema: { type: 'object', properties: {} },
    run: (_args, { ctx }) => getForgeInventory(ctx.teamId),
  },
  hq_integrations: {
    description: 'List connected HQ Suite services (BugHQ, LogHQ, StatusHQ, CommsHQ, AnalyticsHQ, StorageHQ, SearchHQ, ProjectsHQ).',
    inputSchema: { type: 'object', properties: {} },
    run: (_args, { ctx }) => ({ services: listHqEcosystemCatalog(ctx.teamId) }),
  },
  diff_environments: {
    description: 'Compare staging vs production env keys, branch, commit SHA, and scaling side-by-side.',
    inputSchema: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' }, leftEnvName: { type: 'string' }, rightEnvName: { type: 'string' } } },
    run: (args, { ctx }) => diffEnvironmentsSideBySide({
      teamId: ctx.teamId,
      projectId: String(args.projectId),
      leftEnvName: String(args.leftEnvName || 'staging'),
      rightEnvName: String(args.rightEnvName || 'production'),
    }),
  },
  query_db_studio: {
    description: 'Execute a guarded read-only SELECT query with automatic PII masking.',
    inputSchema: { type: 'object', required: ['sql'], properties: { sql: { type: 'string' }, maxRows: { type: 'number' } } },
    permission: 'databases.manage',
    run: (args, { ctx }) => executeGuardedStudioQuery({ sql: String(args.sql), maxRows: Number(args.maxRows || 25) }, ctx),
  },
  provision_hq_service: {
    description: 'Connect an HQ Suite service with keys it issues, which takes an HQ organization token.',
    inputSchema: { type: 'object', required: ['service'], properties: { service: { type: 'string' }, projectSlug: { type: 'string' }, domain: { type: 'string' }, orgToken: { type: 'string' } } },
    permission: 'hq.connect',
    run: (args, { ctx }) => provisionSingleHqService({
      service: String(args.service) as HqServiceSlug,
      projectSlug: String(args.projectSlug || 'infrahq'),
      domain: args.domain ? String(args.domain) : undefined,
      orgToken: args.orgToken ? String(args.orgToken) : undefined,
    }, ctx),
  },
  evaluate_policy: {
    description: 'Evaluate Policy-as-Code guardrails (EU residency, no public DB, staging budget cap, SBOM license gate).',
    inputSchema: { type: 'object', required: ['environment', 'region', 'estimatedMonthlyUsd'], properties: { environment: { type: 'string' }, region: { type: 'string' }, estimatedMonthlyUsd: { type: 'number' } } },
    run: args => evaluatePolicyAdmission({
      rules: [{ id: 'eu-prod', effect: 'deny', kind: 'require-eu-prod' }, { id: 'staging-cap', effect: 'deny', kind: 'max-staging-usd', limitUsd: 150 }],
      environment: String(args.environment) as any,
      region: String(args.region),
      estimatedMonthlyUsd: Number(args.estimatedMonthlyUsd),
    }),
  },
  cluster_logs: {
    description: 'Cluster raw log lines into canonical Drain3 anomaly templates.',
    inputSchema: { type: 'object', required: ['lines'], properties: { lines: { type: 'array', items: { type: 'string' } } } },
    run: args => clusterLogPatterns(Array.isArray(args.lines) ? args.lines.map(String) : []),
  },
  compute_pgtune: {
    description: 'Compute optimal PostgreSQL 17 tuning parameters for given RAM and vCPUs.',
    inputSchema: { type: 'object', required: ['ramGb', 'vcpus'], properties: { ramGb: { type: 'number' }, vcpus: { type: 'number' } } },
    run: args => computePgTuneConfig({ ramGb: Number(args.ramGb), vcpus: Number(args.vcpus) }),
  },
  compare_carbon: {
    description: 'Estimate monthly kg CO2e and green-region recommendation for a workload.',
    inputSchema: { type: 'object', required: ['region', 'vcpus'], properties: { region: { type: 'string' }, vcpus: { type: 'number' } } },
    run: args => estimateRegionCarbonFootprint(String(args.region), Number(args.vcpus)),
  },
  competitor_migrate_plan: {
    description: 'Generate annual savings and migration steps from Vercel, Forge, Vapor, Netlify, Railway, or Coolify.',
    inputSchema: { type: 'object', required: ['source', 'currentMonthlyUsd'], properties: { source: { type: 'string', enum: ['forge', 'vapor', 'vercel', 'netlify', 'railway', 'coolify'] }, currentMonthlyUsd: { type: 'number' }, projectCount: { type: 'number' } } },
    run: args => planCompetitorMigration({ source: String(args.source) as any, currentMonthlyUsd: Number(args.currentMonthlyUsd), projectCount: Number(args.projectCount || 1) }),
  },
  list_marketplace_blueprints: {
    description: 'List the self-hosted Marketplace blueprints.',
    inputSchema: { type: 'object', properties: {} },
    run: () => ({ count: SELF_HOSTED_MARKETPLACE_BLUEPRINTS.length, blueprints: SELF_HOSTED_MARKETPLACE_BLUEPRINTS }),
  },
  pantry_stack_plan: {
    description: 'Generate a Pantry deps.yaml, zero-downtime atomic deploy script, hardened web config, daemons, and cron plan for Laravel, WordPress, Rails, Stacks, Next.js, Django, FastAPI, Go, Rust, or Phoenix.',
    inputSchema: { type: 'object', required: ['framework'], properties: { framework: { type: 'string', enum: listPantryStackProfiles().map(p => p.framework) }, domain: { type: 'string' }, enableOctane: { type: 'boolean' }, enableWooCommerce: { type: 'boolean' }, enableSidekiq: { type: 'boolean' } } },
    run: (args) => {
      const profile = getPantryStackProfile(args.framework as OptimizedFramework)
      const framework = profile.framework
      const domain = String(args.domain || `${framework}.example.com`)
      const rootPath = `/srv/sites/${domain}/current`
      return {
        manager: 'pantry',
        profile,
        depsYaml: generatePantryDepsYaml({ framework, domain, enableOctane: args.enableOctane === true, enableWooCommerce: args.enableWooCommerce === true, enableSidekiq: args.enableSidekiq === true }),
        webConfig: generatePantrySiteWebConfig({ framework, domain, rootPath, loopbackPort: profile.defaultPort }),
        atomicDeployScript: generatePantryAtomicDeployScript({ framework, domain, rootPath, commitSha: 'main' }),
      }
    },
  },
  vapor_manifest_apply: {
    description: 'Declaratively reconcile a vapor.yml manifest onto InfraHQ environments, DBs, and caches.',
    inputSchema: { type: 'object', required: ['yaml'], properties: { yaml: { type: 'string' } } },
    permission: 'deployments.create',
    run: (args, { ctx }) => applyVaporManifestYaml(String(args.yaml), ctx),
  },
  cloud_env_power: {
    description: 'Start or hibernate a Laravel Cloud compatible environment.',
    inputSchema: { type: 'object', required: ['environmentId', 'action'], properties: { environmentId: { type: 'string' }, action: { type: 'string', enum: ['start', 'stop'] } } },
    permission: 'deployments.create',
    run: (args, { ctx }) => setCloudEnvironmentPower(String(args.environmentId), args.action === 'start', ctx) ?? { ok: false, error: 'Environment not found' },
  },
  forge_fleet_summary: {
    description: 'List Forge-compatible BYOC servers managed by Pantry across AWS, GCP, and Hetzner.',
    inputSchema: { type: 'object', properties: {} },
    run: (_args, { ctx }) => {
      const servers = listServers(ctx.teamId)
      return { count: servers.length, servers }
    },
  },
  finops_arbitrage_audit: {
    description: 'Identify cross-cloud right-sizing and AWS/GCP to Hetzner ARM64 savings opportunities.',
    inputSchema: { type: 'object', properties: {} },
    run: async (_args, { ctx }) => analyzeCrossCloudArbitrage((await getFleetSnapshot({ teamId: ctx.teamId })).resources),
  },
  security_secret_scan: {
    description: 'Scan a build artifact, config, or log snippet for leaked AWS, Stripe, GitHub, or PEM credentials.',
    inputSchema: { type: 'object', required: ['content'], properties: { content: { type: 'string' } } },
    run: args => scanPayloadForSecretLeaks(String(args.content)),
  },
  envoyer_zero_downtime_deploy: {
    description: 'Start an Envoyer-style release of a project across its servers, with hooks and health checks.',
    inputSchema: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' }, branch: { type: 'string' }, commitMessage: { type: 'string' } } },
    permission: 'deployments.create',
    run: (args, { ctx }) => triggerEnvoyerZeroDowntimeDeploy(String(args.projectId), {
      branch: args.branch ? String(args.branch) : undefined,
      commitMessage: args.commitMessage ? String(args.commitMessage) : undefined,
    }, ctx),
  },
}

/** What is wrong with the arguments of a call, or null. A tool never falls back to example values. */
export function invalidToolArguments(tool: McpTool, args: Args): string | null {
  const { required = [], properties } = tool.inputSchema
  const missing = required.filter(name => args[name] === undefined || args[name] === null || args[name] === '')
  if (missing.length)
    return `Missing: ${missing.join(', ')}.`
  for (const [name, value] of Object.entries(args)) {
    const expected = Object.hasOwn(properties, name) ? properties[name] : undefined
    if (!expected || value === undefined || value === null)
      continue
    const type = Array.isArray(value) ? 'array' : typeof value
    if (type !== expected.type || (type === 'number' && !Number.isFinite(value)))
      return `${name} must be a ${expected.type}.`
    if (expected.enum && !expected.enum.includes(String(value)))
      return `${name} must be one of ${expected.enum.join(', ')}.`
  }
  return null
}
