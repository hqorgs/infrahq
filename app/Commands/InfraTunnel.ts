import { defineCommand, log } from '@stacksjs/cli'
import { createLocalDevTunnel } from '../Services/EdgePlatformService'

export default defineCommand({
  name: 'infra:tunnel',
  description: 'Open a zero-config HTTPS tunnel with Team SSO and webhook capture/replay to a local port',
  options: {
    '--port <port>': { description: 'Local HTTP port to expose', default: '3000' },
    '--slug <slug>': { description: 'Custom tunnel subdomain slug', default: '' },
    '--public': { description: 'Disable Team SSO gate (allow unauthenticated webhook deliveries)', default: false },
  },
  handle(options) {
    const ctx = {
      authenticated: true,
      userId: 'cli-operator',
      actorEmail: 'cli@infrahq.org',
      teamId: process.env.INFRAHQ_TEAM_ID || 'team-default',
      role: 'owner' as const,
      authMethod: 'local-dev' as const,
      scopes: ['*'],
    }
    const tun = createLocalDevTunnel({
      localPort: Number(options.port || 3000),
      slug: options.slug ? String(options.slug) : undefined,
      requireSso: !options.public,
    }, ctx)
    log.info(`Tunnel active: ${tun.publicUrl} -> http://127.0.0.1:${tun.localPort} (SSO: ${tun.requireSso ? 'enabled' : 'public'})`)
  },
})
