/**
 * InfraHQ domain configuration and native Stacks team RBAC matrix.
 *
 * Roles follow least privilege:
 * - viewer:   read inventory, deployments, servers, metrics, spend, posture, and alerts
 * - operator: deploy, rollback, ack/resolve incidents, trigger syncs, manage non-destructive ops
 *             and opt-in write actions (reboot/start/stop/snapshot/remote CLI) on approved accounts
 * - admin:    provision servers, connect cloud accounts, manage secrets/domains/WAF/freezes/HQ apps/keys
 * - owner:    billing, team ownership, break-glass freeze overrides, and destructive workspace ops
 */
export default {
  name: 'InfraHQ',
  domain: 'infrahq.org',
  repo: 'https://github.com/hqorgs/infrahq',

  providers: ['aws', 'gcp', 'hetzner', 'cloudflare', 'digitalocean', 'vultr', 'ssh'] as const,

  /**
   * Laravel Forge compatible API, served under /api/forge.
   * The limit is shared by every request one caller makes in a minute;
   * set it to 0 to turn the limiter off.
   */
  forge: {
    rateLimitPerMinute: Number(process.env.INFRAHQ_FORGE_RATE_LIMIT ?? 600),
    /**
     * Carry out changes on servers InfraHQ can reach over SSH. With
     * INFRAHQ_FORGE_REMOTE=0 every server is a record and nothing is contacted.
     */
    remote: process.env.INFRAHQ_FORGE_REMOTE !== '0',
    /**
     * Also reach servers on loopback and private addresses. Off by default:
     * a hosted control plane must not connect into its own network because
     * a caller named an address there. A self-hosted install turns it on
     * with INFRAHQ_FORGE_PRIVATE_HOSTS=1.
     */
    remotePrivateHosts: process.env.INFRAHQ_FORGE_PRIVATE_HOSTS === '1',
    /**
     * Keep one SSH connection per server open for a minute after its last
     * use, and run what comes next over it. INFRAHQ_FORGE_SSH_REUSE=0 makes
     * every script open a connection of its own.
     */
    sshReuse: process.env.INFRAHQ_FORGE_SSH_REUSE !== '0',
  },

  polling: {
    inventorySeconds: 300,
    metricsSeconds: 60,
    spendSeconds: 21600,
    postureSeconds: 3600,
  },

  teamPermissions: {
    'inventory.view': ['owner', 'admin', 'operator', 'viewer'],
    'metrics.view': ['owner', 'admin', 'operator', 'viewer'],
    'spend.view': ['owner', 'admin', 'operator', 'viewer'],
    'posture.view': ['owner', 'admin', 'operator', 'viewer'],
    'alerts.view': ['owner', 'admin', 'operator', 'viewer'],
    'deployments.view': ['owner', 'admin', 'operator', 'viewer'],
    'servers.view': ['owner', 'admin', 'operator', 'viewer'],
    'domains.view': ['owner', 'admin', 'operator', 'viewer'],
    'deployments.create': ['owner', 'admin', 'operator'],
    'deployments.rollback': ['owner', 'admin', 'operator'],
    'deployments.promote': ['owner', 'admin', 'operator'],
    'incidents.manage': ['owner', 'admin', 'operator'],
    'accounts.sync': ['owner', 'admin', 'operator'],
    'resources.operate': ['owner', 'admin', 'operator'],
    'servers.operate': ['owner', 'admin', 'operator'],
    'servers.ssh': ['owner', 'admin', 'operator'],
    'backups.manage': ['owner', 'admin', 'operator'],
    'secrets.view': ['owner', 'admin'],
    'secrets.manage': ['owner', 'admin'],
    'secrets.export': ['owner', 'admin'],
    'deployments.approve': ['owner', 'admin'],
    'servers.provision': ['owner', 'admin'],
    'databases.manage': ['owner', 'admin'],
    'domains.manage': ['owner', 'admin'],
    'waf.manage': ['owner', 'admin'],
    'mesh.manage': ['owner', 'admin'],
    'deployments.freeze': ['owner', 'admin'],
    'integrations.manage': ['owner', 'admin'],
    'hq.connect': ['owner', 'admin'],
    'accounts.manage': ['owner', 'admin'],
    'alerts.manage': ['owner', 'admin'],
    'keys.manage': ['owner', 'admin'],
    'members.manage': ['owner', 'admin'],
    'teams.manage': ['owner', 'admin'],
    'audit.view': ['owner', 'admin'],
    'billing.manage': ['owner'],
    // Whoever sets the identity provider can sign in as anybody of its domain.
    'sso.manage': ['owner'],
  } as const,
} as const
