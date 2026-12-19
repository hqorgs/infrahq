/**
 * InfraHQ Self-Monitoring & Observability Configuration (`#547`).
 * Referenced by `config/services.ts` for BugHQ, LogHQ, AnalyticsHQ & StatusHQ.
 */
import process from 'node:process'

export default {
  enabled: String(process.env.INFRAHQ_SELF_MONITORING ?? 'true') !== 'false',
  release: process.env.INFRAHQ_RELEASE_SHA || '1.0.0',
  slowRequestThresholdMs: Number(process.env.INFRAHQ_SLOW_REQUEST_MS || 250),
  heartbeatIntervalSeconds: Number(process.env.STATUSHQ_HEARTBEAT_INTERVAL || 60),
  bughq: {
    enabled: Boolean(process.env.BUGHQ_KEY),
    sampleRate: Number(process.env.BUGHQ_SAMPLE_RATE || 1),
    captureBrowserErrors: true,
    captureWebVitals: true,
  },
  loghq: {
    enabled: Boolean(process.env.LOGHQ_KEY),
    flushIntervalMs: 5000,
    redactKeys: ['password', 'secret', 'token', 'authorization', 'cookie', 'credential', 'privateKey'],
  },
  analyticshq: {
    enabled: Boolean(process.env.ANALYTICSHQ_SITE_ID),
    firstPartyProxyPath: '/_hq/a.js',
    trackServerUsageEvents: true,
    honorDnt: true,
  },
  statushq: {
    enabled: Boolean(process.env.STATUSHQ_KEY),
    publicStatusUrl: process.env.STATUSHQ_PUBLIC_URL || 'https://status.infrahq.org',
  },
} as const
