/**
 * Stacks Queue Configuration (`stacks-queue`).
 * Named queues isolate latency-sensitive deploys & alerts from heavy polling/backups.
 */
export default {
  default: (process.env.QUEUE_CONNECTION || 'database') as 'sync' | 'database' | 'redis' | 'sqs',
  connections: {
    sync: {
      driver: 'sync',
    },
    database: {
      driver: 'database',
      // The framework's queue reads and writes `jobs` (created by
      // `buddy queue:table`). InfraHQ's own background_jobs table is separate:
      // app/Jobs/JobDispatcher.ts runs those in process.
      table: 'jobs',
      queue: 'default',
      retryAfter: 90,
    },
    redis: {
      driver: 'redis',
      host: process.env.REDIS_HOST || '127.0.0.1',
      port: Number(process.env.REDIS_PORT || 6379),
      queue: 'default',
      retryAfter: 90,
    },
  },
  queues: ['critical', 'deployments', 'polling', 'backups', 'webhooks'] as const,
} as const
