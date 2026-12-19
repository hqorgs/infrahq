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
  round4: { path: 'round4', prefix: '' },
} satisfies Record<string, string | RouteDefinition>
