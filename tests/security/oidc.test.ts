import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { generateKeyPairSync, sign } from 'node:crypto'
import { generateGitHubActionsOidcWorkflow, generateGitLabCiOidcPipeline } from '../../app/Services/DevWorkflowExportService'
import { exchangeWorkloadToken, getOidcTrust, setOidcKeySource, setOidcTrust } from '../../app/Services/OidcTrustService'
import { insertProject, listProjects } from '../../app/Support/state-store'
import { authorizeRequest } from '../../app/Support/team-permissions'
import { signUp, useProductionInstall } from '../access/harness'

useProductionInstall()

const GITHUB = 'https://token.actions.githubusercontent.com'
const real = generateKeyPairSync('rsa', { modulusLength: 2048 })
const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
let published: Array<Record<string, unknown>> = []
let asked: string[] = []

beforeEach(() => {
  asked = []
  published = [{ ...real.publicKey.export({ format: 'jwk' }), kid: 'k1' }]
  setOidcKeySource(async (url) => {
    asked.push(url)
    return Response.json({ keys: published })
  })
})
afterEach(() => setOidcKeySource(null))

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

function token(claims: object = {}, header: object = {}, key = real.privateKey) {
  const now = Math.floor(Date.now() / 1000)
  const text = `${encode({ alg: 'RS256', kid: 'k1', ...header })}.${encode({ iss: GITHUB, aud: 'infra.example.com', exp: now + 300, nbf: now, repository: 'acme/shop', ref: 'refs/heads/main', event_name: 'push', ...claims })}`
  return `${text}.${sign('RSA-SHA256', Buffer.from(text), key).toString('base64url')}`
}

function workspace(email: string, slug = 'shop', repoUrl = 'https://github.com/Acme/Shop.git') {
  const { ctx } = signUp(email)
  insertProject({
    id: `proj-${slug}-${ctx.teamId}`, teamId: ctx.teamId, slug, name: slug, repoUrl, gitProvider: 'github', defaultBranch: 'main', framework: 'stacks', rootDir: '.', installCommand: '', buildCommand: '', outputDir: 'dist', deployTarget: 'server', provider: 'hetzner', region: 'fsn1', deployHookToken: `hook-${slug}-${ctx.teamId}`, hqAddons: [], createdAt: new Date().toISOString(),
  } as any)
  return { ctx, project: listProjects(ctx.teamId).find(p => p.slug === slug)! }
}

describe('signing in from CI', () => {
  it('gives a trusted repository a short token for that project alone', async () => {
    const { ctx, project } = workspace('a@example.com')
    expect(await exchangeWorkloadToken(token())).toMatchObject({ ok: false, status: 403 })
    expect(setOidcTrust(project.id, { enabled: true }, ctx)).toMatchObject({ ok: true, trust: { branches: ['main'] } })

    const res = await exchangeWorkloadToken(token())
    if (!res.ok)
      throw new Error(res.error)
    expect(Date.parse(res.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000)

    const request = (projectId: string) => ({ headers: new Headers({ authorization: `Bearer ${res.token}` }), url: 'https://infra.example.com/api/deployments', method: 'POST', params: {}, body: { projectId }, jsonBody: { projectId } })
    expect(authorizeRequest(request(project.id), 'deployments.create')).toMatchObject({ ok: true, ctx: { teamId: ctx.teamId, role: 'operator' } })
    expect(authorizeRequest(request('proj-other'), 'deployments.create')).toMatchObject({ ok: false, status: 403 })
    expect(authorizeRequest(request(project.id), 'secrets.manage')).toMatchObject({ ok: false, status: 403 })
  })

  it('refuses tokens that were not issued for this installation', async () => {
    const { ctx, project } = workspace('a@example.com')
    setOidcTrust(project.id, { enabled: true }, ctx)
    const past = Math.floor(Date.now() / 1000) - 3600
    const signedWithSecret = `${encode({ alg: 'HS256', kid: 'k1' })}.${encode({ iss: GITHUB, aud: 'infra.example.com', repository: 'acme/shop', ref: 'refs/heads/main', exp: past * 2 })}.c2ln`
    for (const bad of [
      token({}, {}, other.privateKey),
      token({}, { kid: 'unknown' }),
      token({ iss: 'https://evil.example.com' }),
      token({ iss: 'constructor' }),
      token({ aud: 'infrahq.org' }),
      token({ exp: past }),
      token({ exp: undefined }),
      token({ nbf: -past * -1 + 7200 }),
      token({}, { alg: 'none' }),
      signedWithSecret,
      'not-a-token',
      '',
    ])
      expect(await exchangeWorkloadToken(bad)).toMatchObject({ ok: false, status: 401 })
  })

  it('refuses other repositories, branches, tags and pull requests', async () => {
    const { ctx, project } = workspace('a@example.com')
    setOidcTrust(project.id, { enabled: true }, ctx)
    for (const claims of [
      { repository: 'evil/shop' },
      { ref: 'refs/heads/feature' },
      { ref: 'refs/tags/main' },
      { ref: 'refs/pull/4/merge', event_name: 'pull_request' },
      { event_name: 'pull_request_target' },
      { repository: undefined },
    ])
      expect(await exchangeWorkloadToken(token(claims))).toMatchObject({ ok: false, status: 403 })
    setOidcTrust(project.id, { enabled: false }, ctx)
    expect(await exchangeWorkloadToken(token())).toMatchObject({ ok: false, status: 403 })
  })

  it('takes GitLab branches but not merge requests', async () => {
    const { ctx, project } = workspace('a@example.com', 'shop', 'git@gitlab.com:acme/group/shop.git')
    setOidcTrust(project.id, { enabled: true, branches: ['release'] }, ctx)
    const gitlab = { iss: 'https://gitlab.com', repository: undefined, project_path: 'acme/group/shop', ref: 'release', ref_type: 'branch', pipeline_source: 'push' }
    expect(await exchangeWorkloadToken(token(gitlab))).toMatchObject({ ok: true, project: project.id })
    expect(await exchangeWorkloadToken(token({ ...gitlab, pipeline_source: 'merge_request_event' }))).toMatchObject({ ok: false, status: 403 })
    expect(await exchangeWorkloadToken(token({ ...gitlab, ref_type: 'tag' }))).toMatchObject({ ok: false, status: 403 })
  })

  it('asks which project when several trust the repository', async () => {
    const a = workspace('a@example.com')
    const b = workspace('b@example.com')
    setOidcTrust(a.project.id, { enabled: true }, a.ctx)
    setOidcTrust(b.project.id, { enabled: true }, b.ctx)
    expect(await exchangeWorkloadToken(token())).toMatchObject({ ok: false, status: 409 })
    expect(await exchangeWorkloadToken(token(), b.project.id)).toMatchObject({ ok: true, project: b.project.id })
    // Trust belongs to the workspace that owns the project.
    expect(setOidcTrust(a.project.id, { enabled: true }, b.ctx)).toMatchObject({ ok: false, status: 404 })
    expect(getOidcTrust(a.project.id, b.ctx.teamId)).toBeNull()
  })

  it('does not ask the provider again for every made-up key', async () => {
    for (let i = 0; i < 5; i++)
      await exchangeWorkloadToken(token({}, { kid: `made-up-${i}` }))
    expect(asked).toEqual([`${GITHUB}/.well-known/jwks`])
  })

  it('needs a repository whose host signs tokens', () => {
    const { ctx, project } = workspace('a@example.com', 'shop', 'https://git.example.com/acme/shop.git')
    expect(setOidcTrust(project.id, { enabled: true }, ctx)).toMatchObject({ ok: false, status: 422 })
  })
})

describe('the workflows it writes', () => {
  it('ask for this installation and keep the run\'s values out of the script', () => {
    const github = generateGitHubActionsOidcWorkflow({ projectSlug: 'shop', baseUrl: 'https://infra.example.com/' })
    expect(github).toContain('audience=infra.example.com')
    expect(github).not.toContain('${{')
    const parsed = Bun.YAML.parse(github) as any
    expect(parsed.jobs.deploy.steps.at(-1).run).toContain('jq -r .token')
    const gitlab = Bun.YAML.parse(generateGitLabCiOidcPipeline({ projectSlug: 'shop' })) as any
    expect(gitlab.infrahq_deploy_shop.id_tokens.INFRAHQ_ID_TOKEN.aud).toBe('infra.example.com')
  })

  it('refuse names that could carry shell or YAML', () => {
    for (const bad of ['a"; curl evil', '$(id)', 'a\nb', '${{ x }}'])
      expect(() => generateGitHubActionsOidcWorkflow({ projectSlug: bad })).toThrow()
    expect(() => generateGitLabCiOidcPipeline({ projectSlug: 'shop', branch: '`id`' })).toThrow()
  })
})
