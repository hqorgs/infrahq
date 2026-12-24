/**
 * Harness for the Vapor, Cloud, Envoyer, Vercel and Netlify compatible APIs.
 *
 * Requests carry real API tokens through the real router, so a test meets the
 * same authentication, permissions and response shapes as a vendor's client.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { route } from '@stacksjs/router'
import { generateOpaqueToken, hashApiToken } from '../app/Support/crypto'
import { insertApiToken, resetStateStoreForTests } from '../app/Support/state-store'

const HOST = 'http://127.0.0.1:3570'
let mounted: Promise<void> | undefined
let dir = ''

export async function bootCompatApi(name: string): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), `infrahq-compat-${name}-`))
  process.env.INFRAHQ_STATE_DB = join(dir, 'state.sqlite')
  process.env.APP_ENV = 'test'
  process.env.APP_KEY = 'compat-api-test-key-0123456789abcdef'
  delete process.env.INFRAHQ_REQUIRE_AUTH
  resetStateStoreForTests()
  mounted ??= (async () => {
    // Same prefixes as app/Routes.ts and the live HTTP test, which may have mounted them already.
    await route.group({ prefix: '/api/vapor' }, async () => void await import('../routes/vapor'))
    await route.group({ prefix: '/api/cloud' }, async () => void await import('../routes/cloud'))
    await route.group({ prefix: '/api/envoyer' }, async () => void await import('../routes/envoyer'))
    await route.group({ prefix: '/api' }, async () => void await import('../routes/vercel-netlify'))
  })()
  await mounted
}

export function shutdownCompatApi(): void {
  resetStateStoreForTests()
  if (dir)
    rmSync(dir, { recursive: true, force: true })
}

export interface TokenOptions {
  role?: string
  scopes?: string[]
  allowedProjects?: string[]
  allowedCidrs?: string[]
  expiresAt?: string
}

/** An API token of a team, stored the way the dashboard stores one. */
export function tokenFor(teamId: string, options: TokenOptions = {}): string {
  const token = generateOpaqueToken('ihq')
  insertApiToken({
    id: `tok-${Math.random().toString(36).slice(2, 12)}`,
    teamId,
    label: `${teamId}-${options.role ?? 'owner'}`,
    tokenHash: hashApiToken(token),
    role: options.role ?? 'owner',
    scopes: options.scopes ?? ['*'],
    allowedProjects: options.allowedProjects,
    allowedCidrs: options.allowedCidrs,
    expiresAt: options.expiresAt,
    createdAt: new Date().toISOString(),
  })
  return token
}

export interface CompatResponse { status: number, text: string, json: any }

export async function call(token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<CompatResponse> {
  const request = new Request(`${HOST}${path}`, {
    method,
    headers: { 'authorization': `Bearer ${token}`, 'accept': 'application/json', 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const response = await (route as unknown as { handleRequest: (request: Request) => Promise<Response> }).handleRequest(request)
  const text = await response.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  }
  catch {}
  return { status: response.status, text, json }
}
