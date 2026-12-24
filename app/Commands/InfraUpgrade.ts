import { defineCommand, log } from '@stacksjs/cli'
import { APP_VERSION } from '../Support/version'

/** What to do to update each kind of install. Nothing here is done for you. */
export const UPGRADE_STEPS = {
  server: [
    'cp -a /var/lib/infrahq /var/lib/infrahq.before-upgrade',
    'curl -fsSL https://infrahq.org/install.sh | sudo bash',
  ],
  docker: ['docker compose pull', 'docker compose up -d'],
  kubernetes: ['helm upgrade infrahq oci://ghcr.io/hqorgs/charts/infrahq --reuse-values'],
} as const

export default defineCommand({
  name: 'infra:upgrade',
  description: 'Show how to update this InfraHQ install',
  handle() {
    log.info(`This is InfraHQ ${APP_VERSION}. Back up its data and APP_KEY, then run:`)
    for (const [kind, steps] of Object.entries(UPGRADE_STEPS))
      log.info(`${kind}:\n${steps.map(step => `  ${step}`).join('\n')}`)
  },
})
