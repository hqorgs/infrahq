/**
 * A Forge-compatible client for InfraHQ.
 *
 *   const forge = new Forge(token, { baseUrl: 'https://infrahq.example/api/forge' })
 *   for await (const server of (await forge.servers('acme')).lazy())
 *     console.log(server.name)
 *
 * Method names, arguments and results follow Laravel's Forge SDK
 * (laravel/forge-sdk), so its documentation doubles as this client's. Point
 * `baseUrl` at https://forge.laravel.com/api and it talks to Forge itself.
 */
import type { Database, DatabaseUser, Server } from './resources'
import { ForgeActions } from './methods'
import * as R from './resources'

export { buildQuery, CursorPaginator, DEFAULT_BASE_URL, FailedActionException, ForbiddenException, LogKey, NotFoundException, RateLimitExceededException, Resource, TimeoutException, ValidationException } from './client'
export type { ForgeFetch, ForgeOptions, ResourceClass } from './client'
export * from './resources'

export class Forge extends ForgeActions {
  /** Create a server and, unless `wait` is false, return once it is ready. */
  async createServer(organizationSlug: string, data: Record<string, any>, wait = true): Promise<Server> {
    const server = (await this.post(`orgs/${organizationSlug}/servers`, data))?.data ?? {}
    if (!wait)
      return this.newResource(R.Server, server, organizationSlug)
    return this.retry(this.getTimeout(), async () => {
      const created = await this.server(organizationSlug, server.id)
      return created.isReady ? created : null
    })
  }

  /** Create a database and, unless `wait` is false, return once it is installed. */
  async createDatabase(organizationSlug: string, serverId: number, data: Record<string, any>, wait = true): Promise<Database> {
    const database = (await this.post(`orgs/${organizationSlug}/servers/${serverId}/database/schemas`, data))?.data ?? {}
    if (!wait)
      return this.newResource(R.Database, database, organizationSlug, serverId)
    return this.retry(this.getTimeout(), async () => {
      const created = await this.database(organizationSlug, serverId, Number(database.id))
      return created.status === 'installed' ? created : null
    })
  }

  /** Create a database user and, unless `wait` is false, return once it is installed. */
  async createDatabaseUser(organizationSlug: string, serverId: number, data: Record<string, any>, wait = true): Promise<DatabaseUser> {
    const user = (await this.post(`orgs/${organizationSlug}/servers/${serverId}/database/users`, data))?.data ?? {}
    if (!wait)
      return this.newResource(R.DatabaseUser, user, organizationSlug, serverId)
    return this.retry(this.getTimeout(), async () => {
      const created = await this.databaseUser(organizationSlug, serverId, Number(user.id))
      return created.status === 'installed' ? created : null
    })
  }
}
