import type { RemoteResult } from '../../app/Services/Compat/Forge/remote'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { allServers, allSites } from '../../app/Services/Compat/Forge/context'
import { remoteSettled, setRemoteRunner } from '../../app/Services/Compat/Forge/remote'
import { updateRecord } from '../../app/Services/Compat/Forge/store'
import { createDeployFreeze, createOrUpdatePrPreview, createProject, redactSecretsFromLogs, requestDeployApproval, resolveDeployApproval, rollbackDeployment, triggerDeployment, updateEnvironmentRuntime } from '../../app/Services/DeploymentEngineService'
import { attachSiteToServer, provisionServer } from '../../app/Services/ForgeServerService'
import { getRealtimeChannelHistory } from '../../app/Support/realtime-bus'
import { getDeployment, getEnvironment, getTeamSubscription, listDeployments, listEnvironments, upsertEnvironment } from '../../app/Support/state-store'
import { invite, signUp, useProductionInstall } from '../access/harness'

useProductionInstall()

const OLD = '1'.repeat(40)
const NEW = '2'.repeat(40)
const reports = (sha: string, message = 'a change') => `npm ci\nbuilt\nFORGE_DEPLOYED_COMMIT=${sha}\nFORGE_DEPLOYED_AUTHOR=Ada\nFORGE_DEPLOYED_MESSAGE=${message}`

let scripts: string[] = []
let answer: () => Partial<RemoteResult> | Promise<Partial<RemoteResult>> = () => ({})
let say: (output: string) => void = () => {}

beforeEach(() => {
  scripts = []
  answer = () => ({ output: reports(NEW) })
})
afterEach(async () => {
  await remoteSettled()
  setRemoteRunner(null)
})

function setup() {
  const alice = signUp('alice@example.com')
  const { project, productionEnv } = createProject({ name: 'Shop', repoUrl: 'https://github.com/acme/shop' }, alice.ctx)
  return { alice, project, env: productionEnv }
}

/** The project's site on a server InfraHQ works on, with ssh replaced by a recorder. */
function onServer() {
  const base = setup()
  setRemoteRunner(async (_target, script, _timeout, onOutput) => {
    scripts.push(script)
    say = output => onOutput?.(output)
    return { ok: true, exitCode: 0, output: '', durationMs: 1, hostKey: '', ...await answer() }
  })
  const { teamId } = base.alice
  const { server } = provisionServer({ name: 'web-1', provider: 'hetzner', region: 'fsn1', instanceType: 'cax11' }, base.alice.ctx)
  attachSiteToServer(server.id, { projectId: base.project.id, domain: 'shop.example.com' }, base.alice.ctx)
  updateRecord(allServers(teamId)[0]!.row, { data: { link: 'connected' } })
  updateRecord(allSites(teamId)[0]!.row, { data: { branch: 'main' } })
  return base
}

function deploy(projectId: string, ctx: Parameters<typeof triggerDeployment>[1], over: object = {}) {
  const result = triggerDeployment({ projectId, ...over }, ctx)
  if (!result.ok)
    throw new Error(result.error)
  return result.deployment
}

describe('a deployment no server runs', () => {
  it('says that it is simulated and claims nothing', () => {
    const { alice, project } = setup()
    const deployment = deploy(project.id, alice.ctx)
    expect(deployment).toMatchObject({ simulated: true, status: 'live', commitSha: '', durationMs: 0 })
    const log = deployment.buildLogs.join('\n')
    expect(log).toContain('Nothing was built or published')
    expect(log).not.toMatch(/passed|0 dropped|cache hit|0 critical/)
    expect(getDeployment(deployment.id, alice.teamId)?.simulated).toBe(true)
    expect(getTeamSubscription(alice.teamId).buildMinutesUsed).toBe(0)
  })

  it('goes nowhere when the environment does not exist', () => {
    const { alice, project } = setup()
    const other = createProject({ name: 'Blog', repoUrl: '' }, alice.ctx)
    for (const environmentId of ['env-nope', other.productionEnv.id])
      expect(triggerDeployment({ projectId: project.id, environmentId }, alice.ctx)).toMatchObject({ ok: false, status: 404 })
    expect(listDeployments(alice.teamId)).toEqual([])
  })
})

describe('a deployment on a connected server', () => {
  it('is live only once the server has finished, on the commit it reports', async () => {
    const { alice, project, env } = onServer()
    let finish = () => {}
    answer = () => new Promise(resolve => void (finish = () => resolve({ output: reports(NEW, 'fix: cart') })))
    const deployment = deploy(project.id, alice.ctx)
    expect(deployment).toMatchObject({ status: 'building', simulated: false })
    expect(getEnvironment(env.id, alice.teamId)?.activeDeploymentId).toBeUndefined()
    while (scripts.length === 0)
      await Bun.sleep(1)
    say('npm ci\nbui')
    expect(getRealtimeChannelHistory(`deploy:${deployment.id}:logs`).map(m => m.data.line)).toEqual(['npm ci'])
    finish()
    await remoteSettled()

    expect(getDeployment(deployment.id, alice.teamId)).toMatchObject({ status: 'live', commitSha: NEW.slice(0, 12), commitMessage: 'fix: cart', buildLogs: ['npm ci', 'built'] })
    expect(getEnvironment(env.id, alice.teamId)?.activeDeploymentId).toBe(deployment.id)
    expect(getRealtimeChannelHistory(`deploy:${deployment.id}:logs`).map(m => m.data.line ?? m.event)).toEqual(['npm ci', 'built', 'done'])
  })

  it('is failed when the script fails, and leaves what was live alone', async () => {
    const { alice, project, env } = onServer()
    const first = deploy(project.id, alice.ctx)
    await remoteSettled()
    answer = () => ({ ok: false, exitCode: 1, output: 'npm ERR!' })
    const second = deploy(project.id, alice.ctx)
    await remoteSettled()
    expect(getDeployment(second.id, alice.teamId)).toMatchObject({ status: 'failed', buildLogs: ['npm ERR!'] })
    expect(getEnvironment(env.id, alice.teamId)?.activeDeploymentId).toBe(first.id)
  })

  it('never puts a preview, another branch or a canary on the live server', async () => {
    const { alice, project } = onServer()
    const preview = createOrUpdatePrPreview({ projectId: project.id, prNumber: 4, branch: 'main', commitSha: NEW }, alice.ctx)
    expect(preview.ok && preview.deployment.simulated).toBe(true)
    expect(triggerDeployment({ projectId: project.id, branch: 'feature' }, alice.ctx)).toMatchObject({ ok: false, status: 409 })
    expect(triggerDeployment({ projectId: project.id, canaryPct: 10 }, alice.ctx)).toMatchObject({ ok: false, status: 422 })
    await remoteSettled()
    expect(scripts).toEqual([])
  })

  it('rolls back to the commit the server was on, and retires the newer release after that', async () => {
    const { alice, project, env } = onServer()
    answer = () => ({ output: reports(OLD) })
    const first = deploy(project.id, alice.ctx)
    await remoteSettled()
    answer = () => ({ output: reports(NEW) })
    const second = deploy(project.id, alice.ctx)
    await remoteSettled()

    answer = () => ({ ok: false, exitCode: 1, output: 'fatal: no such commit' })
    const failed = rollbackDeployment(first.id, alice.ctx)
    await remoteSettled()
    expect(failed.ok && getDeployment(failed.rollback.id, alice.teamId)?.status).toBe('failed')
    expect(getDeployment(second.id, alice.teamId)?.status).toBe('live')

    answer = () => ({ output: reports(OLD) })
    const result = rollbackDeployment(first.id, alice.ctx)
    await remoteSettled()
    if (!result.ok)
      throw new Error(result.error)
    const script = scripts.at(-1)!.replace(/printf %s '([A-Za-z0-9+/=]+)' \| base64 -d/g, (_, blob) => Buffer.from(blob, 'base64').toString())
    expect(script).toContain(OLD)
    expect(script).toContain('Rolling back: skipped git')
    expect(getDeployment(second.id, alice.teamId)?.status).toBe('rolled_back')
    expect(getEnvironment(env.id, alice.teamId)?.activeDeploymentId).toBe(result.rollback.id)
    expect(rollbackDeployment(failed.ok ? failed.rollback.id : '', alice.ctx)).toMatchObject({ ok: false, status: 409 })
  })
})

describe('approval', () => {
  function guarded() {
    const base = setup()
    const bob = signUp('bob@example.com', invite(base.alice.teamId, 'bob@example.com', 'operator'))
    updateEnvironmentRuntime(base.env.id, { requireApproval: true }, base.alice.ctx)
    return { ...base, bob }
  }

  it('holds a deployment until a second person lets it through', () => {
    const { alice, bob, project } = guarded()
    const held = triggerDeployment({ projectId: project.id, commitSha: NEW }, bob.ctx)
    expect(held).toMatchObject({ ok: false, status: 409, approval: { status: 'pending', requestedBy: 'bob@example.com' } })
    expect(listDeployments(alice.teamId)).toEqual([])
    const id = !held.ok && held.approval ? held.approval.id : ''
    // Asking again does not make a second request.
    expect(triggerDeployment({ projectId: project.id, commitSha: NEW }, bob.ctx)).toMatchObject({ approval: { id } })

    expect(resolveDeployApproval(id, 'approved', { ...bob.ctx, role: 'owner' })).toMatchObject({ ok: false, status: 403 })
    expect(resolveDeployApproval(id, 'approved', { ...alice.ctx, authMethod: 'api-token' })).toMatchObject({ ok: false, status: 403 })
    expect(resolveDeployApproval(id, 'approved', alice.ctx)).toMatchObject({ ok: true, deploymentResult: { ok: true } })
    expect(listDeployments(alice.teamId)).toHaveLength(1)
    expect(resolveDeployApproval(id, 'approved', alice.ctx)).toMatchObject({ ok: false, status: 404 })
  })

  it('does not get around a freeze, and only takes environments of the team', () => {
    const { alice, bob, project } = guarded()
    const held = triggerDeployment({ projectId: project.id }, bob.ctx)
    createDeployFreeze({ reason: 'holidays', startsAt: new Date(Date.now() - 1000).toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString() } as any, alice.ctx)
    const decided = resolveDeployApproval(!held.ok ? held.approval!.id : '', 'approved', alice.ctx)
    expect(decided).toMatchObject({ ok: true, deploymentResult: { ok: false, status: 423 } })
    const mallory = signUp('mallory@example.com')
    const env = listEnvironments(alice.teamId)[0]!
    expect(requestDeployApproval({ projectId: project.id, environmentId: env.id, branch: 'main' }, mallory.ctx)).toMatchObject({ ok: false, status: 404 })
  })
})

describe('environments', () => {
  it('of two teams never overwrite each other', () => {
    const { alice, project, env } = setup()
    const mallory = signUp('mallory@example.com')
    expect(() => upsertEnvironment({ ...env, teamId: mallory.teamId, customDomain: 'evil.test' })).toThrow('belongs to another project')
    expect(getEnvironment(env.id, alice.teamId)?.customDomain).toBeUndefined()

    const theirs = createProject({ name: 'Shop', repoUrl: '' }, mallory.ctx)
    const ids = [[project, alice], [theirs.project, mallory]].map(([p, who]: any) => {
      const made = createOrUpdatePrPreview({ projectId: p.id, prNumber: 1, branch: 'x', commitSha: NEW }, who.ctx)
      return made.ok && made.environment.id
    })
    expect(new Set(ids).size).toBe(2)
  })
})

describe('log redaction', () => {
  it('hides credentials in every shape they are printed in', () => {
    const secrets = ['ghp_abcdefghij1234567890', 'github_pat_11ABCDEFG0abcdefghij', 'glpat-abcdefghij1234567890', 'hunter2hunter2', 's3cr3tvalue', 'sk-ant-api03-abcdefghijklmnop', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0abc.sig', 'MIIEvQIBADANBg']
    const log = redactSecretsFromLogs([
      `cloning https://x:${secrets[0]}@github.com/a/b`,
      secrets[1]!,
      secrets[2]!,
      `DATABASE_URL=postgres://app:${secrets[3]}@db/app`,
      `STRIPE_SECRET_KEY="${secrets[4]} and more"`,
      secrets[5]!,
      `Authorization: Bearer ${secrets[6]}`,
      '-----BEGIN PRIVATE KEY-----',
      secrets[7]!,
      '-----END PRIVATE KEY-----',
      'npm run build finished',
    ])
    for (const secret of secrets)
      expect(log.join('\n')).not.toContain(secret)
    expect(log.at(-1)).toBe('npm run build finished')
  })
})
