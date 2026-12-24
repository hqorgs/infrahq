import type { AuthContext } from '../app/Support/team-permissions'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { importFromCompetitorProvider } from '../app/Services/Compat/VercelNetlifyCompatService'
import { createTeamRecord, listDeployments, listEnvironments, listProjects, listServers } from '../app/Support/state-store'
import { bootCompatApi, call, shutdownCompatApi, tokenFor } from './compat-harness'

let ours = ''
let theirs = ''
let owner = ''
let stranger = ''
let shop: { id: string, name: string }

const ctx = (teamId: string): AuthContext => ({ authenticated: true, userId: 'ann', actorEmail: 'ann@ours.test', teamId, role: 'owner', authMethod: 'session', scopes: ['*'] })

beforeAll(async () => {
  await bootCompatApi('vercel')
  ours = createTeamRecord({ name: 'Ours', createdBy: 'ann', ownerEmail: 'ann@ours.test' }).id
  theirs = createTeamRecord({ name: 'Theirs', createdBy: 'bob', ownerEmail: 'bob@theirs.test' }).id
  owner = tokenFor(ours)
  stranger = tokenFor(theirs)
  shop = (await call(owner, 'POST', '/api/vercel/v9/projects', { name: 'shop', gitRepository: { repo: 'acme/shop' } })).json
})
afterAll(shutdownCompatApi)

describe('Vercel projects of another team', () => {
  test('are not found for anything about them', async () => {
    for (const [method, path, body] of [
      ['GET', `/v9/projects/${shop.id}/env`],
      ['POST', `/v10/projects/${shop.id}/env`, { key: 'A', value: '1' }],
      ['GET', `/v9/projects/${shop.id}/domains`],
      ['POST', `/v10/projects/${shop.id}/domains`, { name: 'spy.example.com' }],
      ['POST', '/v13/deployments', { project: shop.id }],
    ] as Array<[string, string, unknown?]>)
      expect([method, path, (await call(stranger, method, `/api/vercel${path}`, body)).status]).toEqual([method, path, 404])
    expect((await call(stranger, 'GET', `/api/vercel/v6/deployments?projectId=${shop.id}`)).json.deployments).toEqual([])
  })

  test('are never created by a deployment that names an unknown one', async () => {
    const before = listProjects(theirs).length
    const res = await call(stranger, 'POST', '/api/vercel/v13/deployments', { name: 'typo' })
    expect(res.status).toBe(404)
    expect(res.json.error.code).toBe('not_found')
    expect(listProjects(theirs)).toHaveLength(before)
  })
})

describe('Vercel deployments', () => {
  test('go to a preview of their branch unless production is asked for', async () => {
    const preview = await call(owner, 'POST', '/api/vercel/v13/deployments', { project: 'shop', gitMetadata: { commitRef: 'feat/cart' } })
    expect(preview.status).toBe(201)
    expect(preview.json.target).toBe('preview')
    const again = await call(owner, 'POST', '/api/vercel/v13/deployments', { project: 'shop', gitMetadata: { commitRef: 'feat/cart' } })
    const [first, second] = [preview, again].map(res => listDeployments(ours, shop.id).find(d => d.id === res.json.id)!)
    expect(second!.environmentId).toBe(first!.environmentId)
    expect(listEnvironments(ours, shop.id).find(e => e.id === first!.environmentId)).toMatchObject({ kind: 'preview', branch: 'feat/cart' })

    const production = await call(owner, 'POST', '/api/vercel/v13/deployments', { project: 'shop', target: 'production' })
    expect(production.json.target).toBe('production')
    expect(production.json.infrahq.simulated).toBe(true)
    const listed = (await call(owner, 'GET', '/api/vercel/v6/deployments?projectId=shop')).json.deployments
    expect(listed.find((d: any) => d.uid === production.json.id).target).toBe('production')
    expect(listed.find((d: any) => d.uid === preview.json.id).target).toBe('preview')
  })
})

describe('Vercel environment variables', () => {
  test('are saved for every target named, and refused for none', async () => {
    const both = await call(owner, 'POST', `/api/vercel/v10/projects/${shop.id}/env`, { key: 'API_URL', value: 'x', target: ['production', 'preview'] })
    expect(both.status).toBe(201)
    expect(both.json.target).toEqual(['production', 'preview'])
    const saved = (await call(owner, 'GET', `/api/vercel/v9/projects/${shop.id}/env`)).json.envs.filter((env: any) => env.key === 'API_URL')
    expect(saved.flatMap((env: any) => env.target).sort()).toEqual(['preview', 'production'])
    expect((await call(owner, 'POST', `/api/vercel/v10/projects/${shop.id}/env`, { key: 'B', value: 'x', target: ['development'] })).status).toBe(400)
  })
})

describe('Vercel domains', () => {
  test('start unverified, are checked and are added once', async () => {
    const add = (name: string) => call(owner, 'POST', `/api/vercel/v10/projects/${shop.id}/domains`, { name })
    const added = await add('Shop.Example.com')
    expect(added.json).toMatchObject({ name: 'shop.example.com', verified: false })
    expect((await add('shop.example.com')).status).toBe(409)
    expect((await add('not a domain')).status).toBe(400)
    // The slug and the id are the same project.
    expect((await call(owner, 'GET', '/api/vercel/v9/projects/shop/domains')).json.domains).toHaveLength(1)
  })
})

describe('Netlify sites', () => {
  test('of another team are not found', async () => {
    const site = `/api/netlify/api/v1/sites/${shop.id}`
    expect((await call(stranger, 'GET', `${site}/deploys`)).status).toBe(404)
    expect((await call(stranger, 'POST', `${site}/deploys`, {})).status).toBe(404)
    expect((await call(stranger, 'GET', `${site}/forms`)).status).toBe(404)
  })

  test('report the deployment that was really recorded', async () => {
    const site = `/api/netlify/api/v1/sites/${shop.id}`
    const made = await call(owner, 'POST', `${site}/deploys`, { title: 'Hello' })
    expect(made.status).toBe(201)
    expect((await call(owner, 'GET', `${site}/deploys`)).json.find((d: any) => d.id === made.json.id)).toMatchObject({ title: 'Hello', state: made.json.state })
  })
})

describe('importing from another provider', () => {
  const answering = (body: unknown, status = 200) => (async () => Response.json(body, { status })) as unknown as typeof fetch

  test('without a token reads nothing and creates nothing', async () => {
    const before = [listProjects(ours).length, listServers(ours).length]
    for (const provider of ['forge', 'vapor', 'cloud', 'vercel'] as const) {
      const res = await importFromCompetitorProvider({ provider, dryRun: true }, ctx(ours))
      expect(res).toMatchObject({ ok: false, items: [] })
      expect(res.warnings[0]).toContain('API token')
    }
    expect([listProjects(ours).length, listServers(ours).length]).toEqual(before)
  })

  test('previews without saving, then imports each project once with its repository', async () => {
    const remote = answering({ projects: [{ name: 'Blog', framework: 'nextjs', link: { org: 'acme', repo: 'blog' } }, { name: 'shop' }] })
    const preview = await importFromCompetitorProvider({ provider: 'vercel', apiToken: 't', dryRun: true }, ctx(ours), remote)
    expect(preview).toMatchObject({ ok: true, mode: 'dry-run', importedProjects: 0 })
    expect(preview.items.map(item => item.name)).toEqual(['Blog'])
    expect(listProjects(ours).some(p => p.name === 'Blog')).toBe(false)

    const live = await importFromCompetitorProvider({ provider: 'vercel', apiToken: 't' }, ctx(ours), remote)
    expect(live.importedProjects).toBe(1)
    expect(live.warnings).toContain('shop is already here.')
    expect(listProjects(ours).find(p => p.name === 'Blog')?.repoUrl).toBe('https://github.com/acme/blog')
    expect((await importFromCompetitorProvider({ provider: 'vercel', apiToken: 't' }, ctx(ours), remote)).importedProjects).toBe(0)
  })

  test('keeps a server\'s real address, and leaves out one that has none', async () => {
    const res = await importFromCompetitorProvider({ provider: 'forge', apiToken: 't' }, ctx(ours), answering({ servers: [{ id: 1, name: 'web-1', provider: 'hetzner', region: 'fsn1', size: 'cax21', ip_address: '203.0.113.9' }, { id: 2, name: 'web-2' }] }))
    expect(res.importedServers).toBe(1)
    expect(listServers(ours).map(s => s.ipv4)).toEqual(['203.0.113.9'])
    expect(res.warnings.join()).toContain('web-2')
  })

  test('says so when the provider refuses', async () => {
    const res = await importFromCompetitorProvider({ provider: 'cloud', apiToken: 'bad' }, ctx(ours), answering({}, 401))
    expect(res).toMatchObject({ ok: false, items: [] })
    expect(res.warnings[0]).toContain('401')
  })
})
