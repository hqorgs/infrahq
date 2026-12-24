import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { route } from '@stacksjs/router'
import { resetStateStoreForTests } from '../../app/Support/state-store'

const NAMES = ['INFRAHQ_STATE_DB', 'APP_ENV', 'APP_KEY', 'INFRAHQ_REQUIRE_AUTH']
const saved: Record<string, string | undefined> = {}
const CSRF = 'a1b2'.repeat(16)

async function call(method: string, path: string, body: unknown = {}) {
  const res = await (route as unknown as { handleRequest: (request: Request) => Promise<Response> }).handleRequest(new Request(`http://127.0.0.1:3571${path}`, {
    method,
    headers: { 'accept': 'application/json', 'content-type': 'application/json', 'cookie': `X-CSRF-Token=${CSRF}`, 'x-csrf-token': CSRF },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  }))
  return { status: res.status, body: await res.json().catch(() => null) as any }
}

beforeAll(async () => {
  for (const name of NAMES)
    saved[name] = process.env[name]
  delete process.env.INFRAHQ_REQUIRE_AUTH
  Object.assign(process.env, { INFRAHQ_STATE_DB: ':memory:', APP_ENV: 'test', APP_KEY: 'real-input-test-key-0123456789abcd' })
  resetStateStoreForTests()
  // Another test file may have loaded these under a prefix of its own, and a
  // module registers its routes once, so this file loads its own copies.
  const load = (file: string) => import(`../../routes/${file}?real-input`)
  await route.group({ prefix: '/api/vapor' }, () => load('vapor'))
  await route.group({ prefix: '/api' }, () => load('platform'))
  await route.group({ prefix: '/api' }, () => load('api/public'))
  await load('round4')
  await load('round10')
})

afterAll(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined)
      delete process.env[name]
    else
      process.env[name] = value
  }
  resetStateStoreForTests()
})

describe('answers that depend on what is sent', () => {
  it('ask for it when it is missing', async () => {
    const source = await Bun.file('routes/round10.ts').text()
    // Every handler that names what it needs, so a new one is covered as well.
    const paths = source.split(/^(?=route\.)/m)
      .filter(block => block.startsWith('route.post(') && block.includes('missingInput('))
      .map(block => /'([^']+)'/.exec(block)![1]!)
    expect(paths.length).toBeGreaterThan(10)
    for (const path of paths) {
      const { status, body } = await call('POST', path)
      expect({ path, status, says: typeof body?.message }).toEqual({ path, status: 422, says: 'string' })
    }
  })

  it('refuse an environment that does not exist', async () => {
    const source = await Bun.file('routes/round10.ts').text()
    const path = /route\.post\('([^']*staging-sleep[^']*)'/.exec(source)![1]!
    expect((await call('POST', path, { environmentId: 'env-nowhere' })).status).toBe(404)
  })

  it('say what is missing from the sign-in settings', async () => {
    const good = { issuerUrl: 'https://login.example.com', clientId: 'infrahq', clientSecret: 'shh', domain: 'example.com' }
    for (const [field, value] of [['issuerUrl', 'http://10.0.0.1'], ['clientId', ''], ['clientSecret', ''], ['domain', 'not a domain'], ['groupRoleMap', { sre: 'owner' }], ['protocol', 'saml2']] as const) {
      const { status, body } = await call('PUT', '/api/enterprise/sso', { ...good, [field]: value })
      expect({ field, status, named: Object.keys(body.errors ?? {}) }).toEqual({ field, status: 422, named: [field] })
    }
    const { status, body } = await call('PUT', '/api/enterprise/sso', good)
    expect({ status, ready: body.sso?.ready, says: JSON.stringify(body).includes('shh') }).toEqual({ status: 200, ready: false, says: false })
  })
})

describe('things InfraHQ only writes down', () => {
  it('say so for GPU machines and tunnels', async () => {
    const gpu = await call('POST', '/api/gpu', { name: 'inference-1', provider: 'hetzner', runtime: 'vllm' })
    expect(gpu.body).toMatchObject({ ok: true, simulated: true })
    expect(gpu.body.data ?? gpu.body.node).toMatchObject({ status: 'stopped', tokensPerSec: 0 })
    expect((await call('POST', '/api/tunnels', { localPort: 3000 })).body).toMatchObject({ simulated: true, note: expect.stringContaining('nothing answers') })
  })

  it('need a project and a domain that are yours', async () => {
    for (const [path, body] of [
      ['/api/hq/provision', { service: 'bughq' }],
      ['/api/hq/provision-stack', {}],
      ['/api/hq/rotate', { service: 'bughq' }],
      ['/api/shadow-traffic/preview', {}],
      ['/api/stacks/provision', { framework: 'laravel' }],
    ] as const) {
      const { status, body: answer } = await call('POST', path, body)
      expect({ path, status, error: typeof answer?.error }).toEqual({ path, status: 422, error: 'string' })
    }
  })

  it('do not claim that failed Vapor jobs were retried', async () => {
    const source = await Bun.file('routes/vapor.ts').text()
    const path = /'([^']*retry-failed[^']*)'/.exec(source)![1]!.replace(/\{[^}]+\}/g, 'x')
    const { status, body } = await call('POST', `/api/vapor${path}`)
    expect([404, 409]).toContain(status)
    expect(body?.retried).toBeUndefined()
  })
})

describe('addresses that answered anyone', () => {
  it('are gone', async () => {
    for (const [method, path] of [['GET', '/api/export/github-action.yml'], ['POST', '/api/chatops/approval-card']] as const)
      expect((await call(method, path)).status).toBe(404)
  })
})
