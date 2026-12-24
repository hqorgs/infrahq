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
  pingEnvoyerHeartbeat,
  readEnvoyerDecryptedEnv,
  rollbackEnvoyerToRelease,
  runEnvoyerHealthCheck,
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

  const project = (name: string) => {
    const proj = createEnvoyerProject({ name, repository: 'acme/storefront', branch: 'main', framework: 'laravel', healthCheckUrl: 'https://acme.test/up' }, CTX_A)
    const web1 = addEnvoyerServer(proj.id, { name: 'web-eu-1', host: '203.0.113.10', provider: 'hetzner', region: 'fsn1' }, CTX_A)!
    const web2 = addEnvoyerServer(proj.id, { name: 'web-us-1', host: '203.0.113.20', provider: 'aws', region: 'us-east-1' }, CTX_A)!
    addEnvoyerServer(proj.id, { name: 'db-only-1', host: '10.99.0.5', receivesCodeDeployments: false }, CTX_A)
    return { id: proj.id, deployToken: proj.deployToken, web1, web2 }
  }
  const release = async (id: string, input: { commitSha?: string } = {}) => {
    const res = await triggerEnvoyerZeroDowntimeDeploy(id, input, CTX_A)
    if (!res.ok)
      throw new Error(res.error)
    return res.deployment
  }

  it('writes down every step on the right servers, and says none of them ran', async () => {
    const { id, web1 } = project('Plan')
    addEnvoyerDeploymentHook(id, { name: 'Migrate DB', stage: 'activate', timing: 'before', script: 'cd {{ release }} && php artisan migrate --force', serverIds: [web1.id] }, CTX_A)
    addEnvoyerDeploymentHook(id, { name: 'Terminate Horizon', stage: 'activate', timing: 'after', script: 'cd {{ release }} && php artisan horizon:terminate' }, CTX_A)
    const dep = await release(id, { commitSha: '111aaaa' })

    expect(dep).toMatchObject({ simulated: true, healthCheckPassed: null, durationMs: 0 })
    expect(new Set(dep.steps.map(s => s.status))).toEqual(new Set(['skipped']))
    expect(dep.steps.every(s => s.output.includes('Would run: '))).toBe(true)
    expect(dep.steps.filter(s => s.name.includes('Migrate DB')).map(s => s.serverId)).toEqual([web1.id])
    expect(dep.steps.filter(s => s.name.includes('Terminate Horizon'))).toHaveLength(2)
    expect(dep.steps.some(s => s.serverName === 'db-only-1')).toBe(false)
    expect(dep.steps.find(s => s.name.includes('Migrate DB'))!.command).toBe(`cd /srv/plan/releases/${dep.releaseId} && php artisan migrate --force`)
  })

  it('refuses to deploy with no server, or for another team', async () => {
    const proj = createEnvoyerProject({ name: 'Empty', repository: 'acme/empty' }, CTX_A)
    expect(await triggerEnvoyerZeroDowntimeDeploy(proj.id, {}, CTX_A)).toMatchObject({ ok: false, status: 422 })
    expect(getEnvoyerProject(proj.id, CTX_B.teamId)).toBeNull()
    expect(await triggerEnvoyerZeroDowntimeDeploy(proj.id, {}, CTX_B)).toMatchObject({ ok: false, status: 404 })
  })

  it('rolls back only to a release of the same project', async () => {
    const mine = project('Mine')
    const other = project('Other')
    const first = await release(mine.id)
    const second = await release(mine.id)
    const foreign = await release(other.id)
    expect(second.releaseId).not.toBe(first.releaseId)

    expect(await rollbackEnvoyerToRelease(mine.id, foreign.id, CTX_A)).toMatchObject({ ok: false, status: 404 })
    expect(await rollbackEnvoyerToRelease(mine.id, 'nonsense', CTX_A)).toMatchObject({ ok: false, status: 404 })
    expect(await rollbackEnvoyerToRelease(mine.id, second.id, CTX_A)).toMatchObject({ ok: false, status: 409 })
    expect(await rollbackEnvoyerToRelease(mine.id, first.id, CTX_B)).toMatchObject({ ok: false, status: 404 })
    expect(await rollbackEnvoyerToRelease(mine.id, first.id, CTX_A)).toMatchObject({ ok: true, deployment: { kind: 'rollback', releaseId: first.releaseId, rollbackFromReleaseId: second.releaseId, simulated: true } })
    expect(getEnvoyerProject(mine.id, CTX_A.teamId)?.currentReleaseId).toBe(first.releaseId)
    expect(listEnvoyerDeployments(mine.id, CTX_A.teamId)).toHaveLength(3)
  })

  it('quotes names in the release script, so a branch cannot run a command', () => {
    const { id, web2 } = project('Script')
    addEnvoyerLinkedFolder(id, { from: 'public/media', to: 'media', kind: 'folder' }, CTX_A.teamId)
    const proj = { ...getEnvoyerProject(id, CTX_A.teamId)!, branch: 'main"; touch /tmp/pwned; "', name: 'x\ntouch /tmp/pwned' }
    const script = buildEnvoyerReleasePlanScript(proj, web2, '20261219183000', '$(touch /tmp/pwned)')
    expect(script).toContain(`'main"; touch /tmp/pwned; "'`)
    expect(script).toContain(`git checkout '$(touch /tmp/pwned)'`)
    expect(script.split('\n').some(line => line.startsWith('touch /tmp/pwned'))).toBe(false)
    expect(script).toContain('public/media')
    expect(Bun.spawnSync(['bash', '-n'], { stdin: Buffer.from(script) }).exitCode).toBe(0)
  })

  it('tracks heartbeats and seals the .env without claiming it reached a server', () => {
    const { id } = project('Beats')
    const hb = createEnvoyerHeartbeat(id, { name: 'Queue Prune', intervalMinutes: 10, graceMinutes: 5 }, CTX_A)!
    expect(hb.status).toBe('never-checked-in')
    expect(pingEnvoyerHeartbeat(hb.token)).toMatchObject({ ok: true, heartbeat: { status: 'healthy' } })
    const evaluated = evaluateEnvoyerHeartbeats(id, CTX_A.teamId, Date.now() + 30 * 60_000)
    expect(evaluated.find(h => h.id === hb.id)?.status).toBe('missing')

    expect(readEnvoyerDecryptedEnv(id, CTX_A.teamId)).toBe('')
    expect(updateEnvoyerEncryptedEnv(id, 'APP_KEY=base64:secret123\n', [], CTX_A)).toMatchObject({ ok: true, syncedCount: 0, savedFor: 2 })
    expect(readEnvoyerDecryptedEnv(id, CTX_A.teamId)).toContain('APP_KEY=base64:secret123')
    expect(JSON.stringify(getEnvoyerProject(id, CTX_A.teamId))).not.toContain('secret123')
  })

  it('reports the health address as it really answered', async () => {
    const { id } = project('Health')
    const check = (status: number) => runEnvoyerHealthCheck(id, CTX_A.teamId, async () => new Response('', { status }))
    expect(await check(200)).toMatchObject({ ok: true, status: 'healthy', regions: [{ statusCode: 200 }] })
    expect(await check(502)).toMatchObject({ ok: false, status: 'unhealthy', regions: [{ statusCode: 502 }] })
    expect(await runEnvoyerHealthCheck(id, CTX_A.teamId, async () => { throw new Error('refused') })).toMatchObject({ ok: false, status: 'unhealthy', error: 'refused' })
    const none = createEnvoyerProject({ name: 'Unchecked', repository: 'acme/none' }, CTX_A)
    expect(await runEnvoyerHealthCheck(none.id, CTX_A.teamId)).toMatchObject({ ok: false, status: 'unconfigured' })
  })

  it('deploys by webhook only the branch the project follows', async () => {
    const { deployToken } = project('Hook')
    expect(await triggerEnvoyerDeployByWebhookToken(deployToken, { branch: 'feature' })).toMatchObject({ ok: false, status: 409 })
    expect(await triggerEnvoyerDeployByWebhookToken(deployToken, { branch: 'main' })).toMatchObject({ ok: true })
    expect(await triggerEnvoyerDeployByWebhookToken('nope', {})).toMatchObject({ ok: false, status: 404 })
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
