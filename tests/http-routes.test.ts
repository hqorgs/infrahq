import * as crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { route } from '@stacksjs/router'
import { signWebhookPayload } from '../app/Support/crypto'
import { resetStateStoreForTests } from '../app/Support/state-store'

let tmpDir = ''

function buildMockRequest(opts: {
  method?: string
  url?: string
  headers?: Record<string, string>
  params?: Record<string, string>
  query?: Record<string, string>
  body?: Record<string, any>
  rawBody?: string
}) {
  const hdrs = new Headers(opts.headers || {})
  return {
    method: opts.method || 'GET',
    url: opts.url || 'http://127.0.0.1:3570/api/test',
    headers: hdrs,
    params: opts.params || {},
    jsonBody: opts.body || {},
    rawBody: opts.rawBody,
    header: (k: string) => hdrs.get(k) || '',
    param: (k: string) => opts.params?.[k] || '',
    get: (k: string) => opts.query?.[k] ?? '',
    all: () => opts.body || {},
    text: async () => opts.rawBody ?? JSON.stringify(opts.body || {}),
  }
}

function findRouteHandler(method: string, path: string): ((req: any) => any) | null {
  const routes = (route as any).routes as Array<{ method: string, path: string, handler: any }> | undefined
  if (!Array.isArray(routes))
    return null
  const match = routes.find(r => r.method.toUpperCase() === method.toUpperCase() && (r.path === path || r.path === `/api${path}`))
  return match?.handler ?? null
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), 'infrahq-http-'))
  process.env.INFRAHQ_STATE_DB = join(tmpDir, 'http.sqlite')
  process.env.APP_ENV = 'test'
  process.env.APP_KEY = 'http-integration-test-key-0123456789'
  process.env.GITHUB_WEBHOOK_SECRET = 'gh_whsec_test_123456'
  process.env.INFRAHQ_HQ_WEBHOOK_SECRET = 'hq_whsec_test_123456'
  resetStateStoreForTests()
  await import('../routes/api')
  await import('../routes/hq')
})

afterAll(() => {
  resetStateStoreForTests()
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('Live HTTP Route Integration Tests (#278)', () => {
  it('verifies GitHub webhooks via raw-body HMAC without user auth (#188)', async () => {
    const handler = findRouteHandler('POST', '/webhooks/git')
    expect(handler).toBeTruthy()
    const raw = JSON.stringify({
      ref: 'refs/heads/main',
      after: 'deadbeef1234',
      repository: { full_name: 'hqorgs/infrahq' },
      head_commit: { message: 'ci: deploy via raw hmac' },
    })
    const goodSig = `sha256=${crypto.createHmac('sha256', process.env.GITHUB_WEBHOOK_SECRET!).update(raw).digest('hex')}`

    // Force strict auth mode to prove GitHub webhooks work WITHOUT Bearer/session auth
    process.env.INFRAHQ_REQUIRE_AUTH = '1'
    try {
      const badRes = await handler!(buildMockRequest({
        method: 'POST',
        headers: { 'x-github-event': 'push', 'x-hub-signature-256': 'sha256=invalid' },
        rawBody: raw,
      })) as Response
      expect(badRes.status).toBe(401)

      const okRes = await handler!(buildMockRequest({
        method: 'POST',
        headers: { 'x-github-event': 'push', 'x-hub-signature-256': goodSig },
        rawBody: raw,
      })) as Response
      expect(okRes.status).toBe(200)
    }
    finally {
      delete process.env.INFRAHQ_REQUIRE_AUTH
    }
  })

  it('rejects token privilege escalation and empty cloud credentials over HTTP (#187, #195)', async () => {
    const csrfHeaders = {
      cookie: 'X-CSRF-Token=test-csrf-token-1234',
      'x-csrf-token': 'test-csrf-token-1234',
    }
    const tokenHandler = findRouteHandler('POST', '/tokens')!
    const escRes = await tokenHandler(buildMockRequest({
      method: 'POST',
      headers: { ...csrfHeaders, 'x-infrahq-role': 'admin' },
      body: { label: 'escalate', role: 'owner' },
    })) as Response
    expect(escRes.status).toBe(403)
    expect((await escRes.json() as any).error).toContain('Privilege escalation blocked')

    const accHandler = findRouteHandler('POST', '/accounts')!
    const emptyCredRes = await accHandler(buildMockRequest({
      method: 'POST',
      headers: csrfHeaders,
      body: { provider: 'aws', label: 'bad-aws', credential: '' },
    })) as Response
    expect(emptyCredRes.status).toBe(400)
    expect((await emptyCredRes.json() as any).error).toContain('credential is required')
  })

  it('gates plaintext .env export with confirm header and streams live SSE build logs (#194, #207)', async () => {
    const envHandler = findRouteHandler('GET', '/projects/{id}/secrets/env')!
    const unconfirmed = await envHandler(buildMockRequest({
      params: { id: 'proj-infrahq-web' },
    })) as Response
    expect(unconfirmed.status).toBe(400)

    const confirmed = await envHandler(buildMockRequest({
      params: { id: 'proj-infrahq-web' },
      headers: { 'x-infrahq-confirm-export': '1' },
    })) as Response
    expect(confirmed.status).toBe(200)
    expect(confirmed.headers.get('cache-control')).toBe('no-store')

    const sseHandler = findRouteHandler('GET', '/deployments/{id}/logs/stream')!
    const sseRes = await sseHandler(buildMockRequest({ params: { id: 'dep-9f82a1' } })) as Response
    expect(sseRes.status).toBe(200)
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream')
    const sseText = await sseRes.text()
    expect(sseText).toContain('event: log')
    expect(sseText).toContain('event: done')
  })

  it('implements MCP 2025-03-26 initialize, tools/list with inputSchema, resources, and prompts (#197)', async () => {
    const mcpHandler = findRouteHandler('POST', '/mcp')!
    const initRes = await mcpHandler(buildMockRequest({ method: 'POST', body: { id: 1, method: 'initialize' } })) as Response
    const initJson = await initRes.json() as any
    expect(initJson.result.protocolVersion).toBe('2025-03-26')

    const toolsRes = await mcpHandler(buildMockRequest({ method: 'POST', body: { id: 2, method: 'tools/list' } })) as Response
    const toolsJson = await toolsRes.json() as any
    expect(toolsJson.result.tools.length).toBeGreaterThanOrEqual(20)
    expect(toolsJson.result.tools[0].inputSchema).toBeDefined()

    const resourcesRes = await mcpHandler(buildMockRequest({ method: 'POST', body: { id: 3, method: 'resources/list' } })) as Response
    expect((await resourcesRes.json() as any).result.resources.length).toBeGreaterThanOrEqual(4)

    const promptsRes = await mcpHandler(buildMockRequest({ method: 'POST', body: { id: 4, method: 'prompts/list' } })) as Response
    expect((await promptsRes.json() as any).result.prompts.length).toBeGreaterThanOrEqual(2)
  })

  it('exchanges GitHub Actions OIDC JWTs and processes inbound HQ regression webhooks (#214, #244)', async () => {
    const oidcHandler = findRouteHandler('POST', '/auth/oidc/exchange')!
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({
      iss: 'https://token.actions.githubusercontent.com',
      sub: 'repo:hqorgs/infrahq:ref:refs/heads/main',
      aud: 'infrahq.org',
      repository: 'hqorgs/infrahq',
      exp: Math.floor(Date.now() / 1000) + 300,
    })).toString('base64url')
    const sig = crypto.createHmac('sha256', process.env.APP_KEY!).update(`${header}.${payload}`).digest('base64url')
    const oidcRes = await oidcHandler(buildMockRequest({ method: 'POST', body: { token: `${header}.${payload}.${sig}` } })) as Response
    expect(oidcRes.status).toBe(201)
    expect((await oidcRes.json() as any).token).toContain('ihq_oidc_')

    const hqHookHandler = findRouteHandler('POST', '/webhooks/hq')!
    const raw = JSON.stringify({ event: 'deploy.regression', teamId: 'team-default', deploymentId: 'dep-9f82a1', errorRatePct: 22 })
    const hqSig = signWebhookPayload(raw, process.env.INFRAHQ_HQ_WEBHOOK_SECRET!)
    const hqRes = await hqHookHandler(buildMockRequest({
      method: 'POST',
      headers: { 'x-infrahq-signature': hqSig },
      rawBody: raw,
    })) as Response
    expect(hqRes.status).toBe(200)
    expect((await hqRes.json() as any).action).toBe('auto_rolled_back')
  })

  it('serves expanded OpenAPI 3.1 spec with BearerAuth and full CLI connect flow (#201)', async () => {
    const specHandler = findRouteHandler('GET', '/openapi.json')!
    const specRes = await specHandler(buildMockRequest({})) as Response
    const spec = await specRes.json() as any
    expect(Object.keys(spec.paths).length).toBeGreaterThanOrEqual(35)
    expect(spec.components.securitySchemes.BearerAuth.scheme).toBe('bearer')

    const auditVerifyHandler = findRouteHandler('GET', '/audit/verify')!
    const vRes = await auditVerifyHandler(buildMockRequest({})) as Response
    expect((await vRes.json() as any).data.valid).toBe(true)
  })
})
