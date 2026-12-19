/**
 * The Forge SDK tests the generator cannot translate (they pass closures),
 * ported by hand, and the client run against the real API: the same calls a
 * Forge SDK user makes, answered by InfraHQ.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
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
