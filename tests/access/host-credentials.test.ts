import { describe, expect, test } from 'bun:test'
import { teamCloudAccess } from '../../app/Services/CloudAccountAccess'
import { buildAwsS3PresignedUrl, listS3Objects } from '../../app/Services/CloudRuntimeEngineService'
import { auditDomainCertificatesExpiry, probeTlsCertificateExpiry } from '../../app/Services/DnsProviderService'
import { validateCloudAccountCredentials } from '../../app/Services/ForgeServerService'
import { publicStatusPage, renderStatusPage, setPublicStatusPage } from '../../app/Services/PublicStatusService'
import { createProject } from '../../app/Services/DeploymentEngineService'
import { encryptSecretJson } from '../../app/Support/crypto'
import { insertStoredAccount, listEnvironments, upsertEnvironment } from '../../app/Support/state-store'
import { signUp, useProductionInstall } from './harness'

useProductionInstall()

const SECRET = 'x'.repeat(40)
const KEYS = `AKIAIOSFODNN7EXAMPLE:${SECRET}`

function connect(teamId: string, provider: 'aws' | 'hetzner', credential: string, id: string): void {
  insertStoredAccount({ id, teamId, provider, label: id, region: 'eu-central-1', allowWriteActions: false, encryptedCreds: encryptSecretJson({ credential }), status: 'connected', createdAt: new Date().toISOString() } as any)
}

describe('cloud credentials', () => {
  test('come from the team\'s own accounts and never from the host', () => {
    process.env.HETZNER_API_TOKEN = 'host-token'
    process.env.AWS_ACCESS_KEY_ID = 'AKIAHOSTHOSTHOSTHOST'
    process.env.AWS_SECRET_ACCESS_KEY = SECRET
    try {
      const alice = signUp('alice@example.com')
      const bob = signUp('bob@example.com')
      connect(alice.ctx.teamId, 'hetzner', 'alice-hetzner-token', 'h1')
      connect(alice.ctx.teamId, 'aws', KEYS, 'a1')
      expect(teamCloudAccess(alice.ctx.teamId, 'hetzner')).toMatchObject({ ok: true, access: { token: 'alice-hetzner-token' } })
      for (const provider of ['hetzner', 'aws'] as const) {
        expect(teamCloudAccess(bob.ctx.teamId, provider)).toMatchObject({ ok: false })
        expect(teamCloudAccess(bob.ctx.teamId, provider, provider === 'aws' ? 'a1' : 'h1')).toEqual({ ok: false, error: 'Account not found.' })
      }
      connect(alice.ctx.teamId, 'aws', KEYS, 'a2')
      expect(teamCloudAccess(alice.ctx.teamId, 'aws')).toMatchObject({ ok: false, error: expect.stringContaining('accountId') })
      expect(teamCloudAccess(alice.ctx.teamId, 'aws', 'a2')).toMatchObject({ ok: true, access: { kind: 'keys' } })
    }
    finally {
      for (const name of ['HETZNER_API_TOKEN', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'])
        delete process.env[name]
    }
  })

  test('are refused when they could never work', () => {
    expect(validateCloudAccountCredentials('aws', KEYS)).toMatchObject({ ok: true })
    expect(validateCloudAccountCredentials('aws', 'AKIAIOSFODNN7EXAMPLE')).toMatchObject({ ok: false })
    expect(validateCloudAccountCredentials('aws', '{"accessKeyId":"x"}')).toMatchObject({ ok: false })
    expect(validateCloudAccountCredentials('aws', 'arn:aws:iam::123456789012:role/Read')).toMatchObject({ ok: false, error: expect.stringContaining('role') })
  })

  test('sign an address for the method and session they belong to', () => {
    const base = { bucket: 'assets', key: 'a b/c.zip', region: 'eu-central-1', keys: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: SECRET } }
    const get = new URL(buildAwsS3PresignedUrl({ ...base, method: 'GET' }).url)
    const put = new URL(buildAwsS3PresignedUrl({ ...base, method: 'PUT' }).url)
    expect(get.host).toBe('assets.s3.eu-central-1.amazonaws.com')
    expect(get.pathname).toBe('/a%20b/c.zip')
    expect(get.searchParams.get('X-Amz-Signature')).not.toBe(put.searchParams.get('X-Amz-Signature'))
    const session = new URL(buildAwsS3PresignedUrl({ ...base, keys: { ...base.keys, sessionToken: 'tok' } }).url)
    expect(session.searchParams.get('X-Amz-Security-Token')).toBe('tok')
  })
})

describe('the certificate audit', () => {
  test('never connects to a private address', async () => {
    const privately = async () => [{ address: '10.0.0.5', family: 4 }] as any
    for (const domain of ['127.0.0.1', '169.254.169.254', 'localhost', '10.0.0.1:22'])
      expect((await probeTlsCertificateExpiry(domain, 443, 200)).ok).toBe(false)
    expect((await probeTlsCertificateExpiry('inside.example.com', 443, 200, privately)).error).toContain('private')
  })

  test('looks at each domain once, and at no more than fifty', async () => {
    const asked: string[] = []
    const probe = async (domain: string) => {
      asked.push(domain)
      return { ok: true, domain, expiringSoon: false }
    }
    await auditDomainCertificatesExpiry(['a.com', 'a.com', ' ', ...Array.from({ length: 80 }, (_, i) => `d${i}.com`)], probe)
    expect(asked).toHaveLength(50)
    expect(asked.filter(d => d === 'a.com')).toHaveLength(1)
  })
})

describe('a public status page', () => {
  test('exists only for a project whose team turned it on', () => {
    const alice = signUp('alice@example.com')
    const bob = signUp('bob@example.com')
    const { project } = createProject({ name: 'Shop', repoUrl: '', framework: 'stacks', provider: 'hetzner' }, alice.ctx)
    const theirs = createProject({ name: 'Shop', repoUrl: '', framework: 'stacks', provider: 'hetzner' }, bob.ctx).project
    expect(publicStatusPage(project.slug)).toBeNull()
    expect(setPublicStatusPage(project.id, true, bob.ctx)).toMatchObject({ ok: false, status: 404 })
    expect(setPublicStatusPage(project.id, true, alice.ctx)).toEqual({ ok: true, path: `/status/${project.slug}` })
    expect(publicStatusPage('unknown')).toBeNull()
    if (theirs.slug === project.slug)
      expect(setPublicStatusPage(theirs.id, true, bob.ctx)).toMatchObject({ ok: false, status: 409 })
    setPublicStatusPage(project.id, false, alice.ctx)
    expect(publicStatusPage(project.slug)).toBeNull()
  })

  test('leaves out previews and escapes every name', () => {
    const alice = signUp('alice@example.com')
    const { project } = createProject({ name: '<img src=x onerror=alert(1)>', slug: 'shop', repoUrl: '', framework: 'stacks', provider: 'hetzner' }, alice.ctx)
    const [production] = listEnvironments(alice.ctx.teamId, project.id)
    upsertEnvironment({ ...production!, id: 'env-secret', name: 'secret-feature', kind: 'preview' })
    setPublicStatusPage(project.id, true, alice.ctx)
    const page = publicStatusPage('shop')!
    expect(page.components.map(c => c.name)).not.toContain('secret-feature')
    expect(page).not.toHaveProperty('uptime90dPct')
    const html = renderStatusPage(page)
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
  })
})

test('lists what is really in a bucket', async () => {
  const [accessKeyId, secretAccessKey] = KEYS.split(':') as [string, string]
  let asked = ''
  const listing = await listS3Objects({ bucket: 'my-bucket', region: 'eu-central-1', prefix: 'a b/*', keys: { accessKeyId, secretAccessKey } }, async (url) => {
    asked = String(url)
    return new Response('<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>a+b/%2Ax.txt</Key><LastModified>2026-01-02T03:04:05.000Z</LastModified><Size>12</Size></Contents></ListBucketResult>')
  })
  expect(listing).toEqual({ ok: true, truncated: false, objects: [{ key: 'a b/*x.txt', sizeBytes: 12, updatedAt: '2026-01-02T03:04:05.000Z' }] })
  expect(asked).toContain('https://my-bucket.s3.eu-central-1.amazonaws.com/?')
  expect(asked).toContain('prefix=a%20b%2F%2A')
  expect(asked).not.toContain(secretAccessKey)
  expect(await listS3Objects({ bucket: 'my-bucket', region: 'eu-central-1', keys: { accessKeyId, secretAccessKey } }, async () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })))
    .toEqual({ ok: false, error: 'S3 refused to list my-bucket: AccessDenied' })
})
