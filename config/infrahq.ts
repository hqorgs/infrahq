/**
 * InfraHQ domain configuration and native Stacks team RBAC matrix.
 *
 * Roles follow least privilege:
 * - viewer:   read inventory, metrics, spend, posture findings, and alerts
 * - operator: acknowledge/resolve incidents, trigger manual syncs, run opt-in
 *             safe write actions (reboot/start/stop/snapshot) on approved accounts
 * - admin:    connect/remove cloud accounts, manage alert rules, API keys, audit log
 * - owner:    billing, team ownership, and destructive workspace operations
 */
export default {
  name: 'InfraHQ',
  domain: 'infrahq.org',
  repo: 'https://github.com/hqorgs/infrahq',

  providers: ['aws', 'gcp', 'hetzner', 'cloudflare', 'ssh'] as const,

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
    'incidents.manage': ['owner', 'admin', 'operator'],
    'accounts.sync': ['owner', 'admin', 'operator'],
    'resources.operate': ['owner', 'admin', 'operator'],
    'accounts.manage': ['owner', 'admin'],
    'alerts.manage': ['owner', 'admin'],
    'keys.manage': ['owner', 'admin'],
    'members.manage': ['owner', 'admin'],
    'audit.view': ['owner', 'admin'],
    'billing.manage': ['owner'],
  } as const,
} as const
