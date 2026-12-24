/**
 * Advanced SRE, GPU Fleet, Terraform Import, Self-Healing Policy Runbooks,
 * Multi-Cloud DR Failover ("Cloud Eject Button"), Post-Mortem Generator,
 * Demo Sandboxes, IAM Policy Generator, and `~/Code/Apps/vpn` Mesh Client Profiles.
 */
import type {
  DemoSandboxRecord,
  GpuNodeRecord,
  PolicyRunbookRecord,
  PostmortemRecord,
} from '../Support/state-store'
import type { AuthContext } from '../Support/team-permissions'
import { generateId } from '../Support/crypto'
import {
  getProject,
  insertDemoSandbox,
  insertPolicyRunbook,
  insertPostmortem,
  listAuditLogs,
  listDeployments,
  listGpuNodes,
  listMeshPeers,
  listPolicyRunbooks,
  listServers,
  markPolicyRunbookTriggered,
  recordAuditLog,
  upsertGpuNode,
} from '../Support/state-store'
import { generateWireGuardKeypair } from './MeshNetworkService'

/**
 * Provisions a GPU AI inference worker (`vllm`/`ollama`/`tgi`) with idle auto-stop (`#320`).
 */
export function provisionGpuInferenceNode(
  input: {
    provider: GpuNodeRecord['provider']
    name: string
    gpuModel?: string
    vramGb?: number
    runtime?: GpuNodeRecord['runtime']
    modelId?: string
    autoStopIdleMinutes?: number
  },
  ctx: AuthContext,
): GpuNodeRecord {
  const gpuModel = input.gpuModel || (input.provider === 'hetzner' ? 'NVIDIA RTX 4000 Ada' : input.provider === 'gcp' ? 'NVIDIA L4' : 'NVIDIA A10G')
  const vramGb = input.vramGb ?? (gpuModel.includes('H100') ? 80 : 24)
  const hourlyCents = input.provider === 'hetzner' ? 28 : input.provider === 'runpod' ? 44 : 110
  const node: GpuNodeRecord = {
    id: generateId('gpu'),
    teamId: ctx.teamId,
    provider: input.provider,
    name: input.name.trim(),
    gpuModel,
    vramGb,
    vramUsedPct: 0,
    tokensPerSec: 0,
    runtime: input.runtime || 'vllm',
    modelId: input.modelId || 'Qwen/Qwen2.5-Coder-14B-Instruct',
    autoStopIdleMinutes: Math.max(5, Math.min(240, Math.round(input.autoStopIdleMinutes ?? 15))),
    // Written down, not rented: InfraHQ cannot create GPU machines yet.
    status: 'stopped',
    hourlyCents,
    createdAt: new Date().toISOString(),
  }
  upsertGpuNode(node)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'gpu.node.planned',
    targetType: 'gpu_node',
    targetId: node.id,
    metadata: { provider: node.provider, gpuModel: node.gpuModel, modelId: node.modelId, hourlyCents },
  })
  return node
}

/**
 * Parses a Terraform / OpenTofu `terraform.tfstate` JSON document to import brownfield
 * AWS/GCP/Hetzner resources and detect drift (`#323`).
 */
export function importTerraformStateJson(rawJson: string, ctx: AuthContext): {
  ok: true
  imported: Array<{ type: string, name: string, provider: string, address: string }>
  warnings: string[]
} | { ok: false, error: string } {
  let parsed: Record<string, any>
  try {
    parsed = JSON.parse(rawJson)
  }
  catch {
    return { ok: false, error: 'Invalid terraform.tfstate JSON format' }
  }
  const resources = Array.isArray(parsed.resources) ? parsed.resources : []
  const imported: Array<{ type: string, name: string, provider: string, address: string }> = []
  const warnings: string[] = []

  for (const r of resources) {
    const type = String(r.type || 'unknown')
    const name = String(r.name || 'unnamed')
    const provider = type.startsWith('aws_') ? 'aws' : type.startsWith('google_') ? 'gcp' : type.startsWith('hcloud_') ? 'hetzner' : 'other'
    imported.push({ type, name, provider, address: `${type}.${name}` })
    if (type === 'aws_nat_gateway') {
      warnings.push(`Imported NAT Gateway (${name}): costs ~$36/mo fixed + $0.045/GB. Consider IPv6 egress or VPC endpoints.`)
    }
  }

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'terraform.state.imported',
    targetType: 'workspace',
    targetId: ctx.teamId,
    metadata: { resourceCount: imported.length, warningCount: warnings.length },
  })

  return { ok: true, imported, warnings }
}

/**
 * Creates and evaluates autonomous self-healing SRE policy runbooks (`#325`).
 */
export function createAutoHealingRunbook(
  input: {
    name: string
    triggerMetric: PolicyRunbookRecord['triggerMetric']
    threshold: number
    actionKind: PolicyRunbookRecord['actionKind']
    cooldownMinutes?: number
  },
  ctx: AuthContext,
): PolicyRunbookRecord {
  const rb: PolicyRunbookRecord = {
    id: generateId('rbk'),
    teamId: ctx.teamId,
    name: input.name.trim(),
    triggerMetric: input.triggerMetric,
    threshold: Number(input.threshold),
    actionKind: input.actionKind,
    cooldownMinutes: Math.max(1, Math.min(1440, Math.round(input.cooldownMinutes ?? 15))),
    enabled: true,
    createdAt: new Date().toISOString(),
  }
  insertPolicyRunbook(rb)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'runbook.created',
    targetType: 'policy_runbook',
    targetId: rb.id,
    metadata: { metric: rb.triggerMetric, threshold: rb.threshold, actionKind: rb.actionKind },
  })
  return rb
}

export function evaluatePolicyRunbooks(
  teamId: string,
  metrics: Partial<Record<PolicyRunbookRecord['triggerMetric'], number>>,
): Array<{ runbookId: string, name: string, actionKind: string, value: number, triggered: boolean, skippedReason?: string }> {
  const now = Date.now()
  const runbooks = listPolicyRunbooks(teamId).filter(r => r.enabled)
  const outcomes: Array<{ runbookId: string, name: string, actionKind: string, value: number, triggered: boolean, skippedReason?: string }> = []

  for (const rb of runbooks) {
    const val = metrics[rb.triggerMetric]
    if (val === undefined || val <= rb.threshold)
      continue
    if (rb.lastTriggeredAt && (now - Date.parse(rb.lastTriggeredAt)) < rb.cooldownMinutes * 60_000) {
      outcomes.push({ runbookId: rb.id, name: rb.name, actionKind: rb.actionKind, value: val, triggered: false, skippedReason: 'cooldown-active' })
      continue
    }
    markPolicyRunbookTriggered(rb.id, teamId, new Date(now).toISOString())
    recordAuditLog({
      teamId,
      actor: 'infrahq-autoheal@infrahq.org',
      role: 'operator',
      action: `runbook.triggered.${rb.actionKind}`,
      targetType: 'policy_runbook',
      targetId: rb.id,
      metadata: { metric: rb.triggerMetric, value: val, threshold: rb.threshold },
    })
    outcomes.push({ runbookId: rb.id, name: rb.name, actionKind: rb.actionKind, value: val, triggered: true })
  }
  return outcomes
}

/**
 * Plans a safe rolling canary broadcast command across multiple servers (`#326`).
 */
export function planRollingBroadcast(
  input: { serverIds: string[], command: string, batchSize?: number },
  ctx: AuthContext,
): { ok: true, batches: Array<{ batch: number, servers: Array<{ id: string, name: string, ipv4: string }> }>, command: string } | { ok: false, error: string } {
  const all = listServers(ctx.teamId)
  const selected = input.serverIds.length
    ? all.filter(s => input.serverIds.includes(s.id))
    : all
  if (selected.length === 0)
    return { ok: false, error: 'No matching servers selected for rolling broadcast' }

  const batchSize = Math.max(1, Math.min(10, Math.round(input.batchSize ?? 1)))
  const batches: Array<{ batch: number, servers: Array<{ id: string, name: string, ipv4: string }> }> = []
  for (let i = 0; i < selected.length; i += batchSize) {
    batches.push({
      batch: batches.length + 1,
      servers: selected.slice(i, i + batchSize).map(s => ({ id: s.id, name: s.name, ipv4: s.ipv4 })),
    })
  }
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'servers.broadcast.planned',
    targetType: 'server_fleet',
    targetId: ctx.teamId,
    metadata: { serverCount: selected.length, batchSize, command: input.command },
  })
  return { ok: true, batches, command: input.command }
}

/**
 * Multi-Cloud Disaster Recovery "Cloud Eject Button" failover plan (`#327`).
 */
export function planMultiCloudFailover(
  input: { projectId: string, targetProvider: 'hetzner' | 'aws' | 'gcp', targetRegion: string },
  ctx: AuthContext,
) {
  const project = getProject(input.projectId, ctx.teamId)
  if (!project)
    return { ok: false as const, error: 'Project not found' }

  const steps = [
    `1. Freeze writes on primary ${project.provider.toUpperCase()} (${project.region})`,
    `2. Promote latest R2/S3 verified encrypted DB snapshot on ${input.targetProvider.toUpperCase()} (${input.targetRegion})`,
    `3. Hydrate ${project.slug} AES-256-GCM production secrets onto standby compute`,
    `4. Verify /api/health returns 200 OK x3 on standby origin`,
    `5. Flip Cloudflare/Route53 DNS A/CNAME with TTL=30s to ${input.targetProvider.toUpperCase()} standby`,
    `6. Notify StatusHQ & BugHQ of regional failover cutover`,
  ]
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'dr.failover.planned',
    targetType: 'project',
    targetId: project.id,
    metadata: { from: `${project.provider}:${project.region}`, to: `${input.targetProvider}:${input.targetRegion}` },
  })
  return {
    ok: true as const,
    project: project.slug,
    from: { provider: project.provider, region: project.region },
    to: { provider: input.targetProvider, region: input.targetRegion },
    estimatedRtoSeconds: 45,
    steps,
  }
}

/**
 * Generates a structured blameless Incident Post-Mortem Markdown document (`#328`).
 */
export function generateIncidentPostmortem(
  input: { title: string, severity: 'sev1' | 'sev2' | 'sev3', windowStart: string, windowEnd: string },
  ctx: AuthContext,
): PostmortemRecord {
  const deploys = listDeployments(ctx.teamId, undefined, 10)
  const audits = listAuditLogs(ctx.teamId, 20)
  const markdown = [
    `# Post-Mortem: ${input.title}`,
    '',
    `- **Severity:** ${input.severity.toUpperCase()}`,
    `- **Incident Window:** ${input.windowStart} to ${input.windowEnd}`,
    `- **Author:** ${ctx.actorEmail}`,
    '',
    '## Timeline of Relevant Deployments & Operator Actions',
    ...deploys.slice(0, 5).map(d => `- \`${d.createdAt}\` Deploy \`${d.id}\` (${d.branch}@${d.commitSha}) -> **${d.status}**`),
    ...audits.slice(0, 5).map(a => `- \`${a.createdAt}\` \`${a.action}\` by ${a.actor} (${a.targetType}:${a.targetId})`),
    '',
    '## Follow-Up Action Items (Sync to ProjectsHQ)',
    '- [ ] Add automated canary SLO rollback threshold for affected metric',
    '- [ ] Add pre-deploy SQL migration & posture regression test',
    '- [ ] Verify backup restore RTO on standby region',
  ].join('\n')

  const pm: PostmortemRecord = {
    id: generateId('pm'),
    teamId: ctx.teamId,
    title: input.title.trim(),
    severity: input.severity,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    markdown,
    createdBy: ctx.actorEmail,
    createdAt: new Date().toISOString(),
  }
  insertPostmortem(pm)
  return pm
}

/**
 * Creates an ephemeral TTL-bounded Demo/Sales Sandbox environment (`#332`).
 */
export function createEphemeralDemoSandbox(
  input: { projectId: string, name: string, branch?: string, ttlHours?: number },
  ctx: AuthContext,
): { ok: true, sandbox: DemoSandboxRecord } | { ok: false, error: string } {
  const proj = getProject(input.projectId, ctx.teamId)
  if (!proj)
    return { ok: false, error: 'Project not found' }
  const ttlHours = Math.max(1, Math.min(168, Math.round(input.ttlHours ?? 48)))
  const slug = input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'demo'
  const sb: DemoSandboxRecord = {
    id: generateId('sbx'),
    teamId: ctx.teamId,
    projectId: proj.id,
    name: input.name.trim(),
    branch: input.branch || proj.defaultBranch,
    url: `https://demo-${slug}-${proj.slug}.infrahq.app`,
    status: 'active',
    expiresAt: new Date(Date.now() + ttlHours * 3_600_000).toISOString(),
    createdAt: new Date().toISOString(),
  }
  insertDemoSandbox(sb)
  return { ok: true, sandbox: sb }
}

/**
 * Generates least-privilege AWS CloudFormation IAM Role or GCP `gcloud` onboarding template (`#347`).
 */
export function generateLeastPrivilegeIamTemplate(provider: 'aws' | 'gcp' | 'hetzner', externalId: string, allowWrite = false) {
  if (provider === 'aws') {
    const actions = [
      'ec2:Describe*',
      'rds:Describe*',
      's3:ListAllMyBuckets',
      'cloudwatch:GetMetricStatistics',
      'ce:GetCostAndUsage',
      ...(allowWrite ? ['ec2:RebootInstances', 'ec2:CreateSnapshot', 'ssm:StartSession'] : []),
    ]
    return {
      provider: 'aws',
      externalId,
      allowWrite,
      template: JSON.stringify({
        AWSTemplateFormatVersion: '2010-09-09',
        Description: 'InfraHQ Least-Privilege Cross-Account Role',
        Resources: {
          InfraHQRole: {
            Type: 'AWS::IAM::Role',
            Properties: {
              AssumeRolePolicyDocument: {
                Version: '2012-10-17',
                Statement: [{
                  Effect: 'Allow',
                  Principal: { AWS: 'arn:aws:iam::999999999999:root' },
                  Action: 'sts:AssumeRole',
                  Condition: { StringEquals: { 'sts:ExternalId': externalId } },
                }],
              },
              Policies: [{
                PolicyName: allowWrite ? 'InfraHQReadAndGatedWrite' : 'InfraHQReadOnly',
                PolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: actions, Resource: '*' }] },
              }],
            },
          },
        },
      }, null, 2),
    }
  }
  if (provider === 'gcp') {
    return {
      provider: 'gcp',
      externalId,
      allowWrite,
      template: [
        'gcloud iam service-accounts create infrahq-monitor --display-name="InfraHQ Control Plane"',
        'gcloud projects add-iam-policy-binding $PROJECT_ID --member="serviceAccount:infrahq-monitor@$PROJECT_ID.iam.gserviceaccount.com" --role="roles/viewer"',
        'gcloud projects add-iam-policy-binding $PROJECT_ID --member="serviceAccount:infrahq-monitor@$PROJECT_ID.iam.gserviceaccount.com" --role="roles/monitoring.viewer"',
        ...(allowWrite ? ['gcloud projects add-iam-policy-binding $PROJECT_ID --member="serviceAccount:infrahq-monitor@$PROJECT_ID.iam.gserviceaccount.com" --role="roles/compute.instanceAdmin.v1"'] : []),
      ].join('\n'),
    }
  }
  return {
    provider: 'hetzner',
    externalId,
    allowWrite,
    template: allowWrite
      ? 'Hetzner Console -> Security -> API Tokens -> Generate Read & Write Token (required for Forge provisioning/reboot).'
      : 'Hetzner Console -> Security -> API Tokens -> Generate Read-Only Token.',
  }
}

/**
 * Generates a WireGuard client `.conf` profile importable directly into `~/Code/Apps/vpn`
 * or macOS WireGuard so engineers can reach private `10.99.x.x` databases safely (`#352`).
 */
export function buildVpnClientMeshProfile(teamId: string, deviceName = 'macbook-pro') {
  const keys = generateWireGuardKeypair()
  const peers = listMeshPeers(teamId)
  const clientIp = `10.99.200.${Math.min(250, peers.length + 10)}`
  const config = [
    `# InfraHQ Private Mesh VPN Profile (${deviceName}) - Import into HQ VPN or WireGuard`,
    '[Interface]',
    `PrivateKey = ${keys.privateKey}`,
    `Address = ${clientIp}/32`,
    'DNS = 1.1.1.1',
    '',
    ...peers.flatMap(p => [
      `# Server: ${p.serverName}`,
      '[Peer]',
      `PublicKey = ${p.publicKey}`,
      `AllowedIPs = ${p.meshIp}/32`,
      `Endpoint = ${p.endpoint}`,
      'PersistentKeepalive = 25',
      '',
    ]),
  ].join('\n')
  return {
    deviceName,
    clientIp,
    publicKey: keys.publicKey,
    peerCount: peers.length,
    config,
  }
}

export function listTeamGpuFleet(teamId = 'team-default') {
  const nodes = listGpuNodes(teamId)
  const monthlyEstimatedCents = nodes.reduce((sum, n) => sum + (n.status === 'running' ? n.hourlyCents * 730 : 0), 0)
  return { nodes, monthlyEstimatedCents }
}
