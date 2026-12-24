import { describe, expect, it } from 'bun:test'
import { runHqSetupSelf } from '../app/Commands/HqSetupSelf'
import {
  provisionFullHqStack,
  provisionSingleHqService,
  rotateHqServiceKeys,
  teardownHqService,
  verifyAllHqConnections,
} from '../app/Services/HqProvisioningService'
import {
  captureOwnError,
  getSelfObservabilityMatrix,
  getSelfUsageSummary,
  redactSensitiveObject,
  resetSelfTelemetryState,
  sendOwnStatusHeartbeat,
  sendViaCommsHq,
  shipOwnStructuredLog,
  trackOwnUsageEvent,
} from '../app/Services/SelfTelemetryService'
import type { FetchLike } from '../app/Support/crypto'
import { decryptString } from '../app/Support/crypto'
import { listEnvSecrets, listHqConnections } from '../app/Support/state-store'

const ownerCtx = {
  authenticated: true,
  userId: 'user-owner',
  teamId: 'team-hq-test',
  actorEmail: 'owner@infrahq.org',
  role: 'owner' as const,
  scopes: ['*'],
  authMethod: 'local-dev' as const,
}

describe('Deep 1-Click HQ Provisioning, Full Self-Dogfooding & Sibling Source Upgrades (#526-#585)', () => {
  it('provisions individual HQ services with remote handshake, encrypted env injection, DNS records, proxies & rollback webhooks (#526-#545)', async () => {
    const mockFetch = async () => new Response(JSON.stringify({ ok: true, key: 'chq_live_remote_123', readKey: 'chq_read_remote_456' }), { status: 201 })

    const comms = await provisionSingleHqService({
      service: 'commshq',
      projectId: 'proj-infrahq-web',
      projectSlug: 'infrahq-web',
      domain: 'infrahq.org',
      orgToken: 'hqorg_token_123',
    }, ownerCtx, mockFetch)

    expect(comms.ok).toBe(true)
    // Without a Cloudflare zone the records are named, not claimed.
    expect(comms.dnsRecords.map(r => r.created)).toEqual([false, false, false, false])
    expect(comms.steps.find(s => s.step === 'dns')).toMatchObject({ status: 'warning' })
    expect(comms.injectedEnvKeys).toContain('COMMSHQ_KEY')

    const secrets = listEnvSecrets('proj-infrahq-web', ownerCtx.teamId)
    expect(secrets.some(s => s.key === 'COMMSHQ_KEY' && s.scope === 'production')).toBe(true)

    const analytics = await provisionSingleHqService({
      service: 'analyticshq',
      projectSlug: 'infrahq-web',
      domain: 'infrahq.org',
    }, ownerCtx)
    expect(analytics.generatedConfigs['rpx-analytics-proxy.conf']).toContain('/_hq/a.js')

    expect(analytics.ok).toBe(false)

    const keyOf = () => decryptString(listHqConnections(ownerCtx.teamId).find(c => c.service === 'commshq')!.keyEncrypted!)
    const rotate = (orgToken: string | undefined, fetchImpl?: () => Promise<Response>) => rotateHqServiceKeys({ service: 'commshq', projectId: 'proj-infrahq-web', projectSlug: 'infrahq-web', domain: 'infrahq.org', orgToken }, ownerCtx, fetchImpl)
    expect(keyOf()).toBe('chq_live_remote_123')
    // Keys that work are never replaced by ones nobody issued.
    expect((await rotate(undefined)).ok).toBe(false)
    expect((await rotate('t', async () => new Response('no', { status: 503 }))).error).toContain('HTTP 503')
    expect((await rotate('t', async () => Response.json({}))).ok).toBe(false)
    expect(keyOf()).toBe('chq_live_remote_123')
    expect((await rotate('t', async () => Response.json({ key: 'chq_new' }))).ok).toBe(true)
    expect(keyOf()).toBe('chq_new')

    const verify = await verifyAllHqConnections(ownerCtx.teamId, async () => new Response('# HQ', { status: 200 }))
    expect(verify.checked).toBe(1)
    expect(verify.healthy).toBe(verify.checked)

    const cleaned = teardownHqService({ service: 'commshq', projectId: 'proj-infrahq-web' }, ownerCtx)
    expect(cleaned.ok).toBe(true)
    expect(cleaned.removedEnvKeys).toContain('COMMSHQ_KEY')
  })

  it('provisions the complete 8-app HQ Stack in 1 click and verifies self-setup command (#527, #565)', async () => {
    const cloud: FetchLike = async (url, init) => {
      const { hostname, searchParams } = new URL(String(url))
      if (hostname !== 'api.cloudflare.com')
        return Response.json({ key: 'k_live', readKey: 'k_read' })
      if (init?.method === 'POST')
        return Response.json({ success: true, result: { id: 'rec1' } })
      return Response.json({ success: true, result: searchParams.get('name') === 'acme.dev' ? [{ id: 'old', content: '"v=spf1 include:_spf.google.com ~all"' }] : [] })
    }
    const stack = await provisionFullHqStack({
      projectSlug: 'acme-saas',
      domain: 'acme.dev',
      projectId: 'proj-infrahq-web',
      orgToken: 'hqorg_token_123',
      cloudflareZoneId: 'zone1',
      cloudflareToken: 'cf',
    }, ownerCtx, cloud)
    expect(stack.ok).toBe(true)
    expect(stack.summary.provisioned).toBe(8)
    expect(stack.summary.totalEnvKeys).toBeGreaterThanOrEqual(20)
    // The domain already has an SPF record of its own, which is left alone.
    expect(stack.summary.totalDnsRecords).toBe(4)
    expect(stack.results.find(r => r.service === 'commshq')!.dnsRecords.find(r => !r.created)).toMatchObject({ name: 'acme.dev', error: expect.stringContaining('already has another TXT') })

    // Nobody gave it a token, so it sets nothing up and says why.
    const selfOut = await runHqSetupSelf()
    expect(selfOut).toMatchObject({ ok: false, error: expect.stringContaining('organization token'), summary: { provisioned: 0 } })
  })

  it('redacts PII/secrets and tracks InfraHQ own errors, logs, usage events, heartbeats & CommsHQ mail (#546-#564)', async () => {
    resetSelfTelemetryState()
    const clean = redactSensitiveObject({
      email: 'ops@infrahq.org',
      authorization: 'Bearer secret123',
      apiKey: 'ihq_live_secret',
      nested: { password: 'pw', safe: 'ok' },
    })
    expect(clean.authorization).toBe('<redacted>')
    expect(clean.apiKey).toBe('<redacted>')
    expect((clean.nested as any).password).toBe('<redacted>')
    expect((clean.nested as any).safe).toBe('ok')

    const ev = await trackOwnUsageEvent('deploy.triggered', { branch: 'main', token: 'secret' }, { source: 'mobile' })
    expect(ev.ok).toBe(true)
    await captureOwnError(new Error('Test dogfood error'), { route: '/api/deployments', cookie: 'sess=abc' })
    await shipOwnStructuredLog('info', 'deploy.complete', { durationMs: 420 })
    const hb = await sendOwnStatusHeartbeat()
    expect(hb.ok).toBe(true)
    const mail = await sendViaCommsHq({ to: 'ops@infrahq.org', subject: 'Test', text: 'Hello' })
    expect(mail.ok).toBe(true)

    const summary = getSelfUsageSummary()
    expect(summary.totalTrackedEvents).toBe(1)
    expect(summary.recentErrorCount).toBe(1)
    expect(summary.recentLogCount).toBe(1)

    const matrix = getSelfObservabilityMatrix(ownerCtx.teamId)
    expect(matrix.totalCoreServices).toBe(8)
  })
})
