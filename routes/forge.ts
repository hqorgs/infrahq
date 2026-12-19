/**
 * Laravel Forge compatible API, mounted at /api/forge.
 *
 * Point a Forge client here and it works unchanged:
 *
 *   FORGE_API_BASE=https://infrahq.org/api/forge/ forge server:list
 *
 * The routes are not written out by hand. Each of the operations in the Forge
 * contract (app/Services/Compat/Forge/contract.json) is registered from the
 * contract itself, so the route table cannot fall out of step with it.
 */
import { response, route } from '@stacksjs/router'
import { forgeRoutes, pingHeartbeat } from '../app/Services/Compat/Forge'

const register = {
  GET: route.get.bind(route),
  POST: route.post.bind(route),
  PUT: route.put.bind(route),
  PATCH: route.patch.bind(route),
  DELETE: route.delete.bind(route),
}

for (const { op, path, handle } of forgeRoutes())
  register[op.m](path, handle)

/**
 * Where a site heartbeat reports in. The URL is the credential (it is the
 * `ping_url` of a heartbeat), so the route takes no token and no session.
 */
function heartbeat(request: any) {
  const token = String(request?.params?.token ?? '')
  return pingHeartbeat(token)
    ? response.json({ ok: true })
    : response.json({ message: 'The resource you are looking for could not be found.' }, 404)
}

route.get('/heartbeats/{token}', heartbeat).rateLimit(120, 'minute')
route.post('/heartbeats/{token}', heartbeat).skipCsrf().rateLimit(120, 'minute')
