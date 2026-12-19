/**
 * The handler table for the Forge-compatible API.
 *
 * Handlers register against a route written the way the Forge docs group
 * things, with three abbreviations so a route fits on a line:
 *
 *   @  /orgs/{organization}
 *   $  /servers/{server}
 *   %  /sites/{site}
 *
 * `on('GET @$/monitors', ...)` is the handler for
 * `GET /orgs/{organization}/servers/{server}/monitors`.
 */
import type { ForgeOperation } from './contract'
import type { ForgeHandler } from './engine'

const handlers = new Map<string, ForgeHandler>()

export function expandRoute(short: string): string {
  return short
    .replace('@', '/orgs/{organization}')
    .replace('$', '/servers/{server}')
    .replace('%', '/sites/{site}')
}

export function on(route: string, handler: ForgeHandler): void {
  const space = route.indexOf(' ')
  const key = `${route.slice(0, space)} ${expandRoute(route.slice(space + 1))}`
  if (handlers.has(key))
    throw new Error(`Forge handler registered twice: ${key}`)
  handlers.set(key, handler)
}

export function handlerFor(op: ForgeOperation): ForgeHandler | undefined {
  return handlers.get(`${op.m} ${op.p}`)
}

/** Every registered route, for the test that checks none is a typo. */
export function registeredRoutes(): string[] {
  return [...handlers.keys()]
}
