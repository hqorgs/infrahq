/**
 * The Laravel Forge compatible API.
 *
 * `forgeRoutes()` pairs every operation in the Forge contract with its
 * handler, bound and ready for the router. An operation without a handler is
 * a bug, not a 404 waiting to happen, so it fails here, at boot.
 */
import type { ForgeOperation } from './contract'
import { forgeOperations } from './contract'
import { bindOperation } from './engine'
import { handlerFor } from './registry'
import './handlers'

export interface ForgeRoute {
  op: ForgeOperation
  /** Path for the router, relative to the API root. */
  path: string
  handle: (request: any) => Promise<Response>
}

let routes: ForgeRoute[] | undefined

export function forgeRoutes(): ForgeRoute[] {
  if (routes)
    return routes
  const missing: string[] = []
  const bound: ForgeRoute[] = []
  for (const op of forgeOperations) {
    const handler = handlerFor(op)
    if (!handler) {
      missing.push(`${op.m} ${op.p}`)
      continue
    }
    bound.push({ op, path: op.p, handle: bindOperation(op, handler) })
  }
  if (missing.length)
    throw new Error(`Forge operations without a handler:\n  ${missing.join('\n  ')}`)
  routes = bound
  return bound
}

export { pingHeartbeat } from './handlers/site-resources'
