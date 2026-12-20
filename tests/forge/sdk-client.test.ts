/**
 * The Forge SDK tests the generator cannot translate (they pass closures),
 * ported by hand, and the client run against the real API: the same calls a
 * Forge SDK user makes, answered by InfraHQ.
 */
import type { ForgeFetch } from '../../packages/sdk/src/forge'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { InfraHqClient, verifyStandardWebhookV2Signature } from '../../packages/sdk/src/index'
import { CursorPaginator, Forge, LogKey, NotFoundException, Server, Site, TimeoutException, ValidationException } from '../../packages/sdk/src/forge'
import { BASE, bootForgeApi, forge as send, ORG, shutdownForgeApi, TOKEN } from './harness'

describe('forge-sdk retry (ported by hand)', () => {
  const outputOf = async (result: unknown): Promise<unknown> => {
    try {
      await new Forge().retry(0, () => result, 0)
    }
    catch (error) {
      expect(error).toBeInstanceOf(TimeoutException)
      return (error as TimeoutException).output()
    }
    throw new Error('retry() did not time out')
  }

  it('retry handles false result from closure', async () => expect(await outputOf(false)).toEqual([]))
  it('retry handles null result from closure', async () => expect(await outputOf(null)).toEqual([]))
  it('retry handles falsey string result from closure', async () => expect(await outputOf('')).toEqual(['']))
  it('retry handles falsey number result from closure', async () => expect(await outputOf(0)).toEqual([0]))
  it('retry handles falsey array result from closure', async () => expect(await outputOf([])).toEqual([]))

  it('returns the first truthy result', async () => {
    let calls = 0
    expect(await new Forge().retry(1, () => ++calls === 3 ? 'ready' : null, 0)).toBe('ready')
  })
})

describe('the Forge client against the InfraHQ API', () => {
  let forge: Forge

  beforeAll(async () => {
    await bootForgeApi('sdk-client')
    // Requests go through the router in-process, exactly as the server would hand them over.
    forge = new Forge(TOKEN, {
      baseUrl: BASE,
      fetch: async (url, init) => {
        const response = await send(init.method, url.slice(BASE.length), init.body ? JSON.parse(init.body) : undefined, init.headers)
        return new Response(response.status === 204 ? null : response.text, { status: response.status, headers: response.headers })
      },
    })
  })

  afterAll(shutdownForgeApi)

  it('walks from the user to a deployed site', async () => {
    const user = await forge.user()
    expect(user.email).toBe('forge-tests@infrahq.test')
    const organizations = await forge.organizations()
    expect(organizations.items().map(organization => organization.slug)).toEqual([ORG])

    const server = await forge.createServer(ORG, { name: 'sdk-web', provider: 'hetzner', type: 'app', ubuntu_version: '24.04', php_version: 'php84', database_type: 'mysql84', tags: ['sdk'] })
    expect(server).toBeInstanceOf(Server)
    expect(server.id).toBeNumber()
    expect(server.isReady).toBe(true)
    expect(server.organizationSlug).toBe(ORG)

    const site = await forge.createSite(ORG, server.id!, { type: 'laravel', name: 'sdk.example.com' })
    expect(site).toBeInstanceOf(Site)
    expect(site.serverId).toBe(server.id)

    await forge.updateSiteEnvironment(ORG, server.id!, site.id!, 'APP_ENV=production\n')
    expect(await forge.siteEnvironment(ORG, server.id!, site.id!)).toBe('APP_ENV=production\n')

    const deployment = await forge.createDeployment(ORG, server.id!, site.id!)
    expect(deployment.status).toBe('finished')
    expect(await forge.deploymentLog(ORG, server.id!, site.id!, deployment.id!)).toContain('sdk.example.com')
    const latest = await forge.deployments(ORG, server.id!, site.id!, { sort: '-created_at', page: { size: 1 } })
    expect(latest.items()[0]!.id).toBe(deployment.id)

    await forge.createCommand(ORG, server.id!, site.id!, { command: 'php artisan about' })
    const command = (await forge.commands(ORG, server.id!, site.id!)).items()[0]!
    expect(command.status).toBe('finished')
    expect(await forge.commandOutput(ORG, server.id!, site.id!, command.id!)).toContain('php artisan about')
    expect(await forge.serverLog(ORG, server.id!, LogKey.NginxError)).toBeString()
  })

  it('resolves included resources', async () => {
    const servers = await forge.servers(ORG, { include: 'tags', filter: { name: 'sdk-web' } })
    expect(servers.items()[0]!.included('tags').map(tag => tag.attributes.name)).toEqual(['sdk'])
  })

  it('pages through a collection lazily', async () => {
    for (const name of ['sdk-a', 'sdk-b', 'sdk-c'])
      await forge.createServer(ORG, { name, provider: 'hetzner', type: 'app', ubuntu_version: '24.04' })
    const first = await forge.servers(ORG, { page: { size: 2 }, sort: 'name', filter: { name: 'sdk-' } })
    expect(first).toBeInstanceOf(CursorPaginator)
    expect(first.count()).toBe(2)
    expect(first.perPage()).toBe(2)
    expect(first.hasMorePages()).toBe(true)
    const names: string[] = []
    for await (const server of first.lazy())
      names.push(server.name!)
    expect(names).toEqual(['sdk-a', 'sdk-b', 'sdk-c', 'sdk-web'])
  })

  it('raises the SDK exceptions', async () => {
    expect(forge.server(ORG, 999_999)).rejects.toBeInstanceOf(NotFoundException)
    try {
      await forge.createServer(ORG, { name: 'incomplete' })
      throw new Error('expected a validation error')
    }
    catch (error) {
      expect(error).toBeInstanceOf(ValidationException)
      expect((error as ValidationException).errors().errors.provider).toEqual(['The provider field is required.'])
    }
  })
})

describe('the SDK, where it does more than Laravel\'s', () => {
  const answer = (status: number, body: string, headers: Record<string, string> = {}): ForgeFetch => async () => new Response(status === 204 ? null : body, { status, headers })

  it('keeps the token out of anything that is serialised or logged', async () => {
    const client = new Forge('secret-token-123', answer(200, JSON.stringify({ data: { id: '7', type: 'servers', attributes: { name: 'web-1' } } })))
    const server = await client.server('acme', 7)
    expect(server.name).toBe('web-1')
    for (const text of [JSON.stringify(server), JSON.stringify(client), Bun.inspect(server), Bun.inspect(client), JSON.stringify(new InfraHqClient({ apiKey: 'secret-token-123' }))])
      expect(text).not.toContain('secret-token-123')
  })

  it('says where a redirect points instead of following it without the token', async () => {
    const client = new Forge('t', answer(301, '', { location: 'https://infra.example.com/api/forge/orgs' }))
    const error = await client.organizations().then(() => null, (reason: unknown) => reason) as Error & { status?: number }
    expect(error.message).toBe('The API answered with a redirect to https://infra.example.com/api/forge/orgs. Use that address as the base URL.')
    expect(error.status).toBe(301)
  })

  it('puts the status and body on every error it throws', async () => {
    const failed = async (status: number, body: string): Promise<Error & { status?: number, body?: string }> =>
      new Forge('t', answer(status, body)).organizations().then(() => { throw new Error('no error') }, (reason: any) => reason)
    expect(await failed(404, '{"message":"Not Found."}')).toBeInstanceOf(NotFoundException)
    expect((await failed(404, '')).status).toBe(404)
    expect((await failed(403, 'no')).status).toBe(403)
    const gateway = await failed(502, '<html>Bad Gateway</html>')
    expect(gateway.status).toBe(502)
    expect(gateway.body).toBe('<html>Bad Gateway</html>')
    expect((await failed(500, '')).message).toBe('The request failed with status 500.')
  })

  it('reports a plain client\'s failure by its status, JSON or not', async () => {
    const client = new InfraHqClient({ apiKey: 't', fetchImpl: (async () => new Response('<html>Bad Gateway</html>', { status: 502 })) as unknown as typeof fetch })
    const error = await client.getOverview().then(() => null, (reason: unknown) => reason) as Error & { status?: number }
    expect(error.message).toBe('InfraHQ HTTP 502')
    expect(error.status).toBe(502)
    const empty = new InfraHqClient({ apiKey: 't', fetchImpl: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch })
    expect(await empty.getOverview()).toBe('')
  })

  it('answers false for a signature with a character outside ASCII, rather than throwing', () => {
    const now = 1_800_000_000
    const valid = { rawBody: '{}', webhookId: 'msg_1', webhookTimestamp: String(now), secret: 'whsec', nowSec: now }
    const right = createHmac('sha256', 'whsec').update(`msg_1.${now}.{}`).digest('base64')
    expect(verifyStandardWebhookV2Signature({ ...valid, webhookSignature: `v1,${right}` })).toBe(true)
    // As many characters as the right one, and more bytes.
    expect(verifyStandardWebhookV2Signature({ ...valid, webhookSignature: `v1,é${right.slice(1)}` })).toBe(false)
  })
})
