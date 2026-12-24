import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import routesRegistry from '../app/Routes'
import {
  addVaporZoneRecord,
  authorizeVaporArtifactAssets,
  cancelVaporDeployment,
  createVaporArtifact,
  createVaporBalancer,
  createVaporCache,
  createVaporCertificate,
  createVaporDatabase,
  createVaporDatabaseBackup,
  createVaporDatabaseUser,
  createVaporEnvironment,
  createVaporJumpBox,
  createVaporNetwork,
  createVaporProject,
  createVaporSignedStorageUrl,
  createVaporTeam,
  createVaporZone,
  deleteVaporBalancer,
  deleteVaporCache,
  deleteVaporCertificate,
  deleteVaporDatabaseUser,
  deleteVaporJumpBox,
  deleteVaporNetwork,
  deleteVaporZoneRecord,
  getVaporAuthenticatedUser,
  getVaporCacheMetrics,
  getVaporCommand,
  getVaporDatabaseMetrics,
  getVaporDeploymentHookOutput,
  getVaporEnvironmentMetrics,
  getVaporEnvVariables,
  getVaporFirewall,
  getVaporJumpBoxSshKey,
  getVaporQueueMetrics,
  getVaporRedirects,
  getVaporVanityStatus,
  issueVaporDockerRegistryToken,
  listVaporBalancers,
  listVaporCaches,
  listVaporCertificates,
  listVaporCloudProviders,
  listVaporDatabaseBackups,
  listVaporDatabases,
  listVaporJumpBoxes,
  listVaporNetworks,
  listVaporSecrets,
  listVaporTeamMembers,
  listVaporTeams,
  listVaporZones,
  markVaporArtifactReceived,
  openVaporDatabaseTunnel,
  pushVaporEnvVariables,
  receiveVaporArtifactUpload,
  recordVaporContainerImage,
  removeVaporEnvironment,
  restoreVaporDatabasePointInTime,
  runVaporCommand,
  runVaporTinker,
  scaleVaporCache,
  scaleVaporDatabase,
  setVaporMaintenanceMode,
  setVaporRedirects,
  setVaporVanityStatus,
  storeVaporSecret,
  switchVaporCurrentTeam,
  triggerVaporDeployment,
  triggerVaporRollback,
  updateVaporFirewall,
  upgradeVaporDatabase,
  vaporLogin,
} from '../app/Services/Compat/VaporCompatService'
import type { AuthContext } from '../app/Support/team-permissions'

const CTX: AuthContext = {
  teamId: 'team-vapor-compat',
  actorEmail: 'vapor@infrahq.org',
  role: 'owner',
  authenticated: true,
  userId: 'user-vapor-compat',
  authMethod: 'session',
  scopes: ['*'],
}

describe('Laravel Vapor CLI & SDK Compatibility Layer (/api/vapor)', () => {
  test('registers routes/vapor.ts cleanly in app/Routes.ts and surfaces setup in Settings UI', () => {
    expect((routesRegistry as any).vapor).toEqual({ path: 'vapor', prefix: 'api/vapor' })
    const vaporRouteSrc = readFileSync(join(process.cwd(), 'routes/vapor.ts'), 'utf8')
    expect(vaporRouteSrc).toContain("route.post('/login'")
    expect(vaporRouteSrc).toContain("route.get('/owned-teams'")
    expect(vaporRouteSrc).toContain("route.post('/projects/{project}/environments/{env}/artifacts'")
    expect(vaporRouteSrc).toContain("route.post('/projects/{project}/environments/{env}/deployments'")
    expect(vaporRouteSrc).toContain("route.post('/projects/{project}/environments/{env}/rollback'")
    expect(vaporRouteSrc).toContain("route.post('/projects/{project}/environments/{env}/commands'")

    const settingsUi = readFileSync(join(process.cwd(), 'resources/views/dashboard/settings.stx'), 'utf8')
    expect(settingsUi).toContain('VAPOR_API_URL')
    expect(settingsUi).toContain('FORGE_API_URL')
    expect(settingsUi).toContain('pantry install')
  })

  test('supports vapor login, owned-teams, cloud providers, and vapor init with Pantry vapor.yml', () => {
    const signedIn = vaporLogin({ email: 'dev@acme.test', name: 'Vapor CLI Test' }, CTX)
    if (!signedIn.ok)
      throw new Error(signedIn.error)
    const login = signedIn.login
    expect(login.token_type).toBe('Bearer')
    expect(login.access_token).toMatch(/^ihq_vapor_/)
    expect(login.user.email).toBe('dev@acme.test')

    const teams = listVaporTeams(CTX)
    expect(teams.length).toBeGreaterThanOrEqual(1)

    const providers = listVaporCloudProviders(CTX.teamId)
    expect(providers.length).toBeGreaterThanOrEqual(1)

    const init = createVaporProject({ name: 'Acme Vapor App', region: 'us-east-1', provider: 'aws' }, CTX)
    expect(init.project.name).toBe('Acme Vapor App')
    expect(init.project.environments.map(e => e.name)).toContain('production')
    expect(init.project.environments.map(e => e.name)).toContain('staging')
    expect(init.vaporYml).toContain('pantry install')
    expect(init.vaporYml).toContain('php artisan event:cache')
  })

  test('runs full 4-step vapor deploy lifecycle, env pull/push, secrets, maintenance, metrics, rollback & commands', async () => {
    const { project } = createVaporProject({ name: 'Billing Vapor', region: 'us-east-1' }, CTX)
    const qaEnv = createVaporEnvironment(project.id, 'qa', CTX)
    expect(qaEnv?.name).toBe('qa')

    // Push & pull env vars + secrets
    const pushed = pushVaporEnvVariables(project.id, 'production', 'APP_KEY=base64:test123\nSTRIPE_KEY=sk_test_abc\n', CTX)
    expect(pushed?.imported.length).toBe(2)
    const pulled = getVaporEnvVariables(project.id, 'production', CTX)
    expect(pulled).toContain('APP_KEY=')
    expect(pulled).toContain('STRIPE_KEY=')

    const sec = storeVaporSecret(project.id, 'production', 'VAPOR_SECRET', 'super-secret-value', CTX)
    expect(sec?.name).toBe('VAPOR_SECRET')
    const secList = listVaporSecrets(project.id, 'production', CTX)
    expect(secList?.some(s => s.name === 'VAPOR_SECRET')).toBe(true)

    // 4-step Vapor artifact upload + deploy
    const art = createVaporArtifact(project.id, 'production', { commit: 'a1b2c3d', commit_message: 'Ship checkout v3' }, 'https://infrahq.org', CTX)
    expect(art?.url).toContain('/api/vapor/artifacts/')
    const assets = authorizeVaporArtifactAssets(art!.id, [{ path: 'build/app.js', hash: 'h1' }], 'https://infrahq.org', CTX.teamId)
    expect(assets?.length).toBe(1)
    expect(markVaporArtifactReceived(art!.id, CTX.teamId)?.received).toBe(true)

    const dep1 = triggerVaporDeployment(project.id, 'production', { artifact_id: art!.id }, CTX)
    expect(dep1.ok).toBe(true)
    if (dep1.ok) {
      expect(dep1.deployment.status).toBe('finished')
      expect(dep1.deployment.has_ended).toBe(true)
      expect(dep1.deployment.output).toContain('Would cut over with "php artisan migrate --force')
    }

    const dep2 = triggerVaporDeployment(project.id, 'production', { commit: 'f9e8d7c', commit_message: 'Followup fix' }, CTX)
    expect(dep2.ok).toBe(true)

    // Instant rollback
    const rolled = triggerVaporRollback(project.id, 'production', undefined, CTX)
    expect(rolled.ok).toBe(true)

    // Maintenance down / up
    expect(setVaporMaintenanceMode(project.id, 'production', true, CTX)?.maintenance_mode).toBe(true)
    expect(setVaporMaintenanceMode(project.id, 'production', false, CTX)?.maintenance_mode).toBe(false)

    // Metrics
    const metrics = await getVaporEnvironmentMetrics(project.id, 'production', CTX.teamId)
    expect(metrics).toMatchObject({ http_requests: null, http_5xx_errors: null })

    // Commands need a connected server (see deploys/commands.test.ts); injection is blocked before that
    const okCmd = runVaporCommand(project.id, 'production', 'migrate --force', CTX)
    expect(okCmd).toMatchObject({ ok: false, status: 409 })
    expect(okCmd.command!.command).toBe('php artisan migrate --force')
    expect(getVaporCommand(okCmd.command!.id, CTX.teamId)?.status).toBe('failed')

    const badCmd = runVaporCommand(project.id, 'production', 'about; rm -rf /', CTX)
    expect(badCmd).toMatchObject({ ok: false, status: 422 })

    // Clean delete of QA env
    expect(removeVaporEnvironment(project.id, 'qa', CTX)).toBe(true)
  })

  test('manages Vapor serverless networks, databases, users, backups, caches, balancers, DNS zones & TLS certs', () => {
    const net = createVaporNetwork({ name: 'prod-vpc', nat: true }, CTX)
    expect(net.natGatewayMonthlyWarning).toContain('$32/mo')
    expect(listVaporNetworks(CTX.teamId).some(n => n.id === net.id)).toBe(true)
    expect(deleteVaporNetwork(net.id, CTX.teamId)).toBe(true)

    const db = createVaporDatabase({ name: 'vapor-pg', type: 'rds-pgsql-17', storage: 60 }, CTX)
    expect(db.engine).toBe('postgres')
    expect(listVaporDatabases(CTX.teamId).some(d => d.id === db.id)).toBe(true)

    const user = createVaporDatabaseUser(db.id, 'app_writer', CTX.teamId)
    expect(user?.password).toMatch(/^vdb_/)
    expect(deleteVaporDatabaseUser(db.id, user!.id, CTX.teamId)).toBe(true)

    const bak = createVaporDatabaseBackup(db.id, CTX)
    expect(bak?.status).toBe('simulated')
    expect(listVaporDatabaseBackups(db.id, CTX.teamId)?.length).toBeGreaterThanOrEqual(1)

    const cache = createVaporCache({ name: 'sessions-valkey', scale: 'cache.t4g.small' }, CTX)
    expect(cache.engine).toBe('valkey')
    expect(listVaporCaches(CTX.teamId).some(c => c.id === cache.id)).toBe(true)
    expect(deleteVaporCache(cache.id, CTX.teamId)).toBe(true)

    const alb = createVaporBalancer({ name: 'edge-alb' }, CTX)
    expect(alb.dnsName).toContain('.lb.infrahq.app')
    expect(listVaporBalancers(CTX.teamId).some(b => b.id === alb.id)).toBe(true)
    expect(deleteVaporBalancer(alb.id, CTX.teamId)).toBe(true)

    const zone = createVaporZone('acme.dev', CTX)
    expect(zone.nameservers.length).toBe(2)
    expect(listVaporZones(CTX.teamId).some(z => z.zone === 'acme.dev')).toBe(true)
    const rec = addVaporZoneRecord(zone.id, { type: 'CNAME', name: 'api', value: 'edge-alb.lb.infrahq.app' }, CTX.teamId)
    expect(rec?.type).toBe('CNAME')
    expect(deleteVaporZoneRecord(zone.id, rec!.id, CTX.teamId)).toBe(true)

    const cert = createVaporCertificate({ domain: 'acme.dev' }, CTX)
    expect(cert.status).toBe('issued')
    expect(listVaporCertificates(CTX.teamId).some(c => c.id === cert.id)).toBe(true)
    expect(deleteVaporCertificate(cert.id, CTX.teamId)).toBe(true)
  })

  test('supports deep Vapor CLI & vapor-core endpoints: signed uploads, Docker ECR, jump boxes, DB scale/restore/tunnel, firewall, redirects, vanity & guarded tinker', () => {
    const user = getVaporAuthenticatedUser(CTX)
    expect(user.email).toBe('vapor@infrahq.org')
    const team = createVaporTeam('Vapor Platform Team', CTX)
    expect(switchVaporCurrentTeam(team.id, CTX)?.switched).toBe(true)
    expect(listVaporTeamMembers(CTX.teamId, CTX)?.length).toBeGreaterThanOrEqual(1)

    const { project } = createVaporProject({ name: 'Deep Vapor App', region: 'us-east-1' }, CTX)
    const signed = createVaporSignedStorageUrl({ content_type: 'image/png', visibility: 'public-read' }, 'https://infrahq.org', CTX)
    expect(signed.key).toMatch(/^tmp\//)
    expect(signed.headers['x-amz-acl']).toBe('public-read')

    const art = createVaporArtifact(project.id, 'production', { commit: 'deadbeef' }, 'https://infrahq.org', CTX)!
    const upl = receiveVaporArtifactUpload(art.id, new TextEncoder().encode('zip-bytes'), CTX.teamId)
    expect(upl?.received).toBe(true)
    expect(upl?.sha256.length).toBe(64)

    const ecr = issueVaporDockerRegistryToken(project.id, 'production', CTX)
    expect(ecr?.endpoint).toContain('registry.infrahq.org')
    const img = recordVaporContainerImage(project.id, 'production', { arch: 'arm64' }, CTX)
    expect(img?.digest).toMatch(/^sha256:/)

    const dep = triggerVaporDeployment(project.id, 'production', { artifact_id: art.id }, CTX)
    expect(dep.ok).toBe(true)
    if (dep.ok) {
      const hookOut = getVaporDeploymentHookOutput(dep.deployment.id, CTX)
      expect(hookOut?.hooks.length).toBe(2)
      expect(cancelVaporDeployment(dep.deployment.id, CTX)?.status).toBe('cancelled')
    }

    const fw = updateVaporFirewall(project.id, 'production', { rateLimitPer5Min: 2500, botControl: true }, CTX)
    expect(fw?.rateLimitPer5Min).toBe(2500)
    expect(getVaporFirewall(project.id, 'production', CTX.teamId)?.botControl).toBe(true)

    const reds = setVaporRedirects(project.id, 'production', [{ from: '/old', to: '/new', status: 301 }], CTX.teamId)
    expect(reds?.length).toBe(1)
    expect(getVaporRedirects(project.id, 'production', CTX.teamId)?.[0]?.to).toBe('/new')

    expect(setVaporVanityStatus(project.id, 'production', false, CTX.teamId)?.enabled).toBe(false)
    expect(getVaporVanityStatus(project.id, 'production', CTX.teamId)?.vanity_domain).toBeNull()
    expect(setVaporVanityStatus(project.id, 'production', true, CTX.teamId)?.enabled).toBe(true)

    expect(runVaporTinker(project.id, 'production', 'App\\Models\\User::count()', CTX).ok).toBe(true)
    expect(runVaporTinker(project.id, 'production', 'shell_exec("cat /etc/passwd")', CTX).ok).toBe(false)
    expect(getVaporQueueMetrics(project.id, 'production', CTX.teamId)?.queues.length).toBeGreaterThanOrEqual(1)

    const jb = createVaporJumpBox({ name: 'prod-jump' }, CTX)
    expect(listVaporJumpBoxes(CTX.teamId).some(j => j.id === jb.id)).toBe(true)
    expect(getVaporJumpBoxSshKey(jb.id, CTX.teamId)?.ssh_command).toContain('ssh -i')
    expect(deleteVaporJumpBox(jb.id, CTX.teamId)).toBe(true)

    const db = createVaporDatabase({ name: 'scale-pg', type: 'rds-pgsql-17', storage: 80 }, CTX)
    expect(scaleVaporDatabase(db.id, 'db.t4g.xlarge', CTX.teamId)?.scale).toBe('db.t4g.xlarge')
    expect(upgradeVaporDatabase(db.id, '17.4', CTX.teamId)?.version).toBe('17.4')
    expect(restoreVaporDatabasePointInTime(db.id, '2026-12-19T12:00:00Z', CTX)?.zero_downtime_clone).toBe(true)
    expect(openVaporDatabaseTunnel(db.id, CTX.teamId)?.ssh_tunnel_command).toContain('ssh -N -L')
    expect(getVaporDatabaseMetrics(db.id, CTX.teamId)?.database_connections).toBeGreaterThan(0)

    const cache = createVaporCache({ name: 'scale-valkey' }, CTX)
    expect(scaleVaporCache(cache.id, 'cache.t4g.medium', CTX.teamId)?.scale).toBe('cache.t4g.medium')
    expect(getVaporCacheMetrics(cache.id, CTX.teamId)?.cache_hit_ratio_pct).toBeGreaterThan(90)
    expect(deleteVaporCache(cache.id, CTX.teamId)).toBe(true)
  })
})
