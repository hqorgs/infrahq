/**
 * Stacks Realtime WebSocket & SSE Pub/Sub Configuration (`stacks-realtime`).
 */
export default {
  driver: (process.env.REALTIME_DRIVER || 'bun') as 'bun' | 'pusher' | 'ably' | 'redis',
  port: Number(process.env.REALTIME_PORT || 6001),
  channels: {
    fleet: 'private-team.{teamId}.fleet',
    deployments: 'private-team.{teamId}.deployments',
    deployLogs: 'deploy:{deploymentId}:logs',
    jobs: 'private-team.{teamId}.jobs',
  },
  heartbeatIntervalMs: 15_000,
} as const
