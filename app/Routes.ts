import type { RouteDefinition } from '@stacksjs/router'
import defaultRoutes from '@stacksjs/defaults/app/Routes.ts'

/**
 * Route Registry
 *
 * Extends the default Stacks route registry with InfraHQ's root-mounted
 * `@stacksjs/hq/service` endpoints (`routes/hq.ts`).
 */
export default {
  ...defaultRoutes,
  hq: { path: 'hq', prefix: '' },
  platform: { path: 'platform', prefix: 'api' },
  // Laravel Forge compatible API: FORGE_API_BASE=https://<host>/api/forge/
  forge: { path: 'forge', prefix: 'api/forge' },
  round4: { path: 'round4', prefix: '' },
  vapor: { path: 'vapor', prefix: 'api/vapor' },
  cloud: { path: 'cloud', prefix: 'api/cloud' },
  envoyer: { path: 'envoyer', prefix: 'api/envoyer' },
  compatShims: { path: 'vercel-netlify', prefix: 'api' },
  round10: { path: 'round10', prefix: '' },
} satisfies Record<string, string | RouteDefinition>
