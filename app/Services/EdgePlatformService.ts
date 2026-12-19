/**
 * Edge Platform Capabilities:
 *   - Edge KV & Deterministic Feature Flags (#321)
 *   - Dark-Launch Shadow Traffic Mirroring Config (#319)
 *   - Zero-Config Local HTTPS Tunnels & Webhook Replay (#322)
 *   - 1-Click DDoS Under-Attack Mode (#349)
 */
import * as crypto from 'node:crypto'
import type { DevTunnelRecord, EdgeKvEntryRecord, FeatureFlagRecord, TunnelRequestRecord } from '../Support/state-store'
import type { AuthContext } from '../Support/team-permissions'
import { generateId } from '../Support/crypto'
import {
  getOverrideMap,
  insertDevTunnel,
  insertTunnelRequest,
  listDevTunnels,
  listEdgeKvEntries,
  listFeatureFlags,
  listTunnelRequests,
  recordAuditLog,
  setOverride,
  upsertEdgeKvEntry,
  upsertFeatureFlag,
} from '../Support/state-store'

export function setEdgeKvValue(
  input: { projectId: string, namespace?: string, key: string, value: unknown },
  ctx: AuthContext,
): EdgeKvEntryRecord {
  const entry: EdgeKvEntryRecord = {
    id: generateId('kv'),
    teamId: ctx.teamId,
    projectId: input.projectId,
    namespace: (input.namespace || 'default').trim(),
    key: input.key.trim(),
    value: input.value,
    updatedAt: new Date().toISOString(),
  }
  upsertEdgeKvEntry(entry)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'edge_kv.set',
    targetType: 'edge_kv',
    targetId: `${entry.projectId}:${entry.namespace}:${entry.key}`,
    metadata: {},
  })
  return entry
}

export function getEdgeKvValues(projectId: string, teamId = 'team-default', namespace?: string) {
  return listEdgeKvEntries(projectId, teamId, namespace)
}

export function setProjectFeatureFlag(
  input: {
    projectId: string
    key: string
    enabled: boolean
    rolloutPct?: number
    rules?: Array<{ attribute: string, equals: string, serve: boolean }>
  },
  ctx: AuthContext,
): FeatureFlagRecord {
  const flag: FeatureFlagRecord = {
    id: generateId('flg'),
    teamId: ctx.teamId,
    projectId: input.projectId,
    key: input.key.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_'),
    enabled: Boolean(input.enabled),
    rolloutPct: Math.max(0, Math.min(100, Math.round(input.rolloutPct ?? 100))),
    rules: Array.isArray(input.rules) ? input.rules : [],
    updatedAt: new Date().toISOString(),
  }
  upsertFeatureFlag(flag)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'feature_flag.updated',
    targetType: 'feature_flag',
    targetId: `${flag.projectId}:${flag.key}`,
    metadata: { enabled: flag.enabled, rolloutPct: flag.rolloutPct },
  })
  return flag
}

/**
 * Deterministically evaluates a feature flag for a given subject key (`userId`/`teamId`)
 * using SHA-256 modulo-100 bucketing plus explicit attribute targeting rules (`#321`).
 */
export function evaluateProjectFeatureFlag(input: {
  projectId: string
  teamId: string
  key: string
  subjectKey: string
  attributes?: Record<string, string>
}): { key: string, active: boolean, reason: string, bucket: number } {
  const flag = listFeatureFlags(input.projectId, input.teamId).find(f => f.key === input.key)
  if (!flag)
    return { key: input.key, active: false, reason: 'flag-not-found', bucket: 0 }
  if (!flag.enabled)
    return { key: input.key, active: false, reason: 'disabled', bucket: 0 }

  const attrs = input.attributes || {}
  for (const rule of flag.rules) {
    if (attrs[rule.attribute] === rule.equals) {
      return { key: input.key, active: rule.serve, reason: `rule:${rule.attribute}=${rule.equals}`, bucket: 0 }
    }
  }

  const hash = crypto.createHash('sha256').update(`${flag.key}:${input.subjectKey}`).digest()
  const bucket = hash.readUInt16BE(0) % 100
  const active = bucket < flag.rolloutPct
  return { key: input.key, active, reason: active ? 'rollout-included' : 'rollout-excluded', bucket }
}

/**
 * Generates an `rpx` dark-launch shadow traffic mirroring config block (`#319`).
 */
export function generateShadowTrafficRpxConfig(input: {
  domain: string
  primaryPort: number
  shadowPort: number
  shadowPct: number
}): string {
  const pct = Math.max(1, Math.min(25, Math.round(input.shadowPct)))
  return [
    `# InfraHQ Dark-Launch Shadow Traffic Mirror (${pct}% async GET/HEAD copy)`,
    `host ${input.domain} {`,
    `  upstream http://127.0.0.1:${input.primaryPort}`,
    `  mirror http://127.0.0.1:${input.shadowPort} {`,
    `    sample_pct ${pct}`,
    `    methods GET HEAD`,
    `    discard_response true`,
    `    record_latency_diff true`,
    `  }`,
    `}`,
  ].join('\n')
}

export function createLocalDevTunnel(
  input: { localPort: number, slug?: string, requireSso?: boolean },
  ctx: AuthContext,
): DevTunnelRecord {
  const cleanSlug = (input.slug || `dev-${crypto.randomBytes(3).toString('hex')}`)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-|-$/g, '')
  const tunnel: DevTunnelRecord = {
    id: generateId('tun'),
    teamId: ctx.teamId,
    slug: cleanSlug,
    localPort: Math.max(1, Math.min(65_535, Math.round(input.localPort))),
    publicUrl: `https://${cleanSlug}.tunnel.infrahq.app`,
    requireSso: input.requireSso !== false,
    status: 'active',
    createdAt: new Date().toISOString(),
  }
  insertDevTunnel(tunnel)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'tunnel.created',
    targetType: 'dev_tunnel',
    targetId: tunnel.id,
    metadata: { publicUrl: tunnel.publicUrl, localPort: tunnel.localPort, requireSso: tunnel.requireSso },
  })
  return tunnel
}

export function captureTunnelWebhookRequest(
  tunnelId: string,
  input: { method: string, path: string, headers?: Record<string, string>, bodyText?: string, statusCode?: number },
  teamId = 'team-default',
): TunnelRequestRecord {
  const rec: TunnelRequestRecord = {
    id: generateId('treq'),
    teamId,
    tunnelId,
    method: input.method.toUpperCase(),
    path: input.path,
    headers: input.headers || {},
    bodyText: input.bodyText || '',
    statusCode: input.statusCode ?? 200,
    receivedAt: new Date().toISOString(),
  }
  insertTunnelRequest(rec)
  return rec
}

export function replayCapturedTunnelRequest(
  tunnelId: string,
  requestId: string,
  ctx: AuthContext,
): { ok: true, replayed: TunnelRequestRecord, targetLocalUrl: string } | { ok: false, error: string } {
  const tunnel = listDevTunnels(ctx.teamId).find(t => t.id === tunnelId)
  if (!tunnel)
    return { ok: false, error: 'Tunnel not found' }
  const orig = listTunnelRequests(tunnelId, ctx.teamId, 50).find(r => r.id === requestId)
  if (!orig)
    return { ok: false, error: 'Captured request not found' }
  const replayed = captureTunnelWebhookRequest(tunnelId, {
    method: orig.method,
    path: orig.path,
    headers: { ...orig.headers, 'x-infrahq-replayed-from': orig.id },
    bodyText: orig.bodyText,
    statusCode: 200,
  }, ctx.teamId)
  return { ok: true, replayed, targetLocalUrl: `http://127.0.0.1:${tunnel.localPort}${orig.path}` }
}

/**
 * 1-Click DDoS Under-Attack Shield toggle (`#349`).
 */
export function setUnderAttackMode(projectId: string, enabled: boolean, ctx: AuthContext) {
  setOverride('under_attack', projectId, enabled ? 'enabled' : 'disabled', ctx.teamId)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: enabled ? 'ddos.under_attack.enabled' : 'ddos.under_attack.disabled',
    targetType: 'project',
    targetId: projectId,
    metadata: { zigWafStrict: enabled, rateLimitPerMin: enabled ? 20 : 120, turnstileChallenge: enabled },
  })
  return {
    projectId,
    enabled,
    controls: {
      zigWafStrictMode: enabled,
      turnstileChallenge: enabled,
      rateLimitPerMinute: enabled ? 20 : 120,
    },
    updatedAt: new Date().toISOString(),
  }
}

export function getUnderAttackStatus(projectId: string, teamId = 'team-default'): boolean {
  return getOverrideMap('under_attack', teamId).get(projectId) === 'enabled'
}
