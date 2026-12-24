import { afterEach, describe, expect, it } from 'bun:test'
import { issueApiToken, revokeToken } from '../../app/Services/ApiTokenService'
import { executeGuardedStudioQuery, STUDIO_TABLES } from '../../app/Services/DatabaseStudioService'
import { createProject } from '../../app/Services/DeploymentEngineService'
import { getPreviewAllowedIps, setPreviewAllowedIps, signPreviewUnlockToken } from '../../app/Services/PreviewAuthService'
import { ipInRanges, isValidCidr } from '../../app/Support/client-ip'
import { encryptString } from '../../app/Support/crypto'
import { isLocalEnvironment } from '../../app/Support/environment'
import { pageWorkspace } from '../../app/Support/page-context'
import { findCronByHeartbeatToken, findProjectByDeployHook, getProject, listAuditLogs, listProjects, listStoredAccounts, listTeams, updateProjectDeployHook } from '../../app/Support/state-store'
import { authorizeRequest, isStrictAuthMode, listTeamsVisibleTo } from '../../app/Support/team-permissions'
import { invite, signUp, useProductionInstall } from './harness'

useProductionInstall()

const request = (token: string, path = '/', headers: Record<string, string> = {}) =>
  new Request(`https://infra.example.com${path}`, { headers: { authorization: `Bearer ${token}`, ...headers } })

describe('a fresh install', () => {
  it('has no demo workspace, owner, accounts or working demo tokens', () => {
    expect(listTeams()).toEqual([])
    expect(listStoredAccounts()).toEqual([])
    expect(listProjects()).toEqual([])
    expect(findProjectByDeployHook('hook_infrahq_main_demo')).toBeNull()
    expect(findCronByHeartbeatToken('hb_fleet_poll_demo')).toBeNull()
    expect(signUp('chris@infrahq.org').teamId).not.toBe('team-default')
  })

  it('cannot be opened up by a setting', () => {
    process.env.INFRAHQ_REQUIRE_AUTH = '0'
    expect(isStrictAuthMode()).toBe(true)
    delete process.env.APP_ENV
    process.env.NODE_ENV = ''
    expect(isLocalEnvironment()).toBe(false)
    expect(isStrictAuthMode()).toBe(true)
  })

  it('refuses to encrypt or sign without a key', () => {
    delete process.env.APP_KEY
    expect(() => encryptString('secret')).toThrow('APP_KEY')
    expect(() => signPreviewUnlockToken('env', 'someone')).toThrow('APP_KEY')
  })
})

describe('deploy hooks', () => {
  it('open for the token and never for the masked one people are shown', () => {
    const alice = signUp('alice@example.com')
    const { project } = createProject({ name: 'Shop', repoUrl: 'https://github.com/acme/shop' }, alice.ctx)
    updateProjectDeployHook(project.id, 'hook_real_secret_token', alice.teamId)
    const shown = getProject(project.id, alice.teamId)!.deployHookToken
    expect(shown).toContain('***')
    expect(findProjectByDeployHook(shown)).toBeNull()
    expect(findProjectByDeployHook('')).toBeNull()
    expect(findProjectByDeployHook('hook_real_secret_token')?.id).toBe(project.id)
  })
})

describe('Database Studio', () => {
  function twoTeams() {
    const alice = signUp('alice@example.com')
    const bob = signUp('bob@example.com')
    createProject({ name: 'Alice Shop', repoUrl: 'https://github.com/a/shop' }, alice.ctx)
    createProject({ name: 'Bob Shop', repoUrl: 'https://github.com/b/shop' }, bob.ctx)
    return { alice, bob }
  }

  it('shows a workspace its own rows only, however the query is written', () => {
    const { alice } = twoTeams()
    for (const sql of ['SELECT name FROM projects', `SELECT name FROM projects WHERE 1=1 OR name LIKE '%Bob%'`, 'SELECT p.name FROM projects p JOIN environments e ON e.project_id = p.id']) {
      const result = executeGuardedStudioQuery({ sql }, alice.ctx)
      expect(result.ok && result.rows.length > 0 && result.rows.every(row => row.name === 'Alice Shop')).toBe(true)
    }
  })

  it('cannot reach accounts, secrets, other databases or hidden columns', () => {
    const { alice } = twoTeams()
    for (const sql of [
      'SELECT * FROM app_users',
      'SELECT email FROM team_members',
      'SELECT token_hash FROM api_tokens',
      'SELECT encrypted_creds FROM cloud_accounts',
      'SELECT deploy_hook_token_hash FROM projects',
      'SELECT name FROM main.app_users',
      `SELECT load_extension('x')`,
      'DELETE FROM projects',
      'SELECT 1; SELECT 2',
      'SELECT * FROM (WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT x FROM c)',
      'SELECT count(*) FROM projects a, projects b, projects c, projects d',
      'SELECT count(*) FROM projects a JOIN projects b JOIN projects c JOIN projects d',
    ])
      expect({ sql, ok: executeGuardedStudioQuery({ sql }, alice.ctx).ok }).toEqual({ sql, ok: false })
  })

  it('offers no column that holds a secret, and limits rows itself', () => {
    expect(Object.values(STUDIO_TABLES).flat().filter(column => /token|secret|hash|creds|password|encrypted_/.test(column))).toEqual([])
    const { alice } = twoTeams()
    expect(executeGuardedStudioQuery({ sql: 'SELECT id FROM audit_logs LIMIT 100000', maxRows: 1 }, alice.ctx)).toMatchObject({ ok: true, truncated: true })
  })
})

describe('API tokens', () => {
  function issue(ctx: Parameters<typeof issueApiToken>[0], input: Parameters<typeof issueApiToken>[1]) {
    const issued = issueApiToken(ctx, input)
    if (!issued.ok)
      throw new Error(issued.error)
    return issued
  }

  it('keep to their addresses, and ignore a header the client made up', () => {
    const alice = signUp('alice@example.com')
    const { token } = issue(alice.ctx, { allowedCidrs: ['203.0.113.0/24', '2001:db8::/32'] })
    const from = (ip: string) => authorizeRequest(request(token, '/', { 'x-forwarded-for': ip }), 'inventory.view').ok
    expect(from('203.0.113.9')).toBe(true)
    expect(from('2001:db8::5')).toBe(true)
    expect(from('198.51.100.7')).toBe(false)
    expect(authorizeRequest(request(token), 'inventory.view').ok).toBe(false)
    // The proxy appends the address it saw, so what comes before it is only a claim.
    expect(from('203.0.113.9, 198.51.100.7')).toBe(false)
    expect(issueApiToken(alice.ctx, { allowedCidrs: ['10.0.0.0/99'] })).toMatchObject({ ok: false, status: 400 })
  })

  it('keep to their projects', () => {
    const alice = signUp('alice@example.com')
    const { project: shop, productionEnv } = createProject({ name: 'Shop', repoUrl: 'https://github.com/a/shop' }, alice.ctx)
    const { project: blog } = createProject({ name: 'Blog', repoUrl: 'https://github.com/a/blog' }, alice.ctx)
    const { token } = issue(alice.ctx, { allowedProjects: [blog.slug] })
    const may = (path: string) => authorizeRequest(request(token, path), 'deployments.view').ok
    expect(may(`/api/projects/${blog.id}`)).toBe(true)
    expect(may(`/api/projects/${blog.slug}`)).toBe(true)
    expect(may(`/api/projects/${shop.id}`)).toBe(false)
    expect(may(`/api/environments/${productionEnv.id}`)).toBe(false)
    expect(may('/api/projects')).toBe(false)

    const claimed = Object.assign(request(token, `/api/environments/${productionEnv.id}`), { jsonBody: { projectId: blog.id } })
    expect(authorizeRequest(claimed, 'deployments.view').ok).toBe(false)
  })

  it('cannot create one that reaches further or lasts longer', () => {
    const alice = signUp('alice@example.com')
    const { project } = createProject({ name: 'Shop', repoUrl: 'https://github.com/a/shop' }, alice.ctx)
    const soon = new Date(Date.now() + 86_400_000).toISOString()
    const limited = { ...alice.ctx, authMethod: 'api-token' as const, role: 'admin' as const, baseRole: undefined, scopes: ['keys.manage'], allowedProjects: [project.id], allowedCidrs: ['203.0.113.0/24'], expiresAt: soon }
    const child = issue(limited, { role: 'viewer' })
    expect(child).toMatchObject({ scopes: ['keys.manage'], allowedProjects: [project.id], allowedCidrs: ['203.0.113.0/24'], expiresAt: soon })
    expect(issueApiToken(limited, { role: 'owner' }).ok).toBe(false)
    expect(issueApiToken(limited, { role: 'viewer', scopes: ['*'] }).ok).toBe(false)
    expect(issueApiToken(limited, { role: 'viewer', allowedCidrs: ['0.0.0.0/0'] }).ok).toBe(false)
  })

  it('leave a trace when created and revoked, and stop at once', () => {
    const alice = signUp('alice@example.com')
    const mallory = signUp('mallory@example.com')
    const { id, token } = issue(alice.ctx, {})
    expect(revokeToken(mallory.ctx, id)).toBe(false)
    expect(revokeToken(alice.ctx, id)).toBe(true)
    expect(authorizeRequest(request(token), 'inventory.view')).toMatchObject({ ok: false, status: 401 })
    expect(listAuditLogs(alice.teamId).map(entry => entry.action)).toEqual(expect.arrayContaining(['token.created', 'token.revoked']))
  })
})

describe('what a page may show', () => {
  const render = (cookie = '') => pageWorkspace({ cookies: () => Object.fromEntries(cookie ? [[cookie.split('=')[0]!, decodeURIComponent(cookie.split('=')[1]!)]] : []) })

  it('is the signed-in workspace, and nothing for a visitor', () => {
    const alice = signUp('alice@example.com')
    expect(() => render()).toThrow('signed-in workspace')
    expect(render(alice.cookie).teamId).toBe(alice.teamId)
  })

  it('goes by role, and lists only the reader\'s workspaces', () => {
    const alice = signUp('alice@example.com')
    signUp('mallory@example.com')
    const bob = signUp('bob@example.com', invite(alice.teamId, 'bob@example.com', 'viewer'))
    const page = render(bob.cookie)
    expect([page.can('inventory.view'), page.can('audit.view'), page.can('keys.manage')]).toEqual([true, false, false])
    expect(listTeamsVisibleTo(page).map(team => team.id)).toEqual([alice.teamId])
  })
})

describe('address ranges', () => {
  afterEach(() => {})
  it('reads IPv4, IPv6 and mapped addresses, and nothing else', () => {
    expect(ipInRanges('10.1.2.3', ['10.0.0.0/8'])).toBe(true)
    expect(ipInRanges('::ffff:10.1.2.3', ['10.0.0.0/8'])).toBe(true)
    expect(ipInRanges('11.1.2.3', ['10.0.0.0/8', 'nonsense'])).toBe(false)
    expect(ipInRanges('', ['0.0.0.0/0'])).toBe(false)
    expect(['1.2.3.4', '1.2.3.0/24', '::1/128'].every(isValidCidr)).toBe(true)
    expect(['1.2.3', '1.2.3.4/33', '1.2.3.4/', 'x/8'].some(isValidCidr)).toBe(false)
  })

  it('are kept per preview, starting with nobody', () => {
    expect(getPreviewAllowedIps('env-1', 'team-1')).toEqual([])
    expect(setPreviewAllowedIps('env-1', 'team-1', ['203.0.113.0/24', 'oops']).ok).toBe(false)
    expect(setPreviewAllowedIps('env-1', 'team-1', ['203.0.113.0/24']).ok).toBe(true)
    expect(getPreviewAllowedIps('env-1', 'team-1')).toEqual(['203.0.113.0/24'])
    expect(getPreviewAllowedIps('env-1', 'team-2')).toEqual([])
  })
})
