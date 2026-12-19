/**
 * Stacks Structured Logging Configuration (`stacks-logging`).
 */
export default {
  level: (process.env.LOG_LEVEL || 'info') as 'debug' | 'info' | 'warn' | 'error',
  format: process.env.APP_ENV === 'production' ? 'json' : 'pretty',
  includeRequestId: true,
  redactKeys: ['password', 'secret', 'token', 'authorization', 'credential', 'privateKey', 'cookie'],
  logPath: 'storage/logs/infrahq.log',
  loghq: {
    enabled: Boolean(process.env.LOGHQ_KEY),
    url: process.env.LOGHQ_BASE_URL || 'https://loghq.org',
    project: process.env.LOGHQ_PROJECT_ID || 'infrahq',
  },
} as const
