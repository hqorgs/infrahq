import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { AwsJob } from '../../app/Services/AwsAccountRunner'
import { parseAwsKeys } from '../../app/Services/CloudAccountAccess'
import { cloudTransport, closePublicPort } from '../../app/Services/CloudActionService'
import { clearLiveFleetCache, executeGatedPostureRemediation, executeGatedResourceAction, fleetCollectors, getFleetSnapshot, mayUseHostCredentials } from '../../app/Services/InfraInventoryService'
import { encryptSecretJson } from '../../app/Support/crypto'
import { listDailySpend, recordDailySpend } from '../../app/Support/spend-history'
import { insertStoredAccount, listAuditLogs, type StoredAccountRecord } from '../../app/Support/state-store'
import type { AuthContext } from '../../app/Support/team-permissions'

const KEY_ID = 'AKIAIOSFODNN7EXAMPLE'
const SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
const originals = { ...cloudTransport }
const originalCollectors = { ...fleetCollectors }
const empty = { resources: [], metrics: [], spend: [], findings: [], warnings: [] as string[] }
let sequence = 0

function team(): string {
  return `team-live-${++sequence}`
}

function ctxFor(teamId: string): AuthContext {
  return { authenticated: true, userId: 'u1', actorEmail: 'ops@example.test', teamId, role: 'operator', authMethod: 'session', scopes: ['*'] }
}

function connect(teamId: string, provider: StoredAccountRecord['provider'], credential: string, allowWriteActions = true, label = `${provider}-main`): void {
  insertStoredAccount({
    id: `acc-${teamId}-${label}`,
    teamId,
    provider,
    label,
    region: provider === 'aws' ? 'us-east-1' : 'fsn1',
    allowWriteActions,
    encryptedCreds: encryptSecretJson({ credential }),
    status: 'connected',
    createdAt: new Date().toISOString(),
  })
}

const awsServer = { id: 'aws:aws-main:ec2:us-east-1:i-1', externalId: 'i-1', provider: 'aws', accountLabel: 'aws-main', kind: 'compute', name: 'api', region: 'us-east-1', status: 'running', instanceType: 't3.micro', tags: {}, metadata: {} }
const hetznerServer = { id: 'hetzner:hetzner-main:server:7', externalId: '7', provider: 'hetzner', accountLabel: 'hetzner-main', kind: 'compute', name: 'web', region: 'fsn1', status: 'running', tags: {}, metadata: {} }
const hetznerFirewall = (id: string, name: string) => ({ ...hetznerServer, id: `hetzner:hetzner-main:firewall:${id}`, externalId: id, kind: 'firewall', name })

describe('live fleet', () => {
  beforeEach(() => {
    clearLiveFleetCache()
    fleetCollectors.aws = async () => ({ ...empty })
    fleetCollectors.others = async () => ({ ...empty })
    cloudTransport.fetch = async (url) => { throw new Error(`unexpected request to ${url}`) }
    cloudTransport.aws = async () => { throw new Error('unexpected AWS job') }
  })
  afterEach(() => {
    Object.assign(cloudTransport, originals)
    Object.assign(fleetCollectors, originalCollectors)
  })

  it('reads AWS with the keys the team stored', async () => {
    const teamId = team()
    connect(teamId, 'aws', `${KEY_ID}:${SECRET}`)
    const seen: unknown[] = []
    fleetCollectors.aws = async (source) => {
      seen.push(source.access)
      return { ...empty, resources: [awsServer] }
    }
    const snap = await getFleetSnapshot({ teamId })
    expect(snap.source).toBe('live')
    expect(snap.resources.map(r => r.name)).toEqual(['api'])
    expect(seen).toEqual([{ provider: 'aws', kind: 'keys', keys: { accessKeyId: KEY_ID, secretAccessKey: SECRET } }])
  })

  it('says why an account cannot be read instead of using another identity', async () => {
    const teamId = team()
    connect(teamId, 'aws', 'arn:aws:iam::123456789012:role/reader')
    const snap = await getFleetSnapshot({ teamId })
    expect(snap.source).toBe('unavailable')
    expect(snap.resources).toEqual([])
    expect(snap.warnings?.[0]).toContain('IAM role ARN')
  })

  it('does not lend the host credentials to other teams', async () => {
    const saved = process.env.HETZNER_API_TOKEN
    process.env.HETZNER_API_TOKEN = 'host-token-that-belongs-to-the-operator'
    let asked = 0
    fleetCollectors.others = async () => {
      asked++
      return { ...empty, resources: [hetznerServer] }
    }
    try {
      expect(mayUseHostCredentials('team-somebody-else')).toBe(false)
      const snap = await getFleetSnapshot({ teamId: team() })
      expect(snap.source).toBe('empty')
      expect(asked).toBe(0)
    }
    finally {
      if (saved === undefined)
        delete process.env.HETZNER_API_TOKEN
      else
        process.env.HETZNER_API_TOKEN = saved
    }
  })

  it('never shows the sample fleet to a team of its own', async () => {
    const snap = await getFleetSnapshot({ teamId: team() })
    expect(snap).toMatchObject({ source: 'empty', resources: [], alerts: [], spend: [], dailySpend: [], connectedProviders: [] })
    expect((await getFleetSnapshot({ sample: true })).source).toBe('baseline')
  })

  it('shows the last reading as stale when the provider stops answering', async () => {
    const teamId = team()
    connect(teamId, 'hetzner', 'hetzner-token-0123456789')
    const down = async () => ({ ...empty, warnings: ['Hetzner servers: 503'] })

    fleetCollectors.others = down
    const before = await getFleetSnapshot({ teamId })
    expect(before.source).toBe('unavailable')
    expect(before.resources).toEqual([])
    expect(before.warnings?.length).toBeGreaterThan(0)

    fleetCollectors.others = async () => ({ ...empty, resources: [hetznerServer] })
    expect((await getFleetSnapshot({ teamId, refresh: true })).source).toBe('live')

    fleetCollectors.others = down
    const after = await getFleetSnapshot({ teamId, refresh: true })
    expect(after.source).toBe('stale')
    expect(after.resources.map(r => r.name)).toEqual(['web'])
  })

  it('treats an account with nothing in it as live', async () => {
    const teamId = team()
    connect(teamId, 'hetzner', 'hetzner-token-0123456789')
    expect(await getFleetSnapshot({ teamId })).toMatchObject({ source: 'live', resources: [] })
  })

  it('collects once for requests that arrive together', async () => {
    const teamId = team()
    connect(teamId, 'hetzner', 'hetzner-token-0123456789')
    let asked = 0
    fleetCollectors.others = async () => {
      asked++
      await Bun.sleep(10)
      return { ...empty, resources: [hetznerServer] }
    }
    await Promise.all([1, 2, 3].map(() => getFleetSnapshot({ teamId })))
    expect(asked).toBe(1)
  })

  it('finds orphaned firewalls before a filter hides their hosts', async () => {
    const teamId = team()
    connect(teamId, 'hetzner', 'hetzner-token-0123456789')
    fleetCollectors.others = async () => ({ ...empty, resources: [hetznerServer, hetznerFirewall('1', 'web-fw'), hetznerFirewall('2', 'gone-fw')] })
    const names = async (kind?: string) => (await getFleetSnapshot({ teamId, kind })).orphanedResources?.map(o => o.name)
    expect(await names()).toEqual(['gone-fw'])
    expect(await names('firewall')).toEqual(['gone-fw'])
    expect(await names('compute')).toEqual([])
  })

  it('calls no firewall orphaned when the servers could not be listed', async () => {
    const teamId = team()
    connect(teamId, 'hetzner', 'hetzner-token-0123456789')
    fleetCollectors.others = async () => ({ ...empty, resources: [hetznerFirewall('1', 'web-fw')], warnings: ['Hetzner servers: rate limited'] })
    expect((await getFleetSnapshot({ teamId })).orphanedResources).toEqual([])
  })

  it('runs an action with the token of the team and reports what the provider said', async () => {
    const teamId = team()
    connect(teamId, 'hetzner', 'hetzner-token-0123456789')
    fleetCollectors.others = async () => ({ ...empty, resources: [hetznerServer] })
    const calls: Array<{ url: string, method?: string, auth: string }> = []
    cloudTransport.fetch = async (url, init) => {
      calls.push({ url, method: init.method, auth: (init.headers as Record<string, string>).Authorization! })
      return Response.json({ action: { id: 1 } })
    }
    const ok = await executeGatedResourceAction(hetznerServer.id, 'reboot', ctxFor(teamId))
    expect(ok).toMatchObject({ ok: true, receipt: { status: 'accepted', liveExecuted: true } })
    expect(calls).toEqual([{ url: 'https://api.hetzner.cloud/v1/servers/7/actions/reboot', method: 'POST', auth: 'Bearer hetzner-token-0123456789' }])

    cloudTransport.fetch = async () => Response.json({ error: { message: 'server is locked' } }, { status: 423 })
    const refused = await executeGatedResourceAction(hetznerServer.id, 'reboot', ctxFor(teamId))
    expect(refused).toMatchObject({ ok: false, status: 502 })
    expect(refused.ok ? '' : refused.error).toContain('server is locked')
    expect(listAuditLogs(teamId, 20).map(l => l.action)).toContain('resource.reboot.failed')
  })

  it('sends AWS actions as jobs and passes a refusal on', async () => {
    const teamId = team()
    connect(teamId, 'aws', JSON.stringify({ accessKeyId: KEY_ID, secretAccessKey: SECRET }))
    fleetCollectors.aws = async () => ({ ...empty, resources: [awsServer] })
    const jobs: AwsJob[] = []
    cloudTransport.aws = async (job) => {
      jobs.push(job)
      return { ok: true, data: null }
    }
    expect((await executeGatedResourceAction(awsServer.id, 'reboot', ctxFor(teamId))).ok).toBe(true)
    expect(jobs[0]).toMatchObject({ type: 'reboot', region: 'us-east-1', target: 'i-1' })

    cloudTransport.aws = async () => ({ ok: false, error: 'UnauthorizedOperation' })
    expect(await executeGatedResourceAction(awsServer.id, 'poweroff', ctxFor(teamId))).toMatchObject({ ok: false, status: 502 })
  })

  it('refuses what it cannot do instead of queueing it', async () => {
    const teamId = team()
    connect(teamId, 'aws', `${KEY_ID}:${SECRET}`)
    const database = { ...awsServer, id: 'aws:aws-main:rds:us-east-1:db', externalId: 'db', kind: 'database', name: 'db' }
    fleetCollectors.aws = async () => ({ ...empty, resources: [database] })
    expect(await executeGatedResourceAction(database.id, 'delete', ctxFor(teamId), { confirmName: 'db' })).toMatchObject({ ok: false, status: 501 })
    // The sample fleet belongs to nobody.
    expect(await executeGatedResourceAction('hetzner:stacks-eu:hcloud:fsn1:none', 'reboot', ctxFor('team-default'))).toMatchObject({ ok: false, status: 404 })
  })

  it('leaves a read-only account alone', async () => {
    const teamId = team()
    connect(teamId, 'hetzner', 'hetzner-token-0123456789', false)
    fleetCollectors.others = async () => ({ ...empty, resources: [hetznerServer] })
    expect(await executeGatedResourceAction(hetznerServer.id, 'reboot', ctxFor(teamId))).toMatchObject({ ok: false, status: 403 })
  })

  describe('posture fixes', () => {
    const finding = { id: 'f1', provider: 'aws', accountLabel: 'aws-main', resourceId: 'aws:aws-main:sg:us-east-1:sg-0abc', resourceName: 'web', severity: 'high', category: 'network', title: 'Security group exposes port 22 to 0.0.0.0/0', description: 'web in us-east-1 allows it', remediation: 'Restrict it' }

    it('runs exactly the command it showed', async () => {
      const teamId = team()
      connect(teamId, 'aws', `${KEY_ID}:${SECRET}`)
      fleetCollectors.aws = async () => ({ ...empty, resources: [awsServer], findings: [finding] })
      const preview = await executeGatedPostureRemediation('f1', ctxFor(teamId))
      expect(preview).toMatchObject({ ok: true, dryRun: true, executable: true, command: 'aws ec2 revoke-security-group-ingress --group-id sg-0abc --protocol tcp --port 22 --cidr 0.0.0.0/0 --region us-east-1' })

      const jobs: AwsJob[] = []
      cloudTransport.aws = async (job) => {
        jobs.push(job)
        return { ok: true, data: null }
      }
      expect(await executeGatedPostureRemediation('f1', ctxFor(teamId), { execute: true, expectedCommand: 'something else' })).toMatchObject({ ok: false, status: 409 })
      expect(jobs).toEqual([])
      const done = await executeGatedPostureRemediation('f1', ctxFor(teamId), { execute: true, expectedCommand: preview.ok ? preview.command : '' })
      expect(done).toMatchObject({ ok: true, dryRun: false })
      expect(jobs[0]).toMatchObject({ type: 'close-port', target: 'sg-0abc', port: 22 })
    })

    it('fixes nothing it has no fix for', async () => {
      const teamId = team()
      connect(teamId, 'aws', `${KEY_ID}:${SECRET}`)
      fleetCollectors.aws = async () => ({ ...empty, resources: [awsServer], findings: [{ ...finding, title: 'Unencrypted EBS volume' }] })
      expect(await executeGatedPostureRemediation('f1', ctxFor(teamId))).toMatchObject({ ok: true, executable: false })
      expect(await executeGatedPostureRemediation('f1', ctxFor(teamId), { execute: true })).toMatchObject({ ok: false, status: 501 })
    })

    it('closes one public port and keeps the other sources', () => {
      const rules = [
        { direction: 'in', protocol: 'tcp', port: '5432', source_ips: ['0.0.0.0/0', '::/0', '10.0.0.0/8'] },
        { direction: 'in', protocol: 'tcp', port: '443', source_ips: ['0.0.0.0/0'] },
        { direction: 'in', protocol: 'udp', port: '5432', source_ips: ['0.0.0.0/0'] },
      ]
      expect(closePublicPort(rules, 5432)).toEqual([{ ...rules[0]!, source_ips: ['10.0.0.0/8'] }, rules[1]!, rules[2]!])
    })
  })

  it('accepts the AWS key formats the form documents', () => {
    expect(parseAwsKeys(`${KEY_ID}:${SECRET}`)).toEqual({ accessKeyId: KEY_ID, secretAccessKey: SECRET })
    expect(parseAwsKeys(JSON.stringify({ accessKeyId: 'ASIA', secretAccessKey: 's', sessionToken: 't' }))).toEqual({ accessKeyId: 'ASIA', secretAccessKey: 's', sessionToken: 't' })
    expect(parseAwsKeys(KEY_ID)).toBeNull()
  })

  it('derives daily spend from readings and leaves gaps empty', () => {
    const teamId = team()
    const day = (d: string) => Date.parse(`${d}T12:00:00Z`)
    recordDailySpend(teamId, { aws: 1000, gcp: 0, hetzner: 100 }, day('2026-12-20'))
    recordDailySpend(teamId, { aws: 1600, gcp: 50, hetzner: 200 }, day('2026-12-21'))
    recordDailySpend(teamId, { aws: 9000, gcp: 50, hetzner: 400 }, day('2026-12-23'))
    expect(listDailySpend(teamId, 10, day('2026-12-23'))).toEqual([{ label: 'Dec 21', aws: 6, gcp: 0.5, hetzner: 1 }])
  })
})
