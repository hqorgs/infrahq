import { describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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
import { listEnvSecrets } from '../app/Support/state-store'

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
    expect(comms.mode).toBe('live-remote')
    expect(comms.dnsRecordsCreated.length).toBe(4)
    expect(comms.injectedEnvKeys).toContain('COMMSHQ_KEY')

    const secrets = listEnvSecrets('proj-infrahq-web', ownerCtx.teamId)
    expect(secrets.some(s => s.key === 'COMMSHQ_KEY' && s.scope === 'production')).toBe(true)

    const analytics = await provisionSingleHqService({
      service: 'analyticshq',
      projectSlug: 'infrahq-web',
      domain: 'infrahq.org',
    }, ownerCtx)
    expect(analytics.generatedConfigs['rpx-analytics-proxy.conf']).toContain('/_hq/a.js')

    const rotated = await rotateHqServiceKeys({ service: 'commshq', projectId: 'proj-infrahq-web', projectSlug: 'infrahq-web', domain: 'infrahq.org' }, ownerCtx)
    expect(rotated.ok).toBe(true)

    const verify = await verifyAllHqConnections(ownerCtx.teamId, async () => new Response('# HQ', { status: 200 }))
    expect(verify.checked).toBeGreaterThanOrEqual(2)
    expect(verify.healthy).toBe(verify.checked)

    const cleaned = teardownHqService({ service: 'commshq', projectId: 'proj-infrahq-web' }, ownerCtx)
    expect(cleaned.ok).toBe(true)
    expect(cleaned.removedEnvKeys).toContain('COMMSHQ_KEY')
  })

  it('provisions the complete 8-app HQ Stack in 1 click and verifies self-setup command (#527, #565)', async () => {
    const stack = await provisionFullHqStack({
      projectSlug: 'acme-saas',
      domain: 'acme.dev',
    }, ownerCtx)
    expect(stack.ok).toBe(true)
    expect(stack.summary.provisioned).toBe(8)
    expect(stack.summary.totalEnvKeys).toBeGreaterThanOrEqual(20)
    expect(stack.summary.totalDnsRecords).toBeGreaterThanOrEqual(5)

    const selfOut = await runHqSetupSelf()
    expect(selfOut.ok).toBe(true)
    expect(selfOut.matrix.configuredCount).toBe(8)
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

  it('verifies all 11 sibling HQ repos have 1-click hq-provision.ts and BugHQ Mobile has Rollback in InfraHQ (#567-#579)', () => {
    expect(existsSync(join(process.cwd(), 'routes/hq.ts'))).toBe(true)
    const siblingDirs = [
      '/Users/chris/Code/Apps/bughq',
      '/Users/chris/Code/Apps/loghq',
      '/Users/chris/Code/analyticshq',
      '/Users/chris/Code/Apps/statushq',
      '/Users/chris/Code/Apps/commshq',
      '/Users/chris/Code/Apps/searchhq',
      '/Users/chris/Code/Apps/storagehq',
      '/Users/chris/Code/Apps/hq.support',
      '/Users/chris/Code/Apps/projectshq',
      '/Users/chris/Code/Apps/mapshq',
      '/Users/chris/Code/Apps/hqorgs',
    ]
    for (const dir of siblingDirs) {
      if (existsSync(dir))
        expect(existsSync(join(dir, 'routes/hq-provision.ts'))).toBe(true)
    }

    const bugMobilePath = '/Users/chris/Code/Apps/bughq/resources/native/mobile/Issues.stx'
    if (existsSync(bugMobilePath)) {
      const bugMobile = readFileSync(bugMobilePath, 'utf8')
      expect(bugMobile).toContain('Rollback in InfraHQ')
      expect(bugMobile).toContain('infrahq://deploy/')
    }
  })
})
