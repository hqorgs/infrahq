import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { hashApiToken } from '../app/Support/crypto'
import { createTeamRecord, findApiTokenByHash, getDeployment, listApiTokens, listAuditLogs, listBackupSnapshots } from '../app/Support/state-store'
import { getVaporAuthenticatedUser, listVaporTeams, switchVaporCurrentTeam } from '../app/Services/Compat/VaporCompatService'
import type { AuthContext } from '../app/Support/team-permissions'
import { bootCompatApi, call, shutdownCompatApi, tokenFor } from './compat-harness'

const DAY = 86_400_000
let ours = ''
let theirs = ''
let owner = ''
let stranger = ''

beforeAll(async () => {
  await bootCompatApi('vapor')
  ours = createTeamRecord({ name: 'Ours', createdBy: 'ann', ownerEmail: 'ann@ours.test' }).id
  theirs = createTeamRecord({ name: 'Theirs', createdBy: 'bob', ownerEmail: 'bob@theirs.test' }).id
  owner = tokenFor(ours)
  stranger = tokenFor(theirs)
})
afterAll(shutdownCompatApi)

describe('vapor login', () => {
  const stored = (secret: string) => findApiTokenByHash(hashApiToken(secret))!

  test('mints a token with every limit of the one it was asked for with', async () => {
    const expiresAt = new Date(Date.now() + 2 * DAY).toISOString()
    const limited = tokenFor(ours, { role: 'admin', scopes: ['keys.manage', 'vapor:deploy'], allowedCidrs: ['10.0.0.0/8'], expiresAt })
    const res = await call(limited, 'POST', '/api/vapor/login', { name: 'laptop' }, { 'x-forwarded-for': '10.1.2.3' })
    expect(res.status).toBe(200)
    expect(Object.keys(res.json).sort()).toEqual(['access_token', 'token_type', 'user'])
    expect(stored(res.json.access_token)).toMatchObject({ teamId: ours, label: 'laptop', role: 'admin', scopes: ['keys.manage', 'vapor:deploy'], allowedCidrs: ['10.0.0.0/8'], expiresAt })
    // Signing in reaches the whole team, which a token kept to one project does not.
    expect((await call(tokenFor(ours, { allowedProjects: ['proj-1'] }), 'POST', '/api/vapor/login', {})).status).toBe(403)
  })

  test('gives a token an expiry when the caller has none', async () => {
    const res = await call(owner, 'POST', '/api/vapor/login', {})
    const lifetime = Date.parse(stored(res.json.access_token).expiresAt!) - Date.now()
    expect(lifetime).toBeGreaterThan(89 * DAY)
    expect(lifetime).toBeLessThanOrEqual(90 * DAY)
  })

  test('refuses roles that may not manage keys, and mints nothing', async () => {
    for (const role of ['operator', 'viewer']) {
      const token = tokenFor(ours, { role })
      const before = listApiTokens(ours).length
      expect((await call(token, 'POST', '/api/vapor/login', {})).status).toBe(403)
      expect(listApiTokens(ours)).toHaveLength(before)
    }
  })

  test('is audited, without the secret', async () => {
    const res = await call(owner, 'POST', '/api/vapor/login', { name: 'audited' })
    const id = stored(res.json.access_token).id
    const entry = listAuditLogs(ours, 100).find(log => log.action === 'token.created' && log.targetId === id)
    expect(entry).toBeDefined()
    expect(JSON.stringify(entry)).not.toContain(res.json.access_token)
  })

  test('accepts a token already held only when it is a live one of the team', async () => {
    const viewer = tokenFor(ours, { role: 'viewer' })
    expect((await call(viewer, 'POST', '/api/vapor/login', { token: viewer })).json.access_token).toBe(viewer)
    expect((await call(viewer, 'POST', '/api/vapor/login', { token: 'ihq_made_up' })).status).toBe(401)
    expect((await call(viewer, 'POST', '/api/vapor/login', { token: stranger })).status).toBe(401)
  })
})

describe('Vapor teams', () => {
  test('lists only the caller\'s own teams and members', async () => {
    for (const path of ['/api/vapor/teams', '/api/vapor/owned-teams'])
      expect((await call(owner, 'GET', path)).json.map((team: any) => team.id)).toEqual([ours])
    expect((await call(owner, 'GET', `/api/vapor/teams/${ours}/members`)).json.map((m: any) => m.email)).toEqual(['ann@ours.test'])
    const foreign = await call(owner, 'GET', `/api/vapor/teams/${theirs}/members`)
    expect(foreign.status).toBe(404)
    expect(foreign.text).not.toContain('bob@theirs.test')
  })

  test('cannot switch to a team the caller is not in', async () => {
    expect((await call(owner, 'PUT', '/api/vapor/current-team', { team_id: theirs })).status).toBe(404)
    expect((await call(owner, 'GET', '/api/vapor/user')).json.current_team_id).toBe(ours)
  })

  test('shows a person every team they belong to, but never matches a token\'s label to one', () => {
    const second = createTeamRecord({ name: 'Second', createdBy: 'ann', ownerEmail: 'ann@ours.test' }).id
    const ann: AuthContext = { authenticated: true, userId: 'ann', actorEmail: 'ann@ours.test', teamId: ours, role: 'owner', authMethod: 'session', scopes: ['*'] }
    expect(listVaporTeams(ann).map(team => team.id).sort()).toEqual([ours, second].sort())
    expect(switchVaporCurrentTeam(second, ann)?.current_team_id).toBe(second)
    expect(getVaporAuthenticatedUser(ann).current_team_id).toBe(second)
    expect(switchVaporCurrentTeam(theirs, ann)).toBeNull()
    expect(listVaporTeams({ ...ann, authMethod: 'api-token', userId: 'token:x' }).map(team => team.id)).toEqual([ours])
  })
})

describe('Vapor records of another team', () => {
  test('artifacts cannot be authorized, uploaded to, marked or deployed', async () => {
    const project = (await call(owner, 'POST', '/api/vapor/projects', { name: 'Shop' })).json
    const artifact = (await call(owner, 'POST', `/api/vapor/projects/${project.id}/environments/production/artifacts`, { commit: 'abc1234' })).json
    expect((await call(stranger, 'POST', `/api/vapor/artifacts/${artifact.id}/authorize-assets`, { assets: [{ path: 'a.js' }] })).status).toBe(404)
    expect((await call(stranger, 'POST', `/api/vapor/artifacts/${artifact.id}/record-received`)).status).toBe(404)
    expect((await call(stranger, 'PUT', `/api/vapor/artifacts/${artifact.id}/upload`, {})).status).toBe(404)
    expect((await call(stranger, 'PUT', `/api/vapor/artifacts/${artifact.id}/assets/a.js`, {})).status).toBe(404)
    const other = (await call(stranger, 'POST', '/api/vapor/projects', { name: 'Shop' })).json
    expect((await call(stranger, 'POST', `/api/vapor/projects/${other.id}/environments/production/deployments`, { artifact_id: artifact.id })).status).toBe(404)
    expect((await call(owner, 'POST', `/api/vapor/artifacts/${artifact.id}/record-received`)).status).toBe(200)
    expect((await call(owner, 'POST', `/api/vapor/projects/${project.id}/environments/production/deployments`, { artifact_id: artifact.id })).status).toBe(201)
  })

  test('databases cannot be given users or backups', async () => {
    const db = (await call(owner, 'POST', `/api/vapor/teams/${ours}/databases`, { name: 'orders' })).json
    const user = (await call(owner, 'POST', `/api/vapor/databases/${db.id}/users`, { name: 'app' })).json
    expect((await call(stranger, 'POST', `/api/vapor/databases/${db.id}/users`, { name: 'spy' })).status).toBe(404)
    expect((await call(stranger, 'DELETE', `/api/vapor/databases/${db.id}/users/${user.id}`)).status).toBe(404)
    expect((await call(stranger, 'POST', `/api/vapor/databases/${db.id}/backups`)).status).toBe(404)
    expect((await call(stranger, 'GET', `/api/vapor/databases/${db.id}/backups`)).status).toBe(404)
    expect(listBackupSnapshots(theirs)).toHaveLength(0)
    const listed = (await call(owner, 'GET', `/api/vapor/teams/${ours}/databases`)).json.find((d: any) => d.id === db.id)
    expect(listed.users.map((u: any) => u.username)).toEqual(['app'])
  })

  test('a signed storage URL needs its signature', async () => {
    const signed = (await call(owner, 'POST', '/api/vapor/signed-storage-url', {})).json
    const path = signed.url.slice(signed.url.indexOf('/api/vapor'))
    expect((await call('', 'PUT', `/api/vapor/signed-storage/${signed.uuid}`, { a: 1 })).status).toBe(403)
    expect((await call('', 'GET', `/api/vapor/signed-storage/${signed.uuid}`)).status).toBe(403)
    expect((await call('', 'PUT', path, { a: 1 })).status).toBe(200)
  })
})

describe('vapor rollback', () => {
  test('stays inside the environment it was asked for', async () => {
    const project = (await call(owner, 'POST', '/api/vapor/projects', { name: 'Rollback' })).json
    const deploy = async (env: string, commit: string) => {
      await Bun.sleep(3)
      const res = await call(owner, 'POST', `/api/vapor/projects/${project.id}/environments/${env}/deployments`, { commit })
      expect(res.status).toBe(201)
      return res.json
    }
    const first = await deploy('production', 'aaa1111')
    expect((await call(owner, 'POST', `/api/vapor/projects/${project.id}/environments/production/rollback`)).status).toBe(404)
    await deploy('production', 'bbb2222')
    const staging = await deploy('staging', 'ccc3333')

    const back = await call(owner, 'POST', `/api/vapor/projects/${project.id}/environments/production/rollback`)
    expect(back.json).toMatchObject({ commit: 'aaa1111', environment_id: first.environment_id })

    // Named outright, another environment's build is still refused.
    const crossed = await call(owner, 'POST', `/api/vapor/projects/${project.id}/environments/production/rollback`, { deployment_id: staging.id })
    expect(crossed.status).toBe(422)
    expect((await call(owner, 'POST', `/api/vapor/projects/${project.id}/environments/nope/rollback`)).status).toBe(404)

    // The deployment's own route restores it where it ran.
    const own = await call(owner, 'POST', `/api/vapor/deployments/${staging.id}/rollback`)
    expect(own.json.environment_id).toBe(staging.environment_id)
    expect(getDeployment(own.json.id, ours)?.commitSha).toBe('ccc3333')
  })
})
