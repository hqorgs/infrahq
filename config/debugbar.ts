/**
 * Stacks Debugbar configuration for InfraHQ.
 *
 * Disabled by default in local/Craft desktop sessions so the bottom bar never
 * occludes the sidebar footer or shows `USER guest` inside the native app.
 * Opt in anytime with `INFRAHQ_DEBUGBAR=true ./buddy dev`.
 */
export default {
  enabled: process.env.INFRAHQ_DEBUGBAR === 'true',
  except: [
    '/_hq/*',
    '/api/health',
    '/api/self/telemetry',
    '/assets/*',
    '/favicon*',
  ],
  queries: {
    slowThresholdMs: 100,
    nPlusOneThreshold: 5,
  },
  signInAs: {
    users: async () => [
      { id: 'usr-owner', name: 'Workspace Owner', email: 'owner@infrahq.org', badge: 'owner', description: 'Full fleet & billing control' },
      { id: 'usr-operator', name: 'Site Operator', email: 'ops@infrahq.org', badge: 'operator', description: 'Deploy, rollback & SSH/SSM' },
      { id: 'usr-viewer', name: 'Read-Only Auditor', email: 'auditor@infrahq.org', badge: 'viewer', description: 'Read-only compliance & spend' },
    ],
  },
}
