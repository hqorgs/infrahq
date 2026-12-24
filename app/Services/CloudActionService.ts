import * as tsCloud from '@stacksjs/ts-cloud'
import type { FleetResource, PostureItem } from './InfraInventoryService'
import { type AwsJob, type AwsJobResult, runAwsJob } from './AwsAccountRunner'
import type { CloudAccess } from './CloudAccountAccess'

export type MutatingAction = 'snapshot' | 'reboot' | 'poweroff' | 'poweron' | 'delete'

/** `gcloud-cli` access has been exchanged for a token by the time it gets here. */
export type ActionAccess = Exclude<CloudAccess, { kind: 'gcloud-cli' }> | { provider: 'gcp', kind: 'token', accessToken: string, projectId?: string }

export type CloudActionResult = { ok: true, detail: string } | { ok: false, status: number, error: string }

type ActionTarget = Pick<FleetResource, 'id' | 'externalId' | 'provider' | 'kind' | 'name' | 'region' | 'zone' | 'projectId'>

interface GcpRequester {
  requestJson: <T>(url: string, options?: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: unknown }) => Promise<T>
}

/** The outside world, in one place, so that tests can stand in for it. */
export const cloudTransport = {
  fetch: (url: string, init: RequestInit): Promise<Response> => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }),
  aws: (job: AwsJob): Promise<AwsJobResult> => runAwsJob(job),
  gcp: (access: Extract<ActionAccess, { provider: 'gcp' }>): GcpRequester => new tsCloud.GcpClient(
    access.kind === 'token'
      ? { accessToken: access.accessToken, projectId: access.projectId }
      : { credentials: access.credentials as any },
  ) as unknown as GcpRequester,
}

const HETZNER_API = 'https://api.hetzner.cloud/v1'
const GCP_COMPUTE_API = 'https://compute.googleapis.com/compute/v1'

function unsupported(node: ActionTarget, action: string): CloudActionResult {
  return { ok: false, status: 501, error: `InfraHQ cannot ${action} a ${node.provider.toUpperCase()} ${node.kind} yet. Nothing was changed. Use the provider's console for this one.` }
}

function snapshotName(node: ActionTarget): string {
  return `infrahq-${node.name.replace(/[^\w.-]+/g, '-').slice(0, 80)}-${new Date().toISOString().replace(/[:.]/g, '-')}`
}

async function hetznerRequest(token: string, method: string, path: string, body?: unknown): Promise<{ ok: true, json: any } | { ok: false, status: number, error: string }> {
  try {
    const res = await cloudTransport.fetch(`${HETZNER_API}${path}`, {
      method,
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    let json: any = null
    try {
      json = text ? JSON.parse(text) : null
    }
    catch {}
    if (!res.ok)
      return { ok: false, status: 502, error: `Hetzner refused the request (${res.status}): ${String(json?.error?.message || text).slice(0, 200)}` }
    return { ok: true, json }
  }
  catch {
    return { ok: false, status: 504, error: 'Hetzner did not answer in time. Check the resource before you try again.' }
  }
}

async function runHetznerAction(token: string, node: ActionTarget, action: MutatingAction): Promise<CloudActionResult> {
  const id = encodeURIComponent(node.externalId)
  const deletePaths: Partial<Record<FleetResource['kind'], string>> = { compute: 'servers', firewall: 'firewalls', volume: 'volumes' }
  let res: Awaited<ReturnType<typeof hetznerRequest>>
  if (action === 'delete') {
    const path = deletePaths[node.kind]
    if (!path)
      return unsupported(node, action)
    res = await hetznerRequest(token, 'DELETE', `/${path}/${id}`)
  }
  else if (node.kind !== 'compute') {
    return unsupported(node, action)
  }
  else if (action === 'snapshot') {
    res = await hetznerRequest(token, 'POST', `/servers/${id}/actions/create_image`, { type: 'snapshot', description: snapshotName(node) })
  }
  else {
    res = await hetznerRequest(token, 'POST', `/servers/${id}/actions/${action}`)
  }
  return res.ok ? { ok: true, detail: `Hetzner accepted "${action}" for ${node.name}.` } : res
}

async function runAwsAction(access: Extract<ActionAccess, { provider: 'aws' }>, node: ActionTarget, action: MutatingAction): Promise<CloudActionResult> {
  const base = { access, region: node.region, target: node.externalId }
  let job: AwsJob | null = null
  if (node.kind === 'compute') {
    job = action === 'snapshot'
      ? { ...base, type: 'snapshot', name: snapshotName(node) }
      : { ...base, type: action === 'delete' ? 'terminate' : action }
  }
  else if (node.kind === 'volume' && action === 'delete') {
    job = { ...base, type: 'delete-volume' }
  }
  if (!job)
    return unsupported(node, action)
  const res = await cloudTransport.aws(job)
  return res.ok
    ? { ok: true, detail: `AWS accepted "${action}" for ${node.name}.` }
    : { ok: false, status: 502, error: `AWS refused the request: ${res.error.slice(0, 300)}` }
}

async function runGcpAction(access: Extract<ActionAccess, { provider: 'gcp' }>, node: ActionTarget, action: MutatingAction): Promise<CloudActionResult> {
  const verbs: Partial<Record<MutatingAction, string>> = { reboot: 'reset', poweroff: 'stop', poweron: 'start' }
  const verb = verbs[action]
  if (node.kind !== 'compute' || !verb)
    return unsupported(node, action)
  if (!node.zone || !node.projectId)
    return { ok: false, status: 409, error: `The zone and project of ${node.name} are not known yet. Sync the account and try again.` }
  const url = `${GCP_COMPUTE_API}/projects/${encodeURIComponent(node.projectId)}/zones/${encodeURIComponent(node.zone)}/instances/${encodeURIComponent(node.name)}/${verb}`
  try {
    await cloudTransport.gcp(access).requestJson(url, { method: 'POST' })
    return { ok: true, detail: `Google Cloud accepted "${action}" for ${node.name}.` }
  }
  catch (error) {
    return { ok: false, status: 502, error: `Google Cloud refused the request: ${errorText(error)}` }
  }
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

/** Carries out an action at the provider. It succeeds only when the provider said yes. */
export async function runCloudAction(access: ActionAccess, node: ActionTarget, action: MutatingAction): Promise<CloudActionResult> {
  if (access.provider !== node.provider)
    return { ok: false, status: 409, error: `The account for ${node.name} belongs to another provider.` }
  if (access.provider === 'hetzner')
    return runHetznerAction(access.token, node, action)
  if (access.provider === 'aws')
    return runAwsAction(access, node, action)
  return runGcpAction(access, node, action)
}

export interface RemediationPlan {
  /** What is run, in the words of the provider's own CLI. */
  command: string
  run: (access: ActionAccess) => Promise<CloudActionResult>
}

type RemediableFinding = Pick<PostureItem, 'provider' | 'resourceId' | 'resourceName' | 'title'> & { region?: string, projectId?: string, externalId?: string }

/** Quotes a value for the shown command, which people paste into a shell. */
export function shellArg(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * The fix InfraHQ can make by itself for a finding, or null when there is
 * none. The command and what runs are built side by side, so that a person
 * approves exactly what happens.
 */
export function planRemediation(finding: RemediableFinding): RemediationPlan | null {
  const port = Number(finding.title.match(/port\s+(\d+)/i)?.[1])

  if (finding.provider === 'aws') {
    const group = finding.resourceId.match(/^aws:.+:sg:([a-z0-9-]+):(sg-[0-9a-f]+)$/)
    if (group && port && /security group/i.test(finding.title)) {
      const [, region, groupId] = group as unknown as [string, string, string]
      return {
        command: `aws ec2 revoke-security-group-ingress --group-id ${groupId} --protocol tcp --port ${port} --cidr 0.0.0.0/0 --region ${region}`,
        run: async (access) => {
          if (access.provider !== 'aws')
            return { ok: false, status: 409, error: 'This finding needs an AWS account.' }
          const res = await cloudTransport.aws({ access, type: 'close-port', region, target: groupId, port })
          return res.ok
            ? { ok: true, detail: `Port ${port} of ${finding.resourceName} is no longer open to the internet.` }
            : { ok: false, status: 502, error: `AWS refused the request: ${res.error.slice(0, 300)}` }
        },
      }
    }
    return null
  }

  if (finding.provider === 'gcp' && /firewall/i.test(finding.title) && finding.projectId) {
    const project = finding.projectId
    const sourceRanges = ['10.0.0.0/8']
    return {
      command: `gcloud compute firewall-rules update ${shellArg(finding.resourceName)} --source-ranges=${sourceRanges.join(',')} --project=${shellArg(project)}`,
      run: async (access) => {
        if (access.provider !== 'gcp')
          return { ok: false, status: 409, error: 'This finding needs a Google Cloud account.' }
        try {
          await cloudTransport.gcp(access).requestJson(`${GCP_COMPUTE_API}/projects/${encodeURIComponent(project)}/global/firewalls/${encodeURIComponent(finding.resourceName)}`, { method: 'PATCH', body: { sourceRanges } })
          return { ok: true, detail: `${finding.resourceName} now accepts traffic from ${sourceRanges.join(', ')} only.` }
        }
        catch (error) {
          return { ok: false, status: 502, error: `Google Cloud refused the request: ${errorText(error)}` }
        }
      },
    }
  }

  if (finding.provider === 'hetzner' && /firewall/i.test(finding.title) && port && finding.externalId) {
    const path = `/firewalls/${encodeURIComponent(finding.externalId)}`
    return {
      command: `hcloud firewall delete-rule ${shellArg(finding.resourceName)} --direction in --protocol tcp --port ${port} --source-ips 0.0.0.0/0 --source-ips ::/0`,
      run: async (access) => {
        if (access.provider !== 'hetzner')
          return { ok: false, status: 409, error: 'This finding needs a Hetzner account.' }
        const current = await hetznerRequest(access.token, 'GET', path)
        if (!current.ok)
          return current
        const rules = closePublicPort(current.json?.firewall?.rules ?? [], port)
        const saved = await hetznerRequest(access.token, 'POST', `${path}/actions/set_rules`, { rules })
        return saved.ok ? { ok: true, detail: `Port ${port} of ${finding.resourceName} is no longer open to the internet.` } : saved
      },
    }
  }

  return null
}

interface HetznerRule { direction: string, protocol?: string, port?: string | null, source_ips?: string[], [key: string]: unknown }

/** Takes the whole internet out of the rules for one TCP port and leaves every other source alone. */
export function closePublicPort(rules: HetznerRule[], port: number): HetznerRule[] {
  return rules.flatMap((rule) => {
    if (rule.direction !== 'in' || rule.protocol !== 'tcp' || String(rule.port ?? '') !== String(port))
      return [rule]
    const sources = (rule.source_ips ?? []).filter(ip => ip !== '0.0.0.0/0' && ip !== '::/0')
    return sources.length ? [{ ...rule, source_ips: sources }] : []
  })
}
