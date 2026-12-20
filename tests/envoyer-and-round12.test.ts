import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addEnvoyerDeploymentHook,
  addEnvoyerLinkedFolder,
  addEnvoyerServer,
  buildEnvoyerReleasePlanScript,
  createEnvoyerHeartbeat,
  createEnvoyerProject,
  evaluateEnvoyerHeartbeats,
  getEnvoyerProject,
  interpolateEnvoyerVariables,
  listEnvoyerDeployments,
  listEnvoyerProjects,
  pingEnvoyerHeartbeat,
  readEnvoyerDecryptedEnv,
  rollbackEnvoyerToRelease,
  runEnvoyerMultiRegionHealthCheck,
  triggerEnvoyerDeployByWebhookToken,
  triggerEnvoyerZeroDowntimeDeploy,
  updateEnvoyerEncryptedEnv,
} from '../app/Services/EnvoyerDeploymentService'

const TEST_DB = join(tmpdir(), `infrahq-envoyer-r12-${Date.now()}.sqlite`)
let prevStateDb: string | undefined

const CTX_A = {
  authenticated: true,
  userId: 'usr-env-a',
  actorEmail: 'ops@team-a.io',
  teamId: 'team-env-a',
  role: 'owner' as const,
  authMethod: 'session' as const,
  scopes: ['*'],
}
const CTX_B = {
  authenticated: true,
  userId: 'usr-env-b',
  actorEmail: 'ops@team-b.io',
  teamId: 'team-env-b',
  role: 'owner' as const,
  authMethod: 'session' as const,
  scopes: ['*'],
}

beforeAll(() => {
  prevStateDb = process.env.INFRAHQ_STATE_DB
  process.env.INFRAHQ_STATE_DB = TEST_DB
  process.env.APP_ENV = 'test'
})

afterAll(() => {
  if (prevStateDb === undefined)
    delete process.env.INFRAHQ_STATE_DB
  else
    process.env.INFRAHQ_STATE_DB = prevStateDb
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(`${TEST_DB}${suffix}`))
      rmSync(`${TEST_DB}${suffix}`, { force: true })
  }
})

describe('Laravel Envoyer Zero-Downtime Atomic Deployment Engine', () => {
  it('interpolates Envoyer hook variables accurately ({{ release }}, {{ project }}, {{ branch }}, {{ sha }}, {{ time }})', () => {
    const out = interpolateEnvoyerVariables(
      'cd {{ release }} && echo "{{ project }} {{ branch }}@{{ sha }} {{ time }}"',
      { release: '/srv/app/releases/20261219180000', project: '/srv/app', branch: 'main', sha: 'a1b2c3d', time: '20261219180000' },
    )
    expect(out).toBe('cd /srv/app/releases/20261219180000 && echo "/srv/app main@a1b2c3d 20261219180000"')
  })

  it('runs 4-stage multi-server atomic deploys with primary-only migration hooks, linked folders, health-check auto-rollback, and <1s symlink rollback', async () => {
    const proj = createEnvoyerProject({
      name: 'Acme Storefront',
      repository: 'acme/storefront',
      branch: 'main',
      framework: 'laravel',
      healthCheckUrl: 'https://acme.test/up',
      retainReleases: 5,
    }, CTX_A)

    const web1 = addEnvoyerServer(proj.id, { name: 'web-eu-1', host: '178.105.1.10', provider: 'hetzner', region: 'fsn1', receivesCodeDeployments: true }, CTX_A)!
    const web2 = addEnvoyerServer(proj.id, { name: 'web-us-1', host: '184.197.1.20', provider: 'aws', region: 'us-east-1', receivesCodeDeployments: true }, CTX_A)!
    addEnvoyerServer(proj.id, { name: 'db-only-1', host: '10.99.0.5', provider: 'hetzner', region: 'fsn1', receivesCodeDeployments: false }, CTX_A)

    addEnvoyerLinkedFolder(proj.id, { from: 'public/media', to: 'media', kind: 'folder' }, CTX_A.teamId)

    // Primary-only database migration before activate + all-server horizon reload after activate
    addEnvoyerDeploymentHook(proj.id, {
      name: 'Migrate DB (Primary Only)',
      stage: 'activate',
      timing: 'before',
      script: 'cd {{ release }} && php artisan migrate --force',
      serverIds: [web1.id],
    }, CTX_A)
    addEnvoyerDeploymentHook(proj.id, {
      name: 'Terminate Horizon (All Webs)',
      stage: 'activate',
      timing: 'after',
      script: 'cd {{ release }} && php artisan horizon:terminate',
      serverIds: [],
    }, CTX_A)

    // Cross-tenant isolation check
    expect(getEnvoyerProject(proj.id, CTX_B.teamId)).toBeNull()

    // Execute release #1
    const dep1 = await triggerEnvoyerZeroDowntimeDeploy(proj.id, { commitSha: '111aaaa', commitMessage: 'Release 1' }, CTX_A)
    expect(dep1.ok).toBe(true)
    if (!dep1.ok)
      return
    expect(dep1.deployment.status).toBe('finished')
    // Primary-only migration ran on web1 ONLY (1 step), while Horizon ran on web1 + web2 (2 steps), db-only-1 skipped!
    const migrateSteps = dep1.deployment.steps.filter(s => s.name.includes('Migrate DB'))
    const horizonSteps = dep1.deployment.steps.filter(s => s.name.includes('Terminate Horizon'))
    expect(migrateSteps.length).toBe(1)
    expect(migrateSteps[0]!.serverId).toBe(web1.id)
    expect(horizonSteps.length).toBe(2)
    expect(dep1.deployment.steps.some(s => s.serverName === 'db-only-1')).toBe(false)

    // Execute release #2 with simulated 3-region health check failure -> automatic rollback
    const failedDep = await triggerEnvoyerZeroDowntimeDeploy(proj.id, { commitSha: '222bbbb', simulateHealthFailure: true }, CTX_A)
    expect(failedDep.ok).toBe(true)
    if (failedDep.ok) {
      expect(failedDep.deployment.status).toBe('rolled_back')
      expect(failedDep.deployment.healthCheckPassed).toBe(false)
      expect(getEnvoyerProject(proj.id, CTX_A.teamId)?.currentReleaseId).toBe(dep1.deployment.releaseId)
    }

    // Execute release #3 cleanly then trigger instant <1s symlink rollback back to release #1
    const dep3 = await triggerEnvoyerZeroDowntimeDeploy(proj.id, { commitSha: '333cccc', commitMessage: 'Release 3' }, CTX_A)
    expect(dep3.ok).toBe(true)
    const rlb = await rollbackEnvoyerToRelease(proj.id, dep1.deployment.id, CTX_A)
    expect(rlb.ok).toBe(true)
    if (rlb.ok) {
      expect(rlb.deployment.kind).toBe('rollback')
      expect(rlb.deployment.releaseId).toBe(dep1.deployment.releaseId)
      expect(rlb.deployment.activeSymlinkPath).toContain(dep1.deployment.releaseId)
    }

    const updatedProj = getEnvoyerProject(proj.id, CTX_A.teamId)!
    const script = buildEnvoyerReleasePlanScript(updatedProj, web2, '20261219183000', '333cccc')
    expect(script).toContain('ln -sfn')
    expect(script).toContain('public/media')
    expect(script).toContain('pantry restart php-fpm')
    expect(listEnvoyerDeployments(proj.id, CTX_A.teamId).length).toBeGreaterThanOrEqual(4)
  })

  it('supports cron heartbeat dead-man switch, 3-region health checks, encrypted .env sync, and push-to-deploy webhook', async () => {
    const proj = listEnvoyerProjects(CTX_A.teamId)[0]!

    // Cron heartbeat ping & overdue check
    const hb = createEnvoyerHeartbeat(proj.id, { name: 'Queue Prune', intervalMinutes: 10, graceMinutes: 5 }, CTX_A)!
    expect(hb.status).toBe('never-checked-in')
    const ping = pingEnvoyerHeartbeat(hb.token)
    expect(ping.ok).toBe(true)
    if (ping.ok)
      expect(ping.heartbeat.status).toBe('healthy')
    // Simulate 30 minutes later -> overdue -> status flips to 'missing'
    const evaluated = evaluateEnvoyerHeartbeats(proj.id, CTX_A.teamId, Date.now() + 30 * 60_000)
    expect(evaluated.find(h => h.id === hb.id)?.status).toBe('missing')

    // Encrypted .env multi-server sync
    const syncRes = updateEnvoyerEncryptedEnv(proj.id, 'APP_ENV=production\nAPP_KEY=base64:secret123\n', [], CTX_A)
    expect(syncRes.ok).toBe(true)
    expect(readEnvoyerDecryptedEnv(proj.id, CTX_A.teamId)).toContain('APP_KEY=base64:secret123')

    // 3-region health check
    const hc = await runEnvoyerMultiRegionHealthCheck(proj.id, CTX_A.teamId)
    expect(hc.regions.length).toBe(3)
    expect(hc.status).toBe('healthy')

    // Push-to-deploy secret webhook trigger
    const hookDep = await triggerEnvoyerDeployByWebhookToken(proj.deployToken, { branch: 'main', commitMessage: 'Git push webhook' })
    expect(hookDep.ok).toBe(true)
  })
})

describe('Round 12: Clean Progressive-Disclosure UI & Unified Compat Contracts (#1033-#1089)', () => {
  it('enforces clean ARIA tablist progressive disclosure across all 6 heavy dashboard views (#1035-#1040, #1086, #1089)', () => {
    for (const file of [
      'resources/views/dashboard/deployments.stx',
      'resources/views/dashboard/servers.stx',
      'resources/views/dashboard/spend.stx',
      'resources/views/dashboard/settings.stx',
      'resources/views/dashboard/governance.stx',
      'resources/views/dashboard/ops.stx',
    ]) {
      const src = readFileSync(join(process.cwd(), file), 'utf8')
      expect(src).toContain('role="tablist"')
      expect(src).toContain('role="tab"')
      expect(src).toContain('activeTab()')
    }
  })

  it('ships reusable clean UI primitives and unified Forge/Vapor/Cloud/Envoyer OpenAPI endpoints', () => {
    expect(existsSync(join(process.cwd(), 'resources/components/InfraPageTabs.stx'))).toBe(true)
    expect(existsSync(join(process.cwd(), 'resources/components/InfraSlideOver.stx'))).toBe(true)
    expect(existsSync(join(process.cwd(), 'resources/components/InfraEmptyState.stx'))).toBe(true)
    expect(readFileSync(join(process.cwd(), 'routes/forge.ts'), 'utf8')).toContain('/openapi.json')
    expect(readFileSync(join(process.cwd(), 'routes/vapor.ts'), 'utf8')).toContain('/openapi.json')
    expect(readFileSync(join(process.cwd(), 'routes/cloud.ts'), 'utf8')).toContain('/deployments/{deployment}/logs/stream')
    expect(readFileSync(join(process.cwd(), 'routes/envoyer.ts'), 'utf8')).toContain('/heartbeats/{token}')
    expect(readFileSync(join(process.cwd(), 'resources/views/docs/api.stx'), 'utf8')).toContain('Laravel Envoyer')
    expect(readFileSync(join(process.cwd(), 'resources/views/tools/config-converter.stx'), 'utf8')).toContain('value="kamal"')
  })
})
