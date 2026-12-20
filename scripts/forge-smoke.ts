/**
 * Boots the app the way the server does (the registry in app/Routes.ts,
 * loaded by the router), serves it on a real port with authentication
 * required, and then uses it from outside: over HTTP, and with the `forge`
 * binary as a separate process. Exits 0 when everything answered as it should.
 *
 *   bun scripts/forge-smoke.ts
 *
 * The other Forge tests mount `routes/forge.ts` themselves and call the
 * router in process, so they cannot notice the registry entry going missing,
 * the prefix changing, or the binary failing to start. This can.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const tmp = mkdtempSync(join(tmpdir(), 'forge-smoke-'))
process.env.INFRAHQ_STATE_DB = join(tmp, 'state.sqlite')
process.env.APP_ENV = 'test'
// As in production: a request without a token is turned away.
process.env.INFRAHQ_REQUIRE_AUTH = '1'
process.env.APP_KEY ||= 'base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='

const failures: string[] = []
function check(what: string, ok: boolean, got?: unknown): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)?.slice(0, 300)}`}`)
  if (!ok)
    failures.push(what)
}
const giveUp = setTimeout(() => {
  console.log('FAIL timed out')
  process.exit(2)
}, 90_000)

const { appRouteRegistry, loadRoutes, route } = await import('@stacksjs/router')
const registry = await appRouteRegistry() as Record<string, unknown>
check('app/Routes.ts mounts routes/forge.ts at api/forge', JSON.stringify(registry.forge) === '{"path":"forge","prefix":"api/forge"}', registry.forge)
await loadRoutes(registry as never)

const { generateOpaqueToken, hashApiToken } = await import('../app/Support/crypto')
const { insertApiToken } = await import('../app/Support/state-store')
const token = generateOpaqueToken('ihq')
insertApiToken({ id: 'tok-smoke', teamId: 'team-default', label: 'smoke@infrahq.test', tokenHash: hashApiToken(token), role: 'owner', scopes: ['*'], createdAt: new Date().toISOString() })

const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (request: Request) => route.handleRequest(request) })
const origin = `http://127.0.0.1:${server.port}`
const base = `${origin}/api/forge`

async function call(method: string, path: string, body?: unknown, bearer: string | null = token): Promise<{ status: number, type: string, json: any }> {
  const response = await fetch(base + path, {
    method,
    headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  }
  catch {
    json = text
  }
  return { status: response.status, type: response.headers.get('content-type') ?? '', json }
}

// --- Over HTTP ---------------------------------------------------------------
const anonymous = await call('GET', '/user', undefined, null)
check('no token is a 401', anonymous.status === 401 && anonymous.json?.message === 'Unauthenticated.', anonymous)
const wrong = await call('GET', '/user', undefined, 'ihq_not-a-token')
check('a bad token is a 401', wrong.status === 401, wrong)
const unsafe = await call('POST', '/orgs/stacks-hq/servers', { name: 'x' }, null)
check('a write without a token changes nothing', unsafe.status === 401 || unsafe.status === 403, unsafe)

const me = await call('GET', '/user')
check('GET /user', me.status === 200 && me.type.includes('application/vnd.api+json') && me.json?.data?.type === 'users', me)
const orgs = await call('GET', '/orgs')
const org = orgs.json?.data?.[0]?.attributes?.slug
check('GET /orgs', orgs.status === 200 && typeof org === 'string', orgs)
const other = await call('GET', '/orgs/someone-else/servers')
check('another organization is a 404', other.status === 404 && typeof other.json?.message === 'string', other)
const invalid = await call('POST', `/orgs/${org}/servers`, { name: 'x' })
check('an invalid body is a 422 with errors', invalid.status === 422 && Array.isArray(invalid.json?.errors?.provider), invalid)
const made = await call('POST', `/orgs/${org}/servers`, { name: 'smoke-web', provider: 'hetzner', type: 'app', ubuntu_version: '24.04', php_version: 'php84', database_type: 'mysql84' })
const serverId = made.json?.data?.id
check('POST server', made.status === 202 && made.json?.data?.type === 'servers', made)
const site = await call('POST', `/orgs/${org}/servers/${serverId}/sites`, { type: 'laravel', name: 'smoke.example.com', php_version: 'php84' })
const siteId = site.json?.data?.id
check('POST site', site.status === 202 && site.json?.data?.type === 'sites', site)
const page = await call('GET', `/orgs/${org}/servers?page[size]=1`)
check('lists page by cursor', page.status === 200 && page.json?.data?.length === 1 && typeof page.json?.meta?.next_cursor === 'string', page)
// The API as it was before organizations, served from the same records.
const legacy = await call('GET', '/v1/servers')
check('v1 lists the same server, flat and keyed by name', legacy.status === 200 && legacy.type.includes('application/json') && legacy.json?.servers?.some((row: any) => row.id === Number(serverId) && row.name === 'smoke-web'), legacy)
const legacySites = await call('GET', `/v1/servers/${serverId}/sites`)
check('v1 lists the same site', legacySites.status === 200 && legacySites.json?.sites?.[0]?.id === Number(siteId), legacySites)
const legacyAnonymous = await call('GET', '/v1/servers', undefined, null)
check('v1 without a token is a 401', legacyAnonymous.status === 401, legacyAnonymous)
const health = await fetch(`${origin}/api/health`)
check('the rest of the app is still served', health.status === 200, health.status)

// --- With the binary -----------------------------------------------------------
const home = join(tmp, 'cli-home')
async function forge(...args: string[]): Promise<{ code: number, out: string }> {
  const child = Bun.spawn([process.execPath, join(ROOT, 'packages/forge-cli/src/cli.ts'), ...args], {
    // No FORGE_API_TOKEN or FORGE_API_BASE: the binary has to use what `login` saved.
    env: { PATH: process.env.PATH ?? '', HOME: tmp, FORGE_CLI_HOME: home, NO_COLOR: '1' },
    cwd: tmp,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { code, out: out + err }
}
async function expectForge(args: string[], code: number, text: string): Promise<void> {
  const result = await forge(...args)
  check(`forge ${args[0]}`, result.code === code && result.out.includes(text), result)
}

await expectForge(['organization:list'], 1, 'Please authenticate using the \'login\' command before proceeding.')
await expectForge(['login', '--token', token, '--url', origin], 0, 'Authenticated successfully as smoke@infrahq.test')
await expectForge(['organization:current'], 0, `(${org})`)
await expectForge(['server:switch', 'smoke-web'], 0, 'Current server context changed successfully to smoke-web')
await expectForge(['server:list'], 0, 'smoke-web')
await expectForge(['site:list'], 0, 'smoke.example.com')
await expectForge(['deploy', 'smoke.example.com', '--interval', '0'], 0, 'Site deployed successfully.')
await expectForge(['deploy:logs', 'smoke.example.com'], 0, '▕')
await expectForge(['env:pull', 'smoke.example.com'], 0, `Environment variables written to .env.forge.${siteId}`)
check('env:pull wrote the file', (() => {
  try {
    return typeof readFileSync(join(tmp, `.env.forge.${siteId}`), 'utf8') === 'string'
  }
  catch {
    return false
  }
})())
await expectForge(['background-process:list'], 0, '')
await expectForge(['nope'], 1, 'Command "nope" is not defined.')
await expectForge(['logout'], 0, 'Logged out successfully')
await expectForge(['organization:list'], 1, 'Please authenticate')

clearTimeout(giveUp)
server.stop(true)
rmSync(tmp, { recursive: true, force: true })
console.log(failures.length ? `\n${failures.length} failed` : '\nall good')
process.exit(failures.length ? 1 : 0)
