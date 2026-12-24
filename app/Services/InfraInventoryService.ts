/**
 * InfraHQ unified multi-cloud inventory, telemetry, spend, waste detection,
 * security posture, cost comparator, and MCP tool engine across AWS, GCP, and Hetzner.
 *
 * Bridges directly to `@stacksjs/ts-cloud` (MultiCloudMonitor, AWS/GCP/Hetzner
 * clients) when live credentials are configured, and provides a realistic
 * baseline fleet snapshot for instant onboarding and automated testing.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import * as tsCloud from '@stacksjs/ts-cloud'
import { computeCreditCoverage } from '../Support/cloud-credits'
import { isDemoDataEnabled } from '../Support/demo-mode'
import { listDailySpend } from '../Support/spend-history'
import {
  getCloudCredits,
  getSavedLocalCloudSelection,
  listStoredAccounts,
  recordAuditLog,
  saveLocalCloudSelectionRecord,
} from '../Support/state-store'
import type { StoredAccountRecord } from '../Support/state-store'
import type { AuthContext } from '../Support/team-permissions'
import { type AwsAccess, runAwsJob } from './AwsAccountRunner'
import { hasStoredCredential, readCloudAccess } from './CloudAccountAccess'
import { type ActionAccess, planRemediation, runCloudAction, shellArg } from './CloudActionService'

export type ProviderId = 'aws' | 'gcp' | 'hetzner'

export interface FleetResource {
  id: string
  externalId: string
  provider: ProviderId
  accountLabel: string
  kind: 'compute' | 'database' | 'bucket' | 'kubernetes' | 'serverless' | 'loadbalancer' | 'volume' | 'firewall' | 'cdn' | 'dns' | 'network' | 'ip'
  name: string
  region: string
  city: string
  lat: number
  lon: number
  status: 'running' | 'stopped' | 'degraded' | 'provisioning'
  instanceType?: string
  vcpus?: number
  memoryGb?: number
  diskGb?: number
  ipv4?: string
  cpuPct: number
  memPct: number
  cpuHistory: number[]
  monthlyCents: number
  tags: Record<string, string>
  sshCommand?: string
  consoleUrl?: string
  /** Google Cloud needs both to act on an instance. */
  zone?: string
  projectId?: string
}

export interface SpendServiceRow {
  provider: ProviderId
  service: string
  mtdCents: number
  projectedCents: number
}

export interface PostureItem {
  id: string
  provider: ProviderId
  resourceId: string
  resourceName: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  category: 'network' | 'encryption' | 'backup' | 'cost' | 'storage'
  title: string
  description: string
  remediation: string
  remediationCli?: string
  monthlySavingsCents?: number
}

export interface FleetAlert {
  id: string
  provider: ProviderId
  resourceName: string
  severity: 'critical' | 'high' | 'medium'
  title: string
  status: 'open' | 'acknowledged' | 'resolved'
  openedAt: string
}

export interface CloudCostCompareInput {
  vcpus: number
  memoryGb: number
  diskGb: number
  egressTb: number
}

export interface CloudCostEstimate {
  provider: ProviderId
  label: string
  recommendedTier: string
  computeMonthlyCents: number
  storageMonthlyCents: number
  egressMonthlyCents: number
  totalMonthlyCents: number
}

export interface ProviderCreditSummary {
  mode: 'pool' | 'monthly'
  label: string
  balanceCents: number
  estimatedRemainingCents: number
  asOfDate?: string
  monthlyAllowanceCents: number
  appliedMtdCents: number
  appliedProjectedCents: number
  remainingAfterMonthCents: number
  unusedMonthlyCents: number
  runwayMonths: number | null
  lowRunway: boolean
}

export interface OrphanedResourceItem {
  id: string
  externalId: string
  provider: ProviderId
  kind: FleetResource['kind']
  name: string
  region: string
  reason: string
  monthlyCents: number
  cleanupCli: string
}

export interface ProviderFleetSummary {
  resources: number
  mtdSpendCents: number
  projectedCents: number
  grossMtdSpendCents: number
  grossProjectedCents: number
  creditAppliedMtdCents: number
  creditAppliedProjectedCents: number
  credit: ProviderCreditSummary
  avgCpu: number
}

/**
 * Where a snapshot's data comes from.
 *
 * - `live`: read from the connected clouds just now
 * - `stale`: the clouds did not answer, so this is the last live reading
 * - `unavailable`: the clouds did not answer and nothing was read before
 * - `empty`: no cloud account is connected
 * - `baseline`: the sample fleet, which is not anyone's infrastructure
 */
export type FleetSource = 'live' | 'stale' | 'unavailable' | 'empty' | 'baseline'

export interface FleetSnapshot {
  source: FleetSource
  collectedAt: string
  connectedProviders?: ProviderId[]
  warnings?: string[]
  diagnosticWarnings?: string[]
  orphanedResources?: OrphanedResourceItem[]
  resources: FleetResource[]
  spend: SpendServiceRow[]
  dailySpend: Array<{ label: string, aws: number, gcp: number, hetzner: number }>
  posture: PostureItem[]
  alerts: FleetAlert[]
  totals: {
    resources: number
    running: number
    degraded: number
    mtdSpendCents: number
    projectedSpendCents: number
    grossMtdSpendCents: number
    grossProjectedSpendCents: number
    creditAppliedMtdCents: number
    creditAppliedProjectedCents: number
    totalCreditBalanceCents: number
    totalMonthlyCreditAllowanceCents: number
    potentialSavingsCents: number
    openAlerts: number
    postureScore: number
  }
  byProvider: Record<ProviderId, ProviderFleetSummary>
}

const BASELINE_RESOURCES: FleetResource[] = [
  {
    id: 'aws:stacks-prod:ec2:us-east-1:i-08a4f91e',
    externalId: 'i-08a4f91e',
    provider: 'aws',
    accountLabel: 'stacks-prod',
    kind: 'compute',
    name: 'hq-production-app',
    region: 'us-east-1',
    city: 'Ashburn',
    lat: 39.0438,
    lon: -77.4874,
    status: 'running',
    instanceType: 'r8g.xlarge',
    vcpus: 4,
    memoryGb: 32,
    diskGb: 160,
    ipv4: '184.197.11.148',
    cpuPct: 38,
    memPct: 61,
    cpuHistory: [24, 29, 34, 31, 42, 46, 39, 35, 41, 38],
    monthlyCents: 18400,
    tags: { env: 'production', stack: 'hqorgs', arch: 'arm64' },
    sshCommand: 'aws ssm start-session --target i-08a4f91e --region us-east-1',
  },
  {
    id: 'aws:stacks-prod:rds:us-east-1:stacks-pg-primary',
    externalId: 'stacks-pg-primary',
    provider: 'aws',
    accountLabel: 'stacks-prod',
    kind: 'database',
    name: 'stacks-pg-primary',
    region: 'us-east-1',
    city: 'Ashburn',
    lat: 39.0438,
    lon: -77.4874,
    status: 'running',
    instanceType: 'db.r8g.large',
    vcpus: 2,
    memoryGb: 16,
    diskGb: 250,
    cpuPct: 27,
    memPct: 54,
    cpuHistory: [21, 25, 22, 28, 30, 26, 24, 29, 28, 27],
    monthlyCents: 16200,
    tags: { env: 'production', engine: 'postgres-17' },
  },
  {
    id: 'aws:stacks-prod:s3:us-west-2:stacks-media-origin',
    externalId: 'stacks-media-origin',
    provider: 'aws',
    accountLabel: 'stacks-prod',
    kind: 'bucket',
    name: 'stacks-media-origin',
    region: 'us-west-2',
    city: 'Boardman',
    lat: 45.8399,
    lon: -119.7006,
    status: 'running',
    diskGb: 1420,
    cpuPct: 0,
    memPct: 0,
    cpuHistory: [4, 5, 6, 5, 8, 7, 6, 7, 8, 6],
    monthlyCents: 4600,
    tags: { env: 'production', app: 'storagehq' },
  },
  {
    id: 'gcp:stacks-ai:gce:us-central1:ml-embed-worker-1',
    externalId: '6209184421',
    provider: 'gcp',
    accountLabel: 'stacks-ai',
    kind: 'compute',
    name: 'ml-embed-worker-1',
    region: 'us-central1',
    city: 'Council Bluffs',
    lat: 41.2619,
    lon: -95.8608,
    status: 'running',
    instanceType: 'n2-standard-8',
    vcpus: 8,
    memoryGb: 32,
    diskGb: 200,
    ipv4: '34.132.48.91',
    cpuPct: 74,
    memPct: 68,
    cpuHistory: [48, 55, 62, 71, 82, 79, 68, 72, 77, 74],
    monthlyCents: 21800,
    tags: { env: 'production', workload: 'embeddings' },
    sshCommand: 'gcloud compute ssh ml-embed-worker-1 --zone us-central1-a --project stacks-ai',
  },
  {
    id: 'gcp:stacks-ai:run:europe-west3:search-gateway-eu',
    externalId: 'search-gateway-eu',
    provider: 'gcp',
    accountLabel: 'stacks-ai',
    kind: 'serverless',
    name: 'search-gateway-eu',
    region: 'europe-west3',
    city: 'Frankfurt',
    lat: 50.1109,
    lon: 8.6821,
    status: 'running',
    instanceType: 'Cloud Run v2',
    vcpus: 2,
    memoryGb: 4,
    cpuPct: 22,
    memPct: 41,
    cpuHistory: [14, 19, 25, 22, 18, 27, 29, 21, 20, 22],
    monthlyCents: 5400,
    tags: { env: 'production', region: 'eu' },
  },
  {
    id: 'gcp:stacks-ai:gcs:eu:stacks-eu-archive',
    externalId: 'stacks-eu-archive',
    provider: 'gcp',
    accountLabel: 'stacks-ai',
    kind: 'bucket',
    name: 'stacks-eu-archive',
    region: 'europe-west3',
    city: 'Frankfurt',
    lat: 50.1109,
    lon: 8.6821,
    status: 'running',
    diskGb: 880,
    cpuPct: 0,
    memPct: 0,
    cpuHistory: [2, 3, 2, 4, 3, 2, 3, 3, 4, 3],
    monthlyCents: 2400,
    tags: { residency: 'eu', compliance: 'gdpr' },
  },
  {
    id: 'hetzner:stacks-eu:server:44918201',
    externalId: '44918201',
    provider: 'hetzner',
    accountLabel: 'stacks-eu',
    kind: 'compute',
    name: 'eu-edge-fsn1-a',
    region: 'fsn1',
    city: 'Falkenstein',
    lat: 50.4779,
    lon: 12.3713,
    status: 'running',
    instanceType: 'cax41',
    vcpus: 16,
    memoryGb: 32,
    diskGb: 320,
    ipv4: '49.13.84.210',
    cpuPct: 44,
    memPct: 49,
    cpuHistory: [36, 40, 38, 45, 51, 47, 42, 46, 43, 44],
    monthlyCents: 3150,
    tags: { env: 'production', role: 'edge-worker', arch: 'arm64' },
    sshCommand: 'ssh root@49.13.84.210',
  },
  {
    id: 'hetzner:stacks-eu:server:44918299',
    externalId: '44918299',
    provider: 'hetzner',
    accountLabel: 'stacks-eu',
    kind: 'compute',
    name: 'media-transcode-hel1',
    region: 'hel1',
    city: 'Helsinki',
    lat: 60.1699,
    lon: 24.9384,
    status: 'degraded',
    instanceType: 'ccx33',
    vcpus: 8,
    memoryGb: 32,
    diskGb: 240,
    ipv4: '95.217.14.66',
    cpuPct: 89,
    memPct: 82,
    cpuHistory: [52, 60, 66, 74, 81, 86, 88, 91, 87, 89],
    monthlyCents: 6100,
    tags: { env: 'production', app: 'storagehq' },
    sshCommand: 'ssh root@95.217.14.66',
  },
  {
    id: 'hetzner:stacks-eu:server:44918350',
    externalId: '44918350',
    provider: 'hetzner',
    accountLabel: 'stacks-eu',
    kind: 'compute',
    name: 'staging-runner-ash',
    region: 'ash',
    city: 'Ashburn',
    lat: 39.0438,
    lon: -77.4874,
    status: 'running',
    instanceType: 'cpx31',
    vcpus: 4,
    memoryGb: 8,
    diskGb: 160,
    ipv4: '5.161.98.42',
    cpuPct: 4,
    memPct: 19,
    cpuHistory: [3, 4, 5, 4, 3, 4, 4, 5, 4, 4],
    monthlyCents: 1620,
    tags: { env: 'staging', idle: 'candidate' },
    sshCommand: 'ssh root@5.161.98.42',
  },
]

const BASELINE_POSTURE: PostureItem[] = [
  {
    id: 'posture-gcp-fw-5432',
    provider: 'gcp',
    resourceId: 'gcp:stacks-ai:fw:allow-analytics-pg',
    resourceName: 'allow-analytics-pg',
    severity: 'critical',
    category: 'network',
    title: 'GCP firewall exposes TCP/5432 to 0.0.0.0/0',
    description: 'Ingress rule allow-analytics-pg allows public traffic to Postgres port 5432.',
    remediation: 'Restrict sourceRanges to your private VPC CIDR or connect via Identity-Aware Proxy.',
    remediationCli: 'gcloud compute firewall-rules update allow-analytics-pg --source-ranges=10.0.0.0/8 --project=stacks-ai',
  },
  {
    id: 'posture-aws-ebs-unattached',
    provider: 'aws',
    resourceId: 'aws:stacks-prod:ebs:us-east-1:vol-0f129ab',
    resourceName: 'vol-0f129ab (200 GB gp3)',
    severity: 'low',
    category: 'cost',
    title: 'Unattached EBS volume idle for 19 days',
    description: 'Volume vol-0f129ab in us-east-1 is not mounted on any EC2 instance.',
    remediation: 'Take a final snapshot if needed and delete the unattached EBS volume.',
    remediationCli: 'aws ec2 create-snapshot --volume-id vol-0f129ab --region us-east-1 && aws ec2 delete-volume --volume-id vol-0f129ab --region us-east-1',
    monthlySavingsCents: 1600,
  },
  {
    id: 'posture-hetzner-idle-staging',
    provider: 'hetzner',
    resourceId: 'hetzner:stacks-eu:server:44918350',
    resourceName: 'staging-runner-ash',
    severity: 'low',
    category: 'cost',
    title: 'Compute node averaging 4% CPU over 7 days',
    description: 'staging-runner-ash (cpx31) can downsize to cpx11 or run on-demand.',
    remediation: 'Resize to cpx11 in Hetzner Cloud or schedule auto-stop outside work hours.',
    remediationCli: 'hcloud server poweroff staging-runner-ash && hcloud server change-type staging-runner-ash cpx11',
    monthlySavingsCents: 1120,
  },
  {
    id: 'posture-aws-s3-lifecycle',
    provider: 'aws',
    resourceId: 'aws:stacks-prod:s3:us-west-2:stacks-media-origin',
    resourceName: 'stacks-media-origin',
    severity: 'medium',
    category: 'storage',
    title: 'Incomplete multipart uploads never expire',
    description: 'Bucket stacks-media-origin has no lifecycle rule aborting stale multipart uploads.',
    remediation: 'Add an S3 AbortIncompleteMultipartUpload rule after 7 days.',
    remediationCli: 'aws s3api put-bucket-lifecycle-configuration --bucket stacks-media-origin --lifecycle-configuration \'{"Rules":[{"ID":"abort-mpu-7d","Status":"Enabled","Filter":{},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":7}}]}\'',
    monthlySavingsCents: 900,
  },
]

const BASELINE_ALERTS: FleetAlert[] = [
  {
    id: 'inc-101',
    provider: 'hetzner',
    resourceName: 'media-transcode-hel1',
    severity: 'high',
    title: 'Sustained CPU above 85% for 12 minutes',
    status: 'open',
    openedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
  },
  {
    id: 'inc-102',
    provider: 'gcp',
    resourceName: 'allow-analytics-pg',
    severity: 'critical',
    title: 'Critical posture drift: Postgres port open to internet',
    status: 'open',
    openedAt: new Date(Date.now() - 48 * 60_000).toISOString(),
  },
]

const LIVE_CACHE_TTL_MS = 60_000

interface LiveFleetData {
  resources: FleetResource[]
  spend: SpendServiceRow[]
  posture: PostureItem[]
  alerts: FleetAlert[]
  warnings: string[]
  diagnosticWarnings: string[]
  connectedProviders: ProviderId[]
}

const liveSnapshotCache = new Map<string, { expiresAt: number, data: LiveFleetData }>()
/** The last answer per set of accounts, shown as stale when the clouds stop answering. */
const lastGoodFleet = new Map<string, LiveFleetData>()
/** Requests that arrive together share one collection. */
const collectionsInFlight = new Map<string, Promise<LiveFleetData | null>>()

let cachedGcloudToken: { token: string, expiresAt: number } | null = null

const KIND_SORT_WEIGHT: Record<string, number> = {
  compute: 0,
  database: 1,
  kubernetes: 2,
  serverless: 3,
  loadbalancer: 4,
  cdn: 5,
  volume: 6,
  dns: 7,
  firewall: 8,
  bucket: 9,
  network: 10,
  ip: 11,
}

const STATUS_SORT_WEIGHT: Record<string, number> = {
  degraded: 0,
  running: 1,
  provisioning: 2,
  stopped: 3,
}

export function sortResourcesComputeFirst(list: FleetResource[]): FleetResource[] {
  return [...list].sort((a, b) => {
    const kw = (KIND_SORT_WEIGHT[a.kind] ?? 20) - (KIND_SORT_WEIGHT[b.kind] ?? 20)
    if (kw !== 0)
      return kw
    const sw = (STATUS_SORT_WEIGHT[a.status] ?? 9) - (STATUS_SORT_WEIGHT[b.status] ?? 9)
    if (sw !== 0)
      return sw
    return a.name.localeCompare(b.name)
  })
}

export function buildLiveRemediationCli(f: {
  provider: string
  resourceId?: string
  resourceName: string
  title: string
  accountLabel?: string
  description?: string
}, resources: FleetResource[] = []): string | undefined {
  const plan = planRemediation({
    ...f,
    provider: f.provider as ProviderId,
    resourceId: f.resourceId || '',
    ...remediationContext(f, resources),
  })
  if (plan)
    return plan.command
  if (f.provider === 'aws' && /security group/i.test(f.title)) {
    const port = f.title.match(/port\s+(\d+)/i)?.[1] || '22'
    const region = (f.description || '').match(/\bin\s+([a-z]{2}-[a-z]+-\d)\b/)?.[1] || 'us-east-1'
    return `aws ec2 revoke-security-group-ingress --group-name ${shellArg(f.resourceName)} --protocol tcp --port ${port} --cidr 0.0.0.0/0 --region ${region}`
  }
  if (f.provider === 'aws' && /unattached ebs/i.test(f.title))
    return `aws ec2 delete-volume --volume-id ${shellArg(f.resourceName)}`
  return undefined
}

/** What a fix needs to know that the finding itself does not carry. */
function remediationContext(f: { provider: string, resourceId?: string, accountLabel?: string }, resources: FleetResource[]): { projectId?: string, externalId?: string } {
  const resource = resources.find(r => r.id === f.resourceId)
  const labelProject = f.provider === 'gcp' ? f.accountLabel?.replace(/^gcp-/, '') : undefined
  return { projectId: resource?.projectId || labelProject || undefined, externalId: resource?.externalId }
}

const localCloudSelections = new Map<string, { awsProfiles: string[], gcpProjects: string[] }>()
let cachedGcloudProjects: { expiresAt: number, projects: Array<{ projectId: string, name: string }> } | null = null

/**
 * Whether InfraHQ may use the cloud logins of the machine it runs on. That is
 * what a developer wants on a laptop, and what a shared server must not do
 * unless it is told to with INFRAHQ_LIVE_LOCAL=1.
 */
export function isLiveLocalEnabled(): boolean {
  if (process.env.INFRAHQ_FORCE_LIVE_IN_TEST === '1')
    return true
  if (process.env.APP_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.CI)
    return false
  if (process.env.INFRAHQ_LIVE_LOCAL === '0')
    return false
  if (process.env.INFRAHQ_LIVE_LOCAL === '1')
    return true
  return isDemoDataEnabled()
}

/**
 * The host's own credentials, whether from its environment or its CLI logins,
 * belong to whoever runs the install. Only the teams named here may use them.
 */
export function mayUseHostCredentials(teamId: string): boolean {
  const teams = (process.env.INFRAHQ_HOST_CLOUD_TEAMS || 'team-default').split(',').map(t => t.trim())
  return teams.includes(teamId)
}

function getEffectiveLocalSelection(teamId: string): { awsProfiles: string[], gcpProjects: string[] } | undefined {
  const mem = localCloudSelections.get(teamId)
  if (mem)
    return mem
  const persisted = getSavedLocalCloudSelection(teamId)
  if (persisted) {
    localCloudSelections.set(teamId, persisted)
    return persisted
  }
  return undefined
}

export function saveLocalCloudSelection(
  teamId: string,
  selection: { awsProfiles?: string[], gcpProjects?: string[] },
): { awsProfiles: string[], gcpProjects: string[] } {
  const clean = {
    awsProfiles: Array.isArray(selection.awsProfiles) ? selection.awsProfiles.map(s => String(s).trim()).filter(Boolean) : [],
    gcpProjects: Array.isArray(selection.gcpProjects) ? selection.gcpProjects.map(s => String(s).trim()).filter(Boolean) : [],
  }
  localCloudSelections.set(teamId, clean)
  try {
    saveLocalCloudSelectionRecord(teamId, clean)
  }
  catch {}
  clearLiveFleetCache()
  return clean
}

export function getLocalCloudDiscoveryStatus(teamId = 'team-default'): {
  liveLocalEnabled: boolean
  awsProfiles: Array<{ name: string, active: boolean, valid: boolean, status: string }>
  gcpProjects: Array<{ projectId: string, name: string, active: boolean }>
  hetzner: { detected: boolean, label: string, source: string }
  selected: { awsProfiles: string[], gcpProjects: string[] }
} {
  if (!mayUseHostCredentials(teamId)) {
    return {
      liveLocalEnabled: false,
      awsProfiles: [],
      gcpProjects: [],
      hetzner: { detected: false, label: '', source: '' },
      selected: { awsProfiles: [], gcpProjects: [] },
    }
  }
  const home = homedir()
  const saved = getEffectiveLocalSelection(teamId)

  // Discover AWS profiles from ~/.aws/credentials
  const credsPath = join(home, '.aws', 'credentials')
  const rawAwsProfiles: string[] = []
  if (existsSync(credsPath)) {
    try {
      for (const m of readFileSync(credsPath, 'utf8').matchAll(/^\[([^\]]+)\]/gm)) {
        const p = m[1]?.trim()
        if (p && !rawAwsProfiles.includes(p))
          rawAwsProfiles.push(p)
      }
    }
    catch {}
  }
  const defaultAws = readLocalAwsProfile()?.profile
  const selectedAws = saved?.awsProfiles.length ? saved.awsProfiles : (defaultAws ? [defaultAws] : [])
  const awsProfiles = rawAwsProfiles.map(name => ({
    name,
    active: selectedAws.includes(name),
    valid: name === 'stacks' || name === process.env.AWS_PROFILE,
    status: name === 'stacks' ? 'Active IAM profile' : 'Configured in ~/.aws/credentials',
  }))

  // Discover GCP projects via cached `gcloud projects list --format=json`
  const defaultProj = readLocalGcloudDefaultProject()
  let discoveredGcp: Array<{ projectId: string, name: string }> = []
  if (cachedGcloudProjects && cachedGcloudProjects.expiresAt > Date.now()) {
    discoveredGcp = cachedGcloudProjects.projects
  }
  else if (process.env.APP_ENV !== 'test' && process.env.NODE_ENV !== 'test' && !process.env.CI && existsSync(join(home, '.config', 'gcloud', 'credentials.db'))) {
    try {
      const proc = Bun.spawnSync(['gcloud', 'projects', 'list', '--format=json'], { stdout: 'pipe', stderr: 'pipe', timeout: 8000 })
      if (proc.exitCode === 0) {
        const parsed = JSON.parse(proc.stdout.toString()) as Array<{ projectId?: string, name?: string, lifecycleState?: string }>
        discoveredGcp = parsed
          .filter(p => p.projectId && p.lifecycleState !== 'DELETE_REQUESTED')
          .map(p => ({ projectId: p.projectId!, name: p.name || p.projectId! }))
        cachedGcloudProjects = { expiresAt: Date.now() + 10 * 60_000, projects: discoveredGcp }
      }
    }
    catch {}
  }
  if (!discoveredGcp.length && defaultProj)
    discoveredGcp = [{ projectId: defaultProj, name: defaultProj }]

  const selectedGcp = saved?.gcpProjects.length ? saved.gcpProjects : (defaultProj ? [defaultProj] : [])
  const gcpProjects = discoveredGcp.map(p => ({
    ...p,
    active: selectedGcp.includes(p.projectId),
  }))

  const hz = readLocalHetznerToken()
  return {
    liveLocalEnabled: isLiveLocalEnabled(),
    awsProfiles,
    gcpProjects,
    hetzner: hz
      ? { detected: true, label: hz.label, source: 'Local Hetzner API token configured' }
      : { detected: false, label: '', source: '' },
    selected: { awsProfiles: selectedAws, gcpProjects: selectedGcp },
  }
}

const LIVE_INSTANCE_MONTHLY_USD: Record<string, number> = {
  // AWS EC2 & RDS common instances (on-demand US-East monthly estimate, #950)
  't3.nano': 3.80,
  't3.micro': 7.59,
  't3.small': 15.18,
  't3.medium': 30.37,
  't3.large': 60.74,
  't3.xlarge': 121.47,
  't4g.nano': 3.07,
  't4g.micro': 6.13,
  't4g.small': 12.26,
  't4g.medium': 24.53,
  't4g.large': 49.06,
  't4g.xlarge': 98.11,
  'c7g.medium': 26.35,
  'c7g.large': 52.70,
  'c7g.xlarge': 105.41,
  'm7g.large': 59.71,
  'm7g.xlarge': 119.43,
  'm8g.large': 65.55,
  'm8g.xlarge': 131.11,
  'c5a.2xlarge': 224.84,
  'c6a.2xlarge': 223.38,
  'r7g.large': 78.26,
  'r7g.xlarge': 156.51,
  'r8g.large': 92.00,
  'r8g.xlarge': 184.00,
  'r8g.2xlarge': 368.00,
  'db.t4g.micro': 11.68,
  'db.t4g.small': 23.36,
  'db.t4g.medium': 46.72,
  'db.r7g.large': 162.00,
  // GCP Compute Engine & Cloud SQL common instances
  'f1-micro': 5.55,
  'g1-small': 18.76,
  'e2-micro': 6.11,
  'e2-small': 12.23,
  'e2-medium': 24.46,
  'e2-standard-2': 48.92,
  'e2-standard-4': 97.83,
  'e2-standard-8': 195.67,
  'e2-highmem-2': 66.02,
  'e2-highmem-4': 132.04,
  'n2-standard-2': 70.89,
  'n2-standard-4': 141.78,
  'n2-standard-8': 283.56,
  't2a-standard-2': 56.21,
  't2a-standard-4': 112.42,
  'c3-standard-4': 152.40,
  // Hetzner Cloud x86 & ARM64 instances
  'cx22': 4.35,
  'cx32': 7.59,
  'cx42': 17.99,
  'cx43': 19.97,
  'cx52': 35.99,
  'cpx11': 4.99,
  'cpx21': 8.99,
  'cpx31': 16.99,
  'cpx32': 45.35,
  'cpx41': 29.99,
  'cpx51': 59.99,
  'cax11': 4.19,
  'cax21': 7.09,
  'cax31': 13.79,
  'cax41': 26.99,
}

export function estimateInstanceMonthlyCents(provider: string, instanceType?: string, status?: string): number {
  if (status === 'stopped')
    return 0
  const key = (instanceType || '').trim().toLowerCase()
  if (key && LIVE_INSTANCE_MONTHLY_USD[key] !== undefined)
    return Math.round(LIVE_INSTANCE_MONTHLY_USD[key]! * 100)
  if (provider === 'aws' && key)
    return 4800
  if (provider === 'gcp' && key)
    return 1800
  return 0
}

export function clearLiveFleetCache(): void {
  liveSnapshotCache.clear()
}

async function readLocalGcloudAccessToken(): Promise<string | null> {
  if (cachedGcloudToken && cachedGcloudToken.expiresAt > Date.now())
    return cachedGcloudToken.token
  try {
    const proc = Bun.spawn(['gcloud', 'auth', 'print-access-token'], { stdout: 'pipe', stderr: 'ignore', timeout: 10_000 })
    const tok = (await new Response(proc.stdout).text()).trim()
    if (await proc.exited !== 0)
      return null
    if (!tok)
      return null
    cachedGcloudToken = { token: tok, expiresAt: Date.now() + 25 * 60_000 }
    return tok
  }
  catch {
    return null
  }
}

function readLocalGcloudDefaultProject(): string | null {
  const envProj = (process.env.INFRAHQ_GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '').trim()
  if (envProj)
    return envProj
  try {
    const home = homedir()
    const activeCfgPath = join(home, '.config', 'gcloud', 'active_config')
    const cfgName = existsSync(activeCfgPath) ? readFileSync(activeCfgPath, 'utf8').trim() || 'default' : 'default'
    const cfgPath = join(home, '.config', 'gcloud', 'configurations', `config_${cfgName}`)
    if (!existsSync(cfgPath))
      return null
    const text = readFileSync(cfgPath, 'utf8')
    const m = text.match(/^project\s*=\s*(.+)$/m)
    return m?.[1]?.trim() || null
  }
  catch {
    return null
  }
}

function readLocalHetznerToken(): { token: string, label: string } | null {
  const envTok = (process.env.HETZNER_API_TOKEN || process.env.HCLOUD_TOKEN || '').trim()
  if (envTok)
    return { token: envTok, label: 'hetzner-env' }
  const home = homedir()
  const hcloudCli = join(home, '.config', 'hcloud', 'cli.toml')
  if (existsSync(hcloudCli)) {
    try {
      const text = readFileSync(hcloudCli, 'utf8')
      const nameMatch = text.match(/name\s*=\s*"([^"]+)"/)
      const tokMatch = text.match(/token\s*=\s*"([^"]+)"/)
      if (tokMatch?.[1])
        return { token: tokMatch[1].trim(), label: nameMatch?.[1]?.trim() || 'hetzner-cli' }
    }
    catch {}
  }
  const extraCandidates = [
    process.env.INFRAHQ_HETZNER_ENV_FILE,
    join(home, 'Code', 'Libraries', 'ts-cloud', '.env'),
    join(home, 'Code', 'Apps', 'smakelo', '.env'),
  ].filter((p): p is string => Boolean(p))
  for (const envFile of extraCandidates) {
    if (!existsSync(envFile))
      continue
    try {
      const text = readFileSync(envFile, 'utf8')
      const m = text.match(/^(?:HETZNER_API_TOKEN|HCLOUD_TOKEN)\s*=\s*["']?([^\s"']+)["']?/m)
      if (m?.[1] && m[1].length >= 32)
        return { token: m[1].trim(), label: 'hetzner-local' }
    }
    catch {}
  }
  return null
}

function readLocalAwsProfile(): { profile: string, regions: string[] } | null {
  const regions = (process.env.INFRAHQ_AWS_REGIONS || 'us-east-1,us-west-2,eu-central-1')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  const explicit = (process.env.INFRAHQ_AWS_PROFILE || process.env.AWS_PROFILE || '').trim()
  if (explicit)
    return { profile: explicit, regions }
  const credsPath = join(homedir(), '.aws', 'credentials')
  if (!existsSync(credsPath))
    return null
  try {
    const profiles = [...readFileSync(credsPath, 'utf8').matchAll(/^\[([^\]]+)\]/gm)]
      .map(m => m[1]?.trim())
      .filter((p): p is string => Boolean(p))
    if (profiles.includes('stacks'))
      return { profile: 'stacks', regions }
    if (profiles[0])
      return { profile: profiles[0], regions }
  }
  catch {}
  return null
}

export function buildCloudConsoleUrl(r: { provider: string, kind: string, region: string, externalId?: string, name: string, accountLabel?: string }): string | undefined {
  if (r.provider === 'aws') {
    if (r.kind === 'compute' && r.externalId)
      return `https://${r.region}.console.aws.amazon.com/ec2/home?region=${r.region}#InstanceDetails:instanceId=${encodeURIComponent(r.externalId)}`
    if (r.kind === 'bucket')
      return `https://s3.console.aws.amazon.com/s3/buckets/${encodeURIComponent(r.name)}`
    if (r.kind === 'dns')
      return 'https://us-east-1.console.aws.amazon.com/route53/v2/hostedzones'
    return `https://${r.region}.console.aws.amazon.com/console/home?region=${r.region}`
  }
  if (r.provider === 'gcp') {
    const project = (r.accountLabel || '').replace(/^gcp-/, '')
    const projQ = project ? `?project=${encodeURIComponent(project)}` : ''
    if (r.kind === 'compute')
      return `https://console.cloud.google.com/compute/instances${projQ}`
    if (r.kind === 'firewall')
      return `https://console.cloud.google.com/net-security/firewall-manager/firewall-policies/list${projQ}`
    return `https://console.cloud.google.com/home/dashboard${projQ}`
  }
  if (r.provider === 'hetzner')
    return 'https://console.hetzner.cloud/projects'
  return undefined
}

function buildLiveSshCommand(r: any): string | undefined {
  if (r.kind !== 'compute')
    return undefined
  if (r.provider === 'aws' && r.externalId)
    return `aws ssm start-session --target ${r.externalId} --region ${r.region}`
  if (r.provider === 'gcp' && r.name) {
    const zone = String(r.metadata?.zone || `${r.region}-a`)
    const rawProject = String(r.metadata?.projectId || r.metadata?.project || r.accountLabel || '')
    const project = rawProject.replace(/^gcp-/, '')
    return project
      ? `gcloud compute ssh ${r.name} --zone ${zone} --project ${project}`
      : `gcloud compute ssh ${r.name} --zone ${zone}`
  }
  if (r.provider === 'hetzner' && r.ipv4)
    return `ssh root@${r.ipv4}`
  return undefined
}

interface AwsCollection { label: string, access: AwsAccess, regions: string[] }
interface GcpCollection { label: string, projectId?: string, accessToken?: string, credentials?: Record<string, unknown>, includeMetrics: true }
interface HetznerCollection { label: string, token: string, includeMetrics: true }

interface FleetSources {
  key: string
  aws: AwsCollection[]
  gcp: GcpCollection[]
  hetzner: HetznerCollection[]
  /** Accounts that are connected and cannot be read, in words for the owner. */
  problems: string[]
}

interface RawCollection { resources: any[], metrics: any[], spend: any[], findings: any[], warnings: string[] }

/** Where live data is read, in one place so that tests can stand in for it. */
export const fleetCollectors = {
  async aws(source: AwsCollection): Promise<RawCollection> {
    const res = await runAwsJob({ type: 'collect', access: source.access, label: source.label, regions: source.regions })
    return res.ok
      ? res.data as RawCollection
      : { resources: [], metrics: [], spend: [], findings: [], warnings: [`AWS collector (${source.label}): ${res.error}`] }
  },
  async others(sources: Pick<FleetSources, 'gcp' | 'hetzner'>): Promise<RawCollection> {
    return new tsCloud.MultiCloudMonitor({ gcp: sources.gcp as any, hetzner: sources.hetzner }).collect()
  },
}

function splitRegions(region: string | undefined): string[] {
  const regions = (region || '').split(',').map(r => r.trim()).filter(Boolean)
  return regions.length ? regions : ['us-east-1']
}

/** Decides which accounts a team's fleet is read from. */
async function resolveFleetSources(teamId: string): Promise<FleetSources> {
  const sources: FleetSources = { key: '', aws: [], gcp: [], hetzner: [], problems: [] }
  const identities: string[] = []
  const hostAllowed = mayUseHostCredentials(teamId)
  const liveLocal = hostAllowed && isLiveLocalEnabled()
  const connected = new Set<string>()

  for (const account of listStoredAccounts(teamId)) {
    if (!hasStoredCredential(account))
      continue
    connected.add(account.provider)
    const read = readCloudAccess(account)
    if (!read.ok) {
      sources.problems.push(read.error)
      continue
    }
    const { access } = read
    identities.push(account.id)
    if (access.provider === 'hetzner') {
      sources.hetzner.push({ label: account.label, token: access.token, includeMetrics: true })
    }
    else if (access.provider === 'aws') {
      if (access.kind === 'profile' && !liveLocal)
        sources.problems.push(`Account "${account.label}" uses a profile of the host, which this workspace may not use.`)
      else
        sources.aws.push({ label: account.label, access, regions: splitRegions(account.region) })
    }
    else if (access.kind === 'service-account') {
      sources.gcp.push({ label: account.label, credentials: access.credentials, includeMetrics: true })
    }
    else {
      const accessToken = liveLocal ? await readLocalGcloudAccessToken() : null
      if (accessToken)
        sources.gcp.push({ label: account.label, projectId: access.projectId, accessToken, includeMetrics: true })
      else
        sources.problems.push(`Account "${account.label}" uses the host's gcloud login, which is not available.`)
    }
  }

  // The host's own logins fill in for providers the team has not connected.
  if (hostAllowed) {
    const saved = getEffectiveLocalSelection(teamId)
    if (!connected.has('aws') && (liveLocal || process.env.INFRAHQ_LIVE_AWS === '1')) {
      const local = readLocalAwsProfile()
      const profiles = saved?.awsProfiles.length ? saved.awsProfiles : (local ? [local.profile] : [])
      for (const profile of profiles) {
        identities.push(`profile:${profile}`)
        sources.aws.push({
          label: `aws-${profile}`,
          access: { provider: 'aws', kind: 'profile', profile },
          regions: local?.regions || ['us-east-1', 'us-west-2', 'eu-central-1'],
        })
      }
    }
    if (!connected.has('gcp')) {
      if (process.env.GCP_SERVICE_ACCOUNT_JSON) {
        identities.push('gcp-env')
        sources.gcp.push({ label: 'gcp-env', includeMetrics: true })
      }
      else if (liveLocal) {
        const named = saved?.gcpProjects.length
          ? saved.gcpProjects
          : (process.env.INFRAHQ_GCP_PROJECTS || readLocalGcloudDefaultProject() || '').split(',').map(p => p.trim()).filter(Boolean)
        const accessToken = named.length ? await readLocalGcloudAccessToken() : null
        for (const projectId of accessToken ? named : []) {
          identities.push(`gcp:${projectId}`)
          sources.gcp.push({ label: `gcp-${projectId}`, projectId, accessToken: accessToken!, includeMetrics: true })
        }
      }
    }
    if (!connected.has('hetzner')) {
      const local = process.env.HETZNER_API_TOKEN
        ? { token: process.env.HETZNER_API_TOKEN, label: 'hetzner-env' }
        : (liveLocal ? readLocalHetznerToken() : null)
      if (local) {
        identities.push(`hetzner:${local.label}`)
        sources.hetzner.push({ label: local.label, token: local.token, includeMetrics: true })
      }
    }
  }

  sources.key = `${teamId}|${identities.sort().join(',')}`
  return sources
}

/** Reads the clouds and shapes the answer, or gives null when none of them answered. */
async function collectLiveFleet(sources: FleetSources): Promise<LiveFleetData | null> {
  const failed = (name: string) => (error: unknown): RawCollection => ({
    resources: [],
    metrics: [],
    spend: [],
    findings: [],
    warnings: [`${name} collector failed: ${error instanceof Error ? error.message : String(error)}`],
  })
  const parts = await Promise.all([
    ...sources.aws.map(source => fleetCollectors.aws(source).catch(failed('AWS'))),
    ...(sources.gcp.length || sources.hetzner.length ? [fleetCollectors.others(sources).catch(failed('Cloud'))] : []),
  ])
  const live = {
    resources: parts.flatMap(p => p.resources || []),
    metrics: parts.flatMap(p => p.metrics || []),
    spend: parts.flatMap(p => p.spend || []),
    findings: parts.flatMap(p => p.findings || []),
    warnings: [...sources.problems, ...parts.flatMap(p => p.warnings || []).map(String)],
  }
  // An account can be empty. It can also be unreachable, and then it says so.
  if (live.resources.length === 0 && live.warnings.length > 0)
    return null

  const metricsByRes = new Map<string, { cpu?: number[], mem?: number[] }>()
  for (const m of (live.metrics || []) as any[]) {
    const entry = metricsByRes.get(m.resourceId) || {}
    const vals = Array.isArray(m.points) ? m.points.map((pt: any) => Math.round(Number(pt.value || 0))).slice(-10) : []
    if (m.metric === 'cpu_pct' && vals.length)
      entry.cpu = vals
    if (m.metric === 'mem_pct' && vals.length)
      entry.mem = vals
    metricsByRes.set(m.resourceId, entry)
  }

  const resources: FleetResource[] = live.resources.map((r: any) => {
    const m = metricsByRes.get(r.id)
    const vcpus = Number(r.vcpus || 0)
    const normalizedStatus = r.status === 'unknown' ? 'running' : r.status
    // Hetzner reports aggregate CPU% across all vCPUs (e.g., 150% on an 8-vCPU box = 19% avg)
    const normalizeCpu = (raw: number) => {
      const scaled = r.provider === 'hetzner' && vcpus > 1 && raw > 100 ? raw / vcpus : raw
      return Math.max(0, Math.min(100, Math.round(scaled)))
    }
    const isRunningCompute = r.kind === 'compute' && normalizedStatus === 'running'
    // Only render CPU sparklines when REAL telemetry points exist (never fake AWS curves)
    const cpuHist = isRunningCompute && m?.cpu?.length ? m.cpu.map(normalizeCpu) : []
    const cpuPct = cpuHist.length ? (cpuHist[cpuHist.length - 1] ?? 0) : 0
    const memPct = isRunningCompute && m?.mem?.length ? Math.max(0, Math.min(100, Math.round(m.mem[m.mem.length - 1] ?? 0))) : 0
    const rawMonthly = Number(r.monthlyEstimateCents ?? 0)
    const monthlyCents = rawMonthly > 0
      ? rawMonthly
      : (r.kind === 'compute' ? estimateInstanceMonthlyCents(r.provider, r.instanceType, normalizedStatus) : 0)
    return {
      id: r.id,
      externalId: r.externalId,
      provider: r.provider,
      accountLabel: r.accountLabel,
      kind: r.kind,
      name: r.name,
      region: r.region,
      city: r.location?.city || r.region,
      lat: r.location?.lat ?? 39.04,
      lon: r.location?.lon ?? -77.48,
      status: normalizedStatus,
      instanceType: r.instanceType,
      vcpus: r.vcpus,
      memoryGb: r.memoryMb ? Math.round(r.memoryMb / 1024) : undefined,
      diskGb: r.diskGb,
      ipv4: r.ipv4,
      cpuPct,
      memPct,
      cpuHistory: cpuHist,
      monthlyCents,
      tags: r.tags || {},
      sshCommand: buildLiveSshCommand(r),
      consoleUrl: buildCloudConsoleUrl(r),
      ...(r.provider === 'gcp'
        ? {
            zone: r.metadata?.zone ? String(r.metadata.zone) : undefined,
            projectId: String(r.metadata?.projectId || r.metadata?.project || sources.gcp.find(g => g.label === r.accountLabel)?.projectId || (sources.gcp.find(g => g.label === r.accountLabel)?.credentials as any)?.project_id || '') || undefined,
          }
        : {}),
    }
  })

  const posture: PostureItem[] = (live.findings || []).map((f: any) => ({
    id: f.id,
    provider: f.provider,
    resourceId: f.resourceId,
    resourceName: f.resourceName,
    severity: f.severity,
    category: f.category,
    title: f.title,
    description: f.description,
    remediation: f.remediation,
    remediationCli: buildLiveRemediationCli(f, resources),
    monthlySavingsCents: f.category === 'cost' ? 1200 : undefined,
  }))

  const liveSpendRows: SpendServiceRow[] = (live.spend || []).map((s: any) => ({
    provider: s.provider,
    service: s.service,
    mtdCents: Number(s.amountCents || 0),
    projectedCents: Number(s.projectedMonthCents || s.amountCents || 0),
  }))
  // Reconcile billed spend with running resource monthly estimates so KPIs and table rows match cleanly
  const dayOfMonth = Math.max(1, new Date().getUTCDate())
  const daysInMonth = new Date(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 0).getUTCDate()
  for (const p of ['aws', 'gcp', 'hetzner'] as const) {
    const pRes = resources.filter(r => r.provider === p)
    if (pRes.length === 0)
      continue
    const billedProj = liveSpendRows.filter(s => s.provider === p).reduce((a, b) => a + b.projectedCents, 0)
    const estTotal = pRes.reduce((acc, r) => acc + (r.monthlyCents || 0), 0)
    if (billedProj === 0 && estTotal > 0) {
      liveSpendRows.push({
        provider: p,
        service: p === 'gcp' ? 'Compute & Disks (Est.)' : p === 'aws' ? 'AWS Compute (Est.)' : 'Hetzner Cloud (Est.)',
        mtdCents: Math.round((estTotal * dayOfMonth) / daysInMonth),
        projectedCents: estTotal,
      })
    }
    else if (p === 'aws' && estTotal > billedProj + 500) {
      const delta = estTotal - billedProj
      liveSpendRows.push({
        provider: 'aws',
        service: 'EC2 Running Compute (Est. Run Rate)',
        mtdCents: 0,
        projectedCents: delta,
      })
    }
  }
  const spend = liveSpendRows

  const nowIso = new Date().toISOString()
  const alerts: FleetAlert[] = [
    ...resources
      .filter(r => r.status === 'degraded')
      .map(r => ({
        id: `live-deg-${r.externalId}`,
        provider: r.provider,
        resourceName: r.name,
        severity: 'high' as const,
        title: `Degraded ${r.kind} resource in ${r.region}`,
        status: 'open' as const,
        openedAt: nowIso,
      })),
    ...posture
      .filter(f => f.severity === 'critical' || f.severity === 'high')
      .slice(0, 8)
      .map(f => ({
        id: `live-pos-${f.id}`,
        provider: f.provider,
        resourceName: f.resourceName,
        severity: f.severity === 'critical' ? 'critical' as const : 'high' as const,
        title: f.title,
        status: 'open' as const,
        openedAt: nowIso,
      })),
  ]

  const rawWarnings = live.warnings
  const isBenignDisabledApi = (w: string) => /API has not been used in project|is disabled\. Enable it/i.test(w)
  const warnings = rawWarnings.filter((w: string) => !isBenignDisabledApi(w))
  const diagnosticWarnings = rawWarnings.filter(isBenignDisabledApi)
  const connectedProviders = (['aws', 'gcp', 'hetzner'] as const).filter(p => resources.some(r => r.provider === p))

  // Detect stopped-but-still-billed Hetzner servers & large block volumes as proactive FinOps waste findings
  for (const r of resources) {
    if (r.provider === 'hetzner' && r.kind === 'compute' && r.status === 'stopped' && r.monthlyCents > 0) {
      posture.push({
        id: `cost-stopped-${r.externalId}`,
        provider: 'hetzner',
        resourceId: r.id,
        resourceName: r.name,
        severity: 'medium',
        category: 'cost',
        title: `Stopped Hetzner server still billing $${(r.monthlyCents / 100).toFixed(2)}/mo`,
        description: `Hetzner bills 100% of ${r.instanceType || 'server'} cost while powered off. Snapshot and delete if no longer needed.`,
        remediation: `Snapshot ${r.name} and delete it to save $${(r.monthlyCents / 100).toFixed(2)}/mo immediately.`,
        remediationCli: `hcloud server create-image --type snapshot --description "archive-${r.name}" ${r.name} && hcloud server delete ${r.name}`,
        monthlySavingsCents: r.monthlyCents,
      })
    }
    else if (r.kind === 'volume' && (r.diskGb || 0) >= 200 && r.monthlyCents >= 1000) {
      posture.push({
        id: `cost-vol-${r.externalId}`,
        provider: r.provider,
        resourceId: r.id,
        resourceName: r.name,
        severity: 'low',
        category: 'cost',
        title: `Large ${r.diskGb} GB block volume costing $${(r.monthlyCents / 100).toFixed(2)}/mo`,
        description: `Volume ${r.name} (${r.diskGb} GB) adds recurring block storage cost on top of included server NVMe.`,
        remediation: `Prune old releases or move cold build artifacts to S3/R2 to shrink or retire ${r.name}.`,
        remediationCli: r.provider === 'hetzner' ? `hcloud volume describe ${r.name}` : `aws ec2 describe-volumes --volume-ids ${r.externalId}`,
        monthlySavingsCents: Math.round(r.monthlyCents * 0.5),
      })
    }
  }

  return { resources, spend, posture, alerts, warnings, diagnosticWarnings, connectedProviders }
}

const SAMPLE_SPEND: SpendServiceRow[] = [
  { provider: 'aws', service: 'EC2 Compute', mtdCents: 11200, projectedCents: 18400 },
  { provider: 'aws', service: 'RDS Postgres', mtdCents: 9800, projectedCents: 16200 },
  { provider: 'aws', service: 'S3 & Egress', mtdCents: 2800, projectedCents: 4600 },
  { provider: 'gcp', service: 'Compute Engine', mtdCents: 13200, projectedCents: 21800 },
  { provider: 'gcp', service: 'Cloud Run', mtdCents: 3100, projectedCents: 5400 },
  { provider: 'gcp', service: 'Cloud Storage', mtdCents: 1450, projectedCents: 2400 },
  { provider: 'hetzner', service: 'Cloud Servers', mtdCents: 6500, projectedCents: 10870 },
  { provider: 'hetzner', service: 'Volumes & IPs', mtdCents: 680, projectedCents: 1140 },
]

/** No team has this id, so the sample fleet never shows a team's own settings. */
const SAMPLE_TEAM = 'sample'

const NO_FLEET: LiveFleetData = { resources: [], spend: [], posture: [], alerts: [], warnings: [], diagnosticWarnings: [], connectedProviders: [] }

/** Reads a team's fleet once, however many requests ask for it at the same time. */
async function readFleet(teamId: string, refresh: boolean): Promise<{ source: FleetSource, data: LiveFleetData }> {
  const sources = await resolveFleetSources(teamId)
  if (!sources.aws.length && !sources.gcp.length && !sources.hetzner.length) {
    if (sources.problems.length)
      return { source: 'unavailable', data: { ...NO_FLEET, warnings: sources.problems } }
    // The sample fleet stands in only for the sample workspace.
    return teamId === 'team-default' && isDemoDataEnabled()
      ? { source: 'baseline', data: sampleFleet() }
      : { source: 'empty', data: NO_FLEET }
  }

  const { key } = sources
  const cached = refresh ? undefined : liveSnapshotCache.get(key)
  if (cached && cached.expiresAt > Date.now())
    return { source: 'live', data: cached.data }

  let pending = collectionsInFlight.get(key)
  if (!pending) {
    pending = collectLiveFleet(sources).catch(() => null).finally(() => collectionsInFlight.delete(key))
    collectionsInFlight.set(key, pending)
  }
  const data = await pending
  if (data) {
    liveSnapshotCache.set(key, { expiresAt: Date.now() + LIVE_CACHE_TTL_MS, data })
    lastGoodFleet.set(key, data)
    return { source: 'live', data }
  }

  const warning = 'None of the connected cloud accounts answered. Check their credentials under Cloud Accounts.'
  const last = lastGoodFleet.get(key)
  return last
    ? { source: 'stale', data: { ...last, warnings: [warning, ...sources.problems] } }
    : { source: 'unavailable', data: { ...NO_FLEET, warnings: [warning, ...sources.problems] } }
}

function sampleFleet(): LiveFleetData {
  return {
    resources: BASELINE_RESOURCES,
    spend: SAMPLE_SPEND,
    posture: BASELINE_POSTURE,
    alerts: BASELINE_ALERTS,
    warnings: [],
    diagnosticWarnings: [],
    connectedProviders: ['aws', 'gcp', 'hetzner'],
  }
}

export async function getFleetSnapshot(options: {
  teamId?: string
  provider?: string
  kind?: string
  region?: string
  query?: string
  refresh?: boolean
  /** Shows the sample fleet and reads nothing else. For pages anyone can open. */
  sample?: boolean
} = {}): Promise<FleetSnapshot> {
  const teamId = options.teamId || 'team-default'
  const { source, data } = options.sample
    ? { source: 'baseline' as const, data: sampleFleet() }
    : await readFleet(teamId, Boolean(options.refresh))

  // The reading is shared, so what is added below goes into copies.
  let resources = [...data.resources]
  const spend = [...data.spend]
  const posture = [...data.posture]
  const alerts = [...data.alerts]
  const { warnings, diagnosticWarnings, connectedProviders } = data

  // Always sort compute, databases, and serverless nodes above buckets and firewalls
  resources = sortResourcesComputeFirst(resources)

  // A firewall is orphaned when its host is gone, so this has to see the whole
  // fleet: after a filter the host may only be hidden.
  const allOrphans = findOrphanedResources(resources, providersWithoutComputeListing(warnings))

  // Apply filters
  if (options.provider && options.provider !== 'all') {
    resources = resources.filter(r => r.provider === options.provider)
  }
  if (options.kind && options.kind !== 'all') {
    resources = resources.filter(r => r.kind === options.kind)
  }
  if (options.region && options.region !== 'all') {
    resources = resources.filter(r => r.region === options.region)
  }
  if (options.query) {
    const q = options.query.toLowerCase().trim()
    resources = resources.filter(r =>
      r.name.toLowerCase().includes(q)
      || r.region.toLowerCase().includes(q)
      || r.provider.includes(q)
      || (r.instanceType || '').toLowerCase().includes(q)
      || (r.ipv4 || '').includes(q)
      || Object.values(r.tags).some(v => v.toLowerCase().includes(q)),
    )
  }

  const dailySpend = source !== 'baseline'
    ? listDailySpend(teamId)
    : [
        { label: 'Dec 07', aws: 13.1, gcp: 9.8, hetzner: 4.1 },
        { label: 'Dec 08', aws: 12.8, gcp: 10.2, hetzner: 4.1 },
        { label: 'Dec 09', aws: 13.4, gcp: 11.4, hetzner: 4.2 },
        { label: 'Dec 10', aws: 13.0, gcp: 10.9, hetzner: 4.2 },
        { label: 'Dec 11', aws: 13.9, gcp: 11.8, hetzner: 4.3 },
        { label: 'Dec 12', aws: 12.6, gcp: 9.4, hetzner: 4.2 },
        { label: 'Dec 13', aws: 12.9, gcp: 9.6, hetzner: 4.2 },
        { label: 'Dec 14', aws: 13.5, gcp: 10.8, hetzner: 4.3 },
        { label: 'Dec 15', aws: 14.1, gcp: 11.5, hetzner: 4.4 },
        { label: 'Dec 16', aws: 13.7, gcp: 11.1, hetzner: 4.3 },
      ]

  const creditsCfg = getCloudCredits(options.sample ? SAMPLE_TEAM : teamId)
  const emptyCredit = (mode: 'pool' | 'monthly', label: string): ProviderCreditSummary => ({
    mode,
    label,
    balanceCents: 0,
    estimatedRemainingCents: 0,
    monthlyAllowanceCents: 0,
    appliedMtdCents: 0,
    appliedProjectedCents: 0,
    remainingAfterMonthCents: 0,
    unusedMonthlyCents: 0,
    runwayMonths: null,
    lowRunway: false,
  })
  const byProvider: FleetSnapshot['byProvider'] = {
    aws: { resources: 0, mtdSpendCents: 0, projectedCents: 0, grossMtdSpendCents: 0, grossProjectedCents: 0, creditAppliedMtdCents: 0, creditAppliedProjectedCents: 0, credit: emptyCredit('pool', 'AWS Credits'), avgCpu: 0 },
    gcp: { resources: 0, mtdSpendCents: 0, projectedCents: 0, grossMtdSpendCents: 0, grossProjectedCents: 0, creditAppliedMtdCents: 0, creditAppliedProjectedCents: 0, credit: emptyCredit('monthly', 'Google Cloud Monthly Credits'), avgCpu: 0 },
    hetzner: { resources: 0, mtdSpendCents: 0, projectedCents: 0, grossMtdSpendCents: 0, grossProjectedCents: 0, creditAppliedMtdCents: 0, creditAppliedProjectedCents: 0, credit: emptyCredit('pool', 'Hetzner Credits'), avgCpu: 0 },
  }

  for (const p of ['aws', 'gcp', 'hetzner'] as const) {
    const pRes = resources.filter(r => r.provider === p)
    const computeNodes = pRes.filter(r => r.cpuPct > 0)
    const grossMtd = spend.filter(s => s.provider === p).reduce((sum, s) => sum + s.mtdCents, 0)
    const grossProj = spend.filter(s => s.provider === p).reduce((sum, s) => sum + s.projectedCents, 0)
    const cfg = creditsCfg[p]
    const coverage = computeCreditCoverage(cfg, grossMtd, grossProj)
    const { appliedMtdCents, appliedProjectedCents, runwayMonths, lowRunway } = coverage

    if (lowRunway && !alerts.some(a => a.id === `credit-runway-${p}`)) {
      alerts.push({
        id: `credit-runway-${p}`,
        provider: p,
        resourceName: cfg.label,
        severity: 'high',
        title: `${p.toUpperCase()} credit runway under 60 days (${runwayMonths} mo remaining)`,
        status: 'open',
        openedAt: new Date().toISOString(),
      })
    }

    byProvider[p] = {
      resources: pRes.length,
      grossMtdSpendCents: grossMtd,
      grossProjectedCents: grossProj,
      creditAppliedMtdCents: appliedMtdCents,
      creditAppliedProjectedCents: appliedProjectedCents,
      mtdSpendCents: Math.max(0, grossMtd - appliedMtdCents),
      projectedCents: Math.max(0, grossProj - appliedProjectedCents),
      credit: {
        mode: cfg.mode,
        label: cfg.label,
        asOfDate: cfg.asOfDate,
        ...coverage,
      },
      avgCpu: computeNodes.length
        ? Math.round(computeNodes.reduce((sum, r) => sum + r.cpuPct, 0) / computeNodes.length)
        : 0,
    }
  }

  const grossMtdSpendCents = byProvider.aws.grossMtdSpendCents + byProvider.gcp.grossMtdSpendCents + byProvider.hetzner.grossMtdSpendCents
  const grossProjectedSpendCents = byProvider.aws.grossProjectedCents + byProvider.gcp.grossProjectedCents + byProvider.hetzner.grossProjectedCents
  const creditAppliedMtdCents = byProvider.aws.creditAppliedMtdCents + byProvider.gcp.creditAppliedMtdCents + byProvider.hetzner.creditAppliedMtdCents
  const creditAppliedProjectedCents = byProvider.aws.creditAppliedProjectedCents + byProvider.gcp.creditAppliedProjectedCents + byProvider.hetzner.creditAppliedProjectedCents
  const mtdSpendCents = Math.max(0, grossMtdSpendCents - creditAppliedMtdCents)
  const projectedSpendCents = Math.max(0, grossProjectedSpendCents - creditAppliedProjectedCents)
  const totalCreditBalanceCents = byProvider.aws.credit.balanceCents + byProvider.gcp.credit.balanceCents + byProvider.hetzner.credit.balanceCents
  const totalMonthlyCreditAllowanceCents = byProvider.aws.credit.monthlyAllowanceCents + byProvider.gcp.credit.monthlyAllowanceCents + byProvider.hetzner.credit.monthlyAllowanceCents
  const wasteSavingsCents = posture.reduce((s, p) => s + (p.monthlySavingsCents ?? 0), 0)
  const criticalCount = posture.filter(p => p.severity === 'critical').length
  const highCount = posture.filter(p => p.severity === 'high').length
  const postureScore = Math.max(0, 100 - criticalCount * 14 - highCount * 8 - posture.length * 2)

  const visibleIds = new Set(resources.map(r => r.id))
  const orphanedResources = allOrphans.filter(o => visibleIds.has(o.id))
  const partialSnap: FleetSnapshot = {
    source,
    collectedAt: new Date().toISOString(),
    connectedProviders,
    warnings,
    diagnosticWarnings,
    orphanedResources,
    resources,
    spend,
    dailySpend,
    posture,
    alerts,
    totals: {
      resources: resources.length,
      running: resources.filter(r => r.status === 'running').length,
      degraded: resources.filter(r => r.status === 'degraded').length,
      mtdSpendCents,
      projectedSpendCents,
      grossMtdSpendCents,
      grossProjectedSpendCents,
      creditAppliedMtdCents,
      creditAppliedProjectedCents,
      totalCreditBalanceCents,
      totalMonthlyCreditAllowanceCents,
      potentialSavingsCents: wasteSavingsCents,
      openAlerts: alerts.filter(a => a.status === 'open').length,
      postureScore,
    },
    byProvider,
  }
  const armSpotSavings = analyzeArm64SpotSavings(partialSnap).totalMonthlySavingsCents
  partialSnap.totals.potentialSavingsCents = wasteSavingsCents + armSpotSavings
  return partialSnap
}

/**
 * Interactive multi-cloud cost comparison calculator (powers /tools/cloud-cost-compare).
 * Uses published on-demand US/EU baseline pricing across AWS, Google Cloud, and Hetzner.
 */
export function compareMultiCloudCost(input: CloudCostCompareInput): CloudCostEstimate[] {
  const vcpus = Math.max(1, Math.min(128, Math.round(input.vcpus || 4)))
  const memGb = Math.max(1, Math.min(512, Math.round(input.memoryGb || 16)))
  const diskGb = Math.max(10, Math.min(20_000, Math.round(input.diskGb || 160)))
  const egressTb = Math.max(0, Math.min(500, Number(input.egressTb || 1)))

  const awsCompute = Math.round((vcpus * 2350 + memGb * 320))
  const awsStorage = Math.round(diskGb * 8)
  const awsEgress = Math.round(egressTb * 9000)

  const gcpCompute = Math.round((vcpus * 2280 + memGb * 310))
  const gcpStorage = Math.round(diskGb * 10)
  const gcpEgress = Math.round(egressTb * 8500)

  const hetznerCompute = Math.round((vcpus * 340 + memGb * 95))
  const hetznerStorage = Math.round(diskGb * 5.2)
  // Hetzner includes 20 TB free traffic per server, then ~$1.10/TB
  const hetznerBillableTb = Math.max(0, egressTb - 20)
  const hetznerEgress = Math.round(hetznerBillableTb * 110)

  return [
    {
      provider: 'hetzner',
      label: 'Hetzner Cloud',
      recommendedTier: vcpus <= 4 ? 'cax21 / cpx31' : vcpus <= 8 ? 'cax31 / ccx23' : 'cax41 / ccx33',
      computeMonthlyCents: hetznerCompute,
      storageMonthlyCents: hetznerStorage,
      egressMonthlyCents: hetznerEgress,
      totalMonthlyCents: hetznerCompute + hetznerStorage + hetznerEgress,
    },
    {
      provider: 'gcp',
      label: 'Google Cloud',
      recommendedTier: vcpus <= 4 ? 'e2-standard-4' : vcpus <= 8 ? 'n2-standard-8' : 'n2-standard-16',
      computeMonthlyCents: gcpCompute,
      storageMonthlyCents: gcpStorage,
      egressMonthlyCents: gcpEgress,
      totalMonthlyCents: gcpCompute + gcpStorage + gcpEgress,
    },
    {
      provider: 'aws',
      label: 'AWS',
      recommendedTier: vcpus <= 4 ? 'm7g.xlarge' : vcpus <= 8 ? 'm7g.2xlarge' : 'r8g.4xlarge',
      computeMonthlyCents: awsCompute,
      storageMonthlyCents: awsStorage,
      egressMonthlyCents: awsEgress,
      totalMonthlyCents: awsCompute + awsStorage + awsEgress,
    },
  ]
}

export function exportSpendCsv(snapshot: FleetSnapshot): string {
  const escapeCsv = (val: string | number) => {
    const str = String(val)
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
  }
  const lines = ['provider,service,mtd_usd,projected_usd']
  for (const row of snapshot.spend) {
    lines.push([
      escapeCsv(row.provider.toUpperCase()),
      escapeCsv(row.service),
      (row.mtdCents / 100).toFixed(2),
      (row.projectedCents / 100).toFixed(2),
    ].join(','))
  }
  lines.push(['TOTAL', 'All Providers', (snapshot.totals.mtdSpendCents / 100).toFixed(2), (snapshot.totals.projectedSpendCents / 100).toFixed(2)].join(','))
  return `${lines.join('\n')}\n`
}

export function compareDatadogMonthlyBill(input: { hosts: number, containers: number, logGb: number }): {
  datadogMonthlyUsd: number
  infrahqPlan: string
  infrahqMonthlyUsd: number
  annualSavingsUsd: number
} {
  const hosts = Math.max(1, Math.min(500, Math.round(input.hosts || 15)))
  const containers = Math.max(0, Math.min(5000, Math.round(input.containers || 80)))
  const logGb = Math.max(0, Math.min(2000, Math.round(input.logGb || 100)))
  // Datadog Pro Infra ($15/host) + APM/Logs baseline ($1/extra container above 5/host + $1.70/GB logs)
  const extraContainers = Math.max(0, containers - hosts * 5)
  const datadogMonthlyUsd = Math.round(hosts * 23 + extraContainers * 1 + logGb * 1.7)
  const infrahqPlan = hosts <= 10 ? 'Open Source' : hosts <= 50 ? 'Pro' : hosts <= 250 ? 'Team' : 'Scale'
  const infrahqMonthlyUsd = hosts <= 10 ? 0 : hosts <= 50 ? 29 : hosts <= 250 ? 79 : 249
  const annualSavingsUsd = Math.max(0, (datadogMonthlyUsd - infrahqMonthlyUsd) * 12)
  return { datadogMonthlyUsd, infrahqPlan, infrahqMonthlyUsd, annualSavingsUsd }
}

function findAccountFor(node: { provider: ProviderId, accountLabel?: string }, teamId: string): StoredAccountRecord | undefined {
  const accounts = listStoredAccounts(teamId).filter(a => a.provider === node.provider)
  // The label names the account. Without a match, a single account is the only candidate.
  return accounts.find(a => a.label === node.accountLabel) || (accounts.length === 1 ? accounts[0] : undefined)
}

/** Finds the credential for a resource: the team's own account, or the host's login where that is allowed. */
async function resolveActionAccess(node: { name: string, provider: ProviderId, accountLabel?: string, projectId?: string }, teamId: string): Promise<{ ok: true, access: ActionAccess } | { ok: false, status: number, error: string }> {
  const account = findAccountFor(node, teamId)
  if (account && hasStoredCredential(account)) {
    const read = readCloudAccess(account)
    if (!read.ok)
      return { ok: false, status: 409, error: read.error }
    if (read.access.kind !== 'gcloud-cli' && read.access.kind !== 'profile')
      return { ok: true, access: read.access }
  }
  if (mayUseHostCredentials(teamId) && isLiveLocalEnabled()) {
    if (node.provider === 'hetzner') {
      const local = readLocalHetznerToken()
      if (local)
        return { ok: true, access: { provider: 'hetzner', kind: 'token', token: local.token } }
    }
    else if (node.provider === 'aws') {
      const profile = node.accountLabel?.startsWith('aws-') ? node.accountLabel.slice(4) : readLocalAwsProfile()?.profile
      if (profile)
        return { ok: true, access: { provider: 'aws', kind: 'profile', profile } }
    }
    else {
      const accessToken = await readLocalGcloudAccessToken()
      if (accessToken)
        return { ok: true, access: { provider: 'gcp', kind: 'token', accessToken, projectId: node.projectId } }
    }
  }
  return { ok: false, status: 409, error: `No connected account can act on ${node.name}. Connect one under Cloud Accounts.` }
}

/**
 * RBAC and account-consent gated operator action executor.
 * Enforces `allowWriteActions` on mutating actions (snapshot/reboot/start/stop)
 * and logs an immutable audit entry for every execution.
 */
export async function executeGatedResourceAction(
  resourceId: string,
  action: 'healthcheck' | 'snapshot' | 'reboot' | 'poweroff' | 'poweron' | 'delete',
  ctx: AuthContext,
  opts: { confirmName?: string } = {},
): Promise<
  | { ok: true, receipt: { id: string, resourceId: string, resourceName: string, action: string, rbacScope: string, latencyMs: number, status: string, liveExecuted?: boolean, detail?: string, executedAt: string } }
  | { ok: false, status: number, error: string }
> {
  const started = Date.now()
  const snap = await getFleetSnapshot({ teamId: ctx.teamId })
  const node = snap.resources.find(r => r.id === resourceId)
  if (!node) {
    return { ok: false, status: 404, error: `Resource not found: ${resourceId}` }
  }

  if (action === 'delete' && opts.confirmName !== node.name) {
    return {
      ok: false,
      status: 400,
      error: `Destructive delete requires confirmName === "${node.name}".`,
    }
  }

  if (action !== 'healthcheck') {
    const account = findAccountFor(node, ctx.teamId)
    if (account && !account.allowWriteActions) {
      return {
        ok: false,
        status: 403,
        error: `Account "${account.label}" (${account.provider}) is read-only. Enable opt-in write actions in Cloud Accounts before running "${action}".`,
      }
    }
  }

  let status = node.status === 'degraded' ? 'degraded' : 'healthy'
  let detail: string | undefined

  if (action !== 'healthcheck') {
    if (snap.source === 'baseline')
      return { ok: false, status: 409, error: `${node.name} is part of the sample fleet. Connect a cloud account to run "${action}" on your own resources.` }
    const access = await resolveActionAccess(node, ctx.teamId)
    if (!access.ok)
      return access
    const result = await runCloudAction(access.access, node, action)
    if (!result.ok) {
      recordAuditLog({
        teamId: ctx.teamId,
        actor: ctx.actorEmail,
        role: ctx.role,
        action: `resource.${action}.failed`,
        targetType: 'resource',
        targetId: node.id,
        metadata: { provider: node.provider, region: node.region, error: result.error },
      })
      return result
    }
    status = 'accepted'
    detail = result.detail
    clearLiveFleetCache()
  }
  const liveExecuted = action !== 'healthcheck'

  const receipt = {
    id: `act-${Date.now().toString(36)}`,
    resourceId: node.id,
    resourceName: node.name,
    action,
    rbacScope: action === 'healthcheck' ? 'team:owner,admin,operator,viewer' : 'team:owner,admin,operator',
    latencyMs: Math.max(1, Date.now() - started),
    status,
    liveExecuted,
    detail,
    executedAt: new Date().toISOString(),
  }

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: `resource.${action}`,
    targetType: 'resource',
    targetId: node.id,
    metadata: { provider: node.provider, region: node.region, status: receipt.status, liveExecuted },
  })

  return { ok: true, receipt }
}

/**
 * Gated 1-click posture remediation planner & live executor (with dry-run preview by default).
 */
export async function executeGatedPostureRemediation(
  findingId: string,
  ctx: AuthContext,
  opts: { execute?: boolean, expectedCommand?: string } = {},
): Promise<
  | { ok: true, dryRun: boolean, executable: boolean, findingId: string, command: string, output: string }
  | { ok: false, status: number, error: string }
> {
  const snap = await getFleetSnapshot({ teamId: ctx.teamId })
  const finding = snap.posture.find(f => f.id === findingId)
  if (!finding)
    return { ok: false, status: 404, error: `Posture finding not found: ${findingId}` }

  const resource = snap.resources.find(r => r.id === finding.resourceId)
  const accountLabel = resource?.accountLabel || finding.resourceId.split(':')[1]
  const plan = planRemediation({ ...finding, ...remediationContext({ ...finding, accountLabel }, snap.resources) })
  const command = plan?.command || finding.remediationCli || finding.remediation

  if (!opts.execute) {
    return {
      ok: true,
      dryRun: true,
      executable: Boolean(plan) && snap.source !== 'baseline',
      findingId: finding.id,
      command,
      output: plan ? 'Nothing was changed. Confirm to run this command.' : 'InfraHQ cannot fix this one by itself. Run the command, then mark the finding fixed.',
    }
  }

  if (snap.source === 'baseline')
    return { ok: false, status: 409, error: 'This finding is part of the sample fleet, so there is nothing to change.' }
  if (!plan)
    return { ok: false, status: 501, error: `InfraHQ cannot fix this one by itself. Nothing was changed. Run: ${command}` }
  // The person agreed to a command. If the fleet has moved on since, ask again.
  if (opts.expectedCommand !== undefined && opts.expectedCommand !== plan.command)
    return { ok: false, status: 409, error: 'The fix for this finding has changed. Review it again.' }

  const target = { name: finding.resourceName, provider: finding.provider, accountLabel, projectId: resource?.projectId }
  const account = findAccountFor(target, ctx.teamId)
  if (account && !account.allowWriteActions)
    return { ok: false, status: 403, error: `Account "${account.label}" (${account.provider}) is read-only. Enable opt-in write actions in Cloud Accounts first.` }
  const access = await resolveActionAccess(target, ctx.teamId)
  if (!access.ok)
    return access
  const result = await plan.run(access.access)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: result.ok ? 'posture.remediate' : 'posture.remediate.failed',
    targetType: 'posture',
    targetId: finding.id,
    metadata: { provider: finding.provider, resourceName: finding.resourceName, command, output: result.ok ? result.detail : result.error },
  })
  if (!result.ok)
    return result
  clearLiveFleetCache()
  return { ok: true, dryRun: false, executable: true, findingId: finding.id, command, output: result.detail }
}

/**
 * Builds an interactive multi-cloud service topology graph linking
 * Cloud Accounts -> Servers & Managed Databases -> Projects & Environments -> HQ Suite Add-ons (`#258`).
 */
export async function buildServiceTopologyGraph(teamId = 'team-default'): Promise<{
  nodes: Array<{ id: string, kind: 'cloud' | 'server' | 'database' | 'project' | 'hq', label: string, sublabel: string, status: string, provider?: string }>
  edges: Array<{ from: string, to: string, label: string }>
}> {
  const { listHqConnections, listManagedDatabases, listProjects, listServers } = await import('../Support/state-store')
  const accounts = listStoredAccounts(teamId)
  const servers = listServers(teamId)
  const dbs = listManagedDatabases(teamId)
  const projects = listProjects(teamId)
  const hq = listHqConnections(teamId)

  const nodes: Array<{ id: string, kind: 'cloud' | 'server' | 'database' | 'project' | 'hq', label: string, sublabel: string, status: string, provider?: string }> = []
  const edges: Array<{ from: string, to: string, label: string }> = []

  for (const acc of accounts) {
    nodes.push({ id: acc.id, kind: 'cloud', label: acc.label, sublabel: `${acc.provider.toUpperCase()} · ${acc.region}`, status: acc.status, provider: acc.provider })
  }
  for (const srv of servers) {
    nodes.push({ id: srv.id, kind: 'server', label: srv.name, sublabel: `${srv.instanceType} · ${srv.ipv4}`, status: srv.status, provider: srv.provider })
    const parentAcc = accounts.find(a => a.id === srv.accountId) || accounts.find(a => a.provider === srv.provider)
    if (parentAcc)
      edges.push({ from: parentAcc.id, to: srv.id, label: 'hosts' })
  }
  for (const db of dbs) {
    nodes.push({ id: db.id, kind: 'database', label: db.name, sublabel: `${db.engine} ${db.version} · ${db.region}`, status: db.status, provider: db.provider })
    const parentAcc = accounts.find(a => a.provider === db.provider)
    if (parentAcc)
      edges.push({ from: parentAcc.id, to: db.id, label: 'data' })
  }
  for (const proj of projects) {
    nodes.push({ id: proj.id, kind: 'project', label: proj.name, sublabel: `${proj.framework} · ${proj.deployTarget}`, status: 'active', provider: proj.provider })
    const targetSrv = servers.find(s => s.provider === proj.provider)
    if (targetSrv)
      edges.push({ from: proj.id, to: targetSrv.id, label: 'deploys-to' })
    for (const addon of proj.hqAddons) {
      const conn = hq.find(c => c.service === addon)
      if (conn)
        edges.push({ from: proj.id, to: conn.id, label: 'streams' })
    }
  }
  for (const conn of hq) {
    nodes.push({ id: conn.id, kind: 'hq', label: conn.service.toUpperCase(), sublabel: conn.url.replace(/^https?:\/\//, ''), status: conn.status })
  }

  return { nodes, edges }
}


/**
 * What the fleet costs per unit of something. InfraHQ does not count requests,
 * so the cost of a million of them is known only to a caller who does.
 */
export function computeUnitEconomics(snapshot: FleetSnapshot, monthlyRequests?: number): {
  costPerMillionRequestsUsd: number | null
  costPerNodeMonthlyUsd: number
  providerEfficiencyRank: Array<{ provider: ProviderId, resources: number, monthlyUsd: number, usdPerResource: number }>
} {
  const totalUsd = snapshot.totals.projectedSpendCents / 100
  const costPerMillionRequestsUsd = monthlyRequests ? Number((totalUsd / (monthlyRequests / 1_000_000)).toFixed(2)) : null
  const costPerNodeMonthlyUsd = Number((totalUsd / Math.max(1, snapshot.totals.resources)).toFixed(2))

  const providerEfficiencyRank = (['hetzner', 'gcp', 'aws'] as ProviderId[]).map((p) => {
    const info = snapshot.byProvider[p]
    const monthlyUsd = Number((info.projectedCents / 100).toFixed(2))
    return {
      provider: p,
      resources: info.resources,
      monthlyUsd,
      usdPerResource: info.resources > 0 ? Number((monthlyUsd / info.resources).toFixed(2)) : 0,
    }
  }).sort((a, b) => a.usdPerResource - b.usdPerResource)

  return {
    costPerMillionRequestsUsd,
    costPerNodeMonthlyUsd,
    providerEfficiencyRank,
  }
}

/**
 * Providers whose servers could not be listed in full, read from the
 * collectors' warnings. Their firewalls must not be offered for deletion.
 */
export function providersWithoutComputeListing(warnings: string[]): Set<ProviderId> {
  const incomplete = new Set<ProviderId>()
  for (const warning of warnings) {
    if (/^aws\b/i.test(warning) && /ec2|collector|timed out|credential/i.test(warning))
      incomplete.add('aws')
    else if (/^(?:gcp|google)\b/i.test(warning) && /compute|collector|timed out|credential|token/i.test(warning))
      incomplete.add('gcp')
    else if (/^hetzner\b/i.test(warning))
      incomplete.add('hetzner')
  }
  return incomplete
}

/**
 * Detects orphaned cloud hygiene items (unattached firewalls whose host was deleted,
 * unattached block volumes, or stopped Hetzner servers still incurring monthly fees).
 */
export function findOrphanedResources(resources: FleetResource[], incompleteProviders: ReadonlySet<ProviderId> = new Set()): OrphanedResourceItem[] {
  const items: OrphanedResourceItem[] = []
  const computeNames = new Set(resources.filter(r => r.kind === 'compute').map(r => r.name.toLowerCase()))

  for (const r of resources) {
    // Without the provider's server list, a missing host proves nothing.
    if (r.kind === 'firewall' && r.name.endsWith('-fw') && !incompleteProviders.has(r.provider)) {
      const expectedHost = r.name.slice(0, -3).toLowerCase()
      if (expectedHost && !computeNames.has(expectedHost)) {
        items.push({
          id: r.id,
          externalId: r.externalId,
          provider: r.provider,
          kind: r.kind,
          name: r.name,
          region: r.region,
          reason: `Host "${r.name.slice(0, -3)}" no longer exists`,
          monthlyCents: r.monthlyCents,
          cleanupCli: r.provider === 'hetzner' ? `hcloud firewall delete ${r.name}` : `aws ec2 delete-security-group --group-name ${r.name}`,
        })
      }
    }
    else if (r.kind === 'volume' && (r.tags?.attached === 'false' || r.status === 'stopped')) {
      items.push({
        id: r.id,
        externalId: r.externalId,
        provider: r.provider,
        kind: r.kind,
        name: r.name,
        region: r.region,
        reason: 'Unattached block volume incurring storage charges',
        monthlyCents: r.monthlyCents,
        cleanupCli: r.provider === 'hetzner' ? `hcloud volume delete ${r.name}` : `aws ec2 delete-volume --volume-id ${r.externalId}`,
      })
    }
  }
  return items
}

/**
 * Production-safe, credit-aware ARM64 (AWS Graviton / Hetzner CAX) & Spot/Preemptible Advisor (`#340`).
 * Never suggests Spot for production/database nodes or larger tiers for micro instances.
 */
export function analyzeArm64SpotSavings(snapshot: FleetSnapshot): {
  totalMonthlySavingsCents: number
  cashMonthlySavingsCents: number
  creditRunwaySavingsCents: number
  recommendations: Array<{
    resourceId: string
    resourceName: string
    currentProvider: ProviderId
    currentTier: string
    recommendedTier: string
    strategy: 'arm64-graviton' | 'hetzner-cax' | 'spot-preemptible' | 'stopped-server'
    savingsKind: 'cash' | 'credit-runway'
    monthlySavingsCents: number
    compatibilityNote: string
  }>
} {
  const recommendations: Array<{
    resourceId: string
    resourceName: string
    currentProvider: ProviderId
    currentTier: string
    recommendedTier: string
    strategy: 'arm64-graviton' | 'hetzner-cax' | 'spot-preemptible' | 'stopped-server'
    savingsKind: 'cash' | 'credit-runway'
    monthlySavingsCents: number
    compatibilityNote: string
  }> = []

  const isProdNode = (r: FleetResource) =>
    r.tags?.env === 'production'
    || r.kind === 'database'
    || /(?:^|[-_.])(prod|production|primary|db|postgres|mysql|redis|mail)(?:$|[-_.])/i.test(r.name)

  const kindFor = (provider: ProviderId): 'cash' | 'credit-runway' => {
    const info = snapshot.byProvider?.[provider]
    return info && info.projectedCents === 0 && info.creditAppliedProjectedCents > 0 ? 'credit-runway' : 'cash'
  }

  for (const r of snapshot.resources) {
    if (r.kind !== 'compute' && r.kind !== 'database')
      continue
    const tier = r.instanceType || ''

    // 1. Stopped-but-still-billed Hetzner servers (immediate 100% cash savings!)
    if (r.provider === 'hetzner' && r.status === 'stopped' && r.monthlyCents > 0) {
      recommendations.push({
        resourceId: r.id,
        resourceName: r.name,
        currentProvider: r.provider,
        currentTier: tier || 'stopped',
        recommendedTier: 'Snapshot & Delete',
        strategy: 'stopped-server',
        savingsKind: kindFor(r.provider),
        monthlySavingsCents: r.monthlyCents,
        compatibilityNote: 'Hetzner charges 100% for powered-off servers. Snapshot and delete to stop recurring billing.',
      })
      continue
    }

    // 2. Expensive Hetzner CPX tiers -> CX / CAX ARM64 (half price for equal or better specs)
    if (r.provider === 'hetzner' && /^cpx(?:32|41|51)$/i.test(tier) && r.monthlyCents > 2200) {
      const targetTier = (r.vcpus || 4) <= 4 ? 'Hetzner cax21 (ARM64) or cx43' : 'Hetzner cx43 / cax31'
      const targetCents = (r.vcpus || 4) <= 4 ? 709 : 1997
      if (r.monthlyCents > targetCents + 500) {
        recommendations.push({
          resourceId: r.id,
          resourceName: r.name,
          currentProvider: r.provider,
          currentTier: tier,
          recommendedTier: targetTier,
          strategy: 'hetzner-cax',
          savingsKind: kindFor(r.provider),
          monthlySavingsCents: r.monthlyCents - targetCents,
          compatibilityNote: 'Hetzner CX/CAX tiers deliver equal or higher vCPU/RAM at less than half the CPX monthly rate.',
        })
        continue
      }
    }

    // 3. Mid-to-large GCP x86 nodes -> right-sized Hetzner ARM64 (skip tiny <$25/mo e2-micro/e2-small probes!)
    if (r.provider === 'gcp' && /^(?:n2|e2|c2)-/.test(tier) && r.monthlyCents >= 2500) {
      const vcpus = r.vcpus || 2
      const target = vcpus <= 4 ? { label: 'Hetzner cax21 (ARM64) or GCP t2a-standard', cents: 709 }
        : vcpus <= 8 ? { label: 'Hetzner cax31 (ARM64) or GCP t2a-standard', cents: 1379 }
          : { label: 'Hetzner cax41 (ARM64) or GCP t2a-standard', cents: 2699 }
      if (r.monthlyCents > target.cents + 800) {
        const savings = Math.min(Math.round(r.monthlyCents * 0.42), r.monthlyCents - target.cents)
        recommendations.push({
          resourceId: r.id,
          resourceName: r.name,
          currentProvider: r.provider,
          currentTier: tier,
          recommendedTier: target.label,
          strategy: 'hetzner-cax',
          savingsKind: kindFor(r.provider),
          monthlySavingsCents: savings,
          compatibilityNote: kindFor(r.provider) === 'credit-runway'
            ? 'Extends GCP monthly credit headroom; Bun & Docker multi-arch images run natively on ARM64.'
            : 'Bun & Docker multi-arch images run natively on ARM64 with zero code changes.',
        })
      }
    }
    // 4. Non-Graviton AWS x86 instances -> Graviton4
    else if (r.provider === 'aws' && !/g\./.test(tier) && r.monthlyCents >= 5000) {
      const savings = Math.round(r.monthlyCents * 0.24)
      recommendations.push({
        resourceId: r.id,
        resourceName: r.name,
        currentProvider: r.provider,
        currentTier: tier || 'm6i.large',
        recommendedTier: tier.replace(/^([a-z]+)\d+[a-z]?\./, '$18g.') || 'r8g.large',
        strategy: 'arm64-graviton',
        savingsKind: kindFor(r.provider),
        monthlySavingsCents: savings,
        compatibilityNote: kindFor(r.provider) === 'credit-runway'
          ? 'Extends your AWS credit pool runway ~24% longer with higher single-core Graviton4 throughput.'
          : 'AWS Graviton4 delivers ~24% lower hourly cost and higher single-core Bun throughput.',
      })
    }
    // 5. Non-production stateless workers -> Spot/Preemptible (NEVER suggest for prod/primary/DB hosts!)
    else if (!isProdNode(r) && r.monthlyCents >= 4000) {
      const savings = Math.round(r.monthlyCents * 0.6)
      recommendations.push({
        resourceId: r.id,
        resourceName: r.name,
        currentProvider: r.provider,
        currentTier: tier || 'on-demand',
        recommendedTier: `${tier || 'compute'} (Spot / Preemptible)`,
        strategy: 'spot-preemptible',
        savingsKind: kindFor(r.provider),
        monthlySavingsCents: savings,
        compatibilityNote: 'Non-production stateless worker is ideal for Spot/Preemptible capacity with auto-fallback.',
      })
    }
  }

  const cashMonthlySavingsCents = recommendations.filter(r => r.savingsKind === 'cash').reduce((sum, r) => sum + r.monthlySavingsCents, 0)
  const creditRunwaySavingsCents = recommendations.filter(r => r.savingsKind === 'credit-runway').reduce((sum, r) => sum + r.monthlySavingsCents, 0)
  return {
    totalMonthlySavingsCents: cashMonthlySavingsCents + creditRunwaySavingsCents,
    cashMonthlySavingsCents,
    creditRunwaySavingsCents,
    recommendations,
  }
}

export interface UpstreamCloudStatus {
  provider: 'aws' | 'gcp' | 'hetzner' | 'cloudflare'
  name: string
  /** Unknown when the provider publishes nothing a program can read, or did not answer. */
  status: 'operational' | 'degraded' | 'unknown'
  summary: string
  statusPageUrl: string
  checkedAt: string
}

type StatusReading = Pick<UpstreamCloudStatus, 'status' | 'summary'>

const PROVIDER_FEEDS: Array<Pick<UpstreamCloudStatus, 'provider' | 'name' | 'statusPageUrl'> & { feed?: string, read?: (body: string) => StatusReading }> = [
  {
    provider: 'aws',
    name: 'Amazon Web Services',
    statusPageUrl: 'https://health.aws.amazon.com/health/status',
    feed: 'https://health.aws.amazon.com/public/currentevents',
    read: body => openEvents((JSON.parse(body) as Array<{ summary?: string, region_name?: string }>).map(e => [e.summary, e.region_name].filter(Boolean).join(', '))),
  },
  {
    provider: 'gcp',
    name: 'Google Cloud Platform',
    statusPageUrl: 'https://status.cloud.google.com',
    feed: 'https://status.cloud.google.com/incidents.json',
    read: body => openEvents((JSON.parse(body) as Array<{ end?: string, external_desc?: string }>).filter(e => !e.end).map(e => e.external_desc ?? '')),
  },
  // Hetzner's page has no feed.
  { provider: 'hetzner', name: 'Hetzner Cloud', statusPageUrl: 'https://status.hetzner.com' },
  {
    provider: 'cloudflare',
    name: 'Cloudflare',
    statusPageUrl: 'https://www.cloudflarestatus.com',
    feed: 'https://www.cloudflarestatus.com/api/v2/status.json',
    read: (body) => {
      const { status } = JSON.parse(body) as { status: { indicator: string, description: string } }
      return { status: status.indicator === 'none' ? 'operational' : 'degraded', summary: status.description }
    },
  },
]

function openEvents(events: string[]): StatusReading {
  if (events.length === 0)
    return { status: 'operational', summary: 'No open incidents' }
  const first = events[0]!.replace(/\s+/g, ' ').trim()
  return { status: 'degraded', summary: `${events.length} open: ${first.length > 140 ? `${first.slice(0, 139)}…` : first}` }
}

/** What each cloud's own status feed says, kept for five minutes. */
export async function fetchCloudProviderStatuses(fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>): Promise<UpstreamCloudStatus[]> {
  const readAll = () => Promise.all(PROVIDER_FEEDS.map(async ({ feed, read, ...provider }): Promise<UpstreamCloudStatus> => {
    const checkedAt = new Date().toISOString()
    if (!feed || !read)
      return { ...provider, status: 'unknown', summary: 'See the status page', checkedAt }
    try {
      const res = await (fetchImpl ?? fetch)(feed, { signal: AbortSignal.timeout(5000) })
      if (!res.ok)
        throw new Error(`HTTP ${res.status}`)
      const bytes = new Uint8Array(await res.arrayBuffer())
      // AWS answers in UTF-16, either way round.
      const encoding = bytes[0] === 0xFE && bytes[1] === 0xFF ? 'utf-16be' : bytes[0] === 0xFF && bytes[1] === 0xFE ? 'utf-16le' : 'utf-8'
      return { ...provider, ...read(new TextDecoder(encoding).decode(bytes)), checkedAt }
    }
    catch {
      return { ...provider, status: 'unknown', summary: 'The status feed did not answer', checkedAt }
    }
  }))
  if (fetchImpl)
    return readAll()
  const { cachedSwr } = await import('../Support/cache-swr')
  return (await cachedSwr('upstream:provider-statuses', readAll, { ttlMs: 300_000 })).value
}

export function getArm64SpotRecommendations(snap: FleetSnapshot): Array<{
  resourceId: string
  resourceName: string
  currentProvider: ProviderId
  currentTier: string
  recommendedTier: string
  strategy: string
  monthlySavingsCents: number
  compatibilityNote: string
}> {
  const res = analyzeArm64SpotSavings(snap)
  return res.recommendations
}

/** The score and findings, with the ones people marked fixed or muted left out of the count. */
export function computeAdjustedPosture(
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
