/** HQ services, private network, tunnels, GPU machines, sandboxes, phones and background jobs. */
import { generateId } from '../crypto'
import { getStateDb } from './connection'

export type ProviderType = 'aws' | 'gcp' | 'hetzner' | 'cloudflare' | 'digitalocean' | 'vultr' | 'ssh'

export type HqServiceSlug = 'bughq' | 'loghq' | 'statushq' | 'commshq' | 'analyticshq' | 'storagehq' | 'searchhq' | 'projectshq' | 'supporthq' | 'mapshq' | 'hqorgs' | 'guardian' | 'vpn' | 'reportshq' | 'reviewos'

export interface HqConnectionRecord {
  id: string
  teamId: string
  service: HqServiceSlug
  url: string
  projectSlug: string
  keyEncrypted?: string
  readKeyEncrypted?: string
  status: 'connected' | 'disconnected' | 'error'
  connectedAt: string
}

export function deleteHqConnection(teamId: string, service: HqServiceSlug): void {
  getStateDb().prepare('DELETE FROM hq_connections WHERE team_id = ? AND service = ?').run(teamId, service)
}

export function listHqConnections(teamId = 'team-default'): HqConnectionRecord[] {
  const rows = getStateDb().query('SELECT * FROM hq_connections WHERE team_id = ? ORDER BY service ASC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    service: r.service,
    url: r.url,
    projectSlug: r.project_slug,
    keyEncrypted: r.key_encrypted || undefined,
    readKeyEncrypted: r.read_key_encrypted || undefined,
    status: r.status,
    connectedAt: r.connected_at,
  }))
}

export function upsertHqConnection(conn: HqConnectionRecord): void {
  getStateDb().prepare(`
    INSERT INTO hq_connections (id, team_id, service, url, project_slug, key_encrypted, read_key_encrypted, status, connected_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, service) DO UPDATE SET
      url = excluded.url,
      project_slug = excluded.project_slug,
      key_encrypted = COALESCE(excluded.key_encrypted, hq_connections.key_encrypted),
      read_key_encrypted = COALESCE(excluded.read_key_encrypted, hq_connections.read_key_encrypted),
      status = excluded.status,
      connected_at = excluded.connected_at
  `).run(conn.id, conn.teamId, conn.service, conn.url, conn.projectSlug, conn.keyEncrypted || null, conn.readKeyEncrypted || null, conn.status, conn.connectedAt)
}

export interface MeshPeerRecord {
  id: string
  teamId: string
  serverId: string
  serverName: string
  meshIp: string
  publicKey: string
  endpoint: string
  status: 'active' | 'disabled'
  createdAt: string
}

export interface PushTokenRecord {
  id: string
  teamId: string
  userId: string
  platform: 'ios' | 'android' | 'macos'
  token: string
  createdAt: string
}

export interface BackgroundJobRecord {
  id: string
  teamId: string
  queue: string
  jobName: string
  payload: Record<string, unknown>
  status: 'queued' | 'running' | 'completed' | 'failed' | 'dlq'
  attempts: number
  maxAttempts: number
  lastError?: string
  createdAt: string
  finishedAt?: string
}

export function teamSlugExists(slug: string): boolean {
  return getStateDb().query('SELECT 1 FROM teams WHERE slug = ?').get(slug) != null
}

export function upsertMeshPeer(peer: MeshPeerRecord): void {
  getStateDb().prepare(`
    INSERT INTO mesh_peers (id, team_id, server_id, server_name, mesh_ip, public_key, endpoint, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, server_id) DO UPDATE SET
      server_name = excluded.server_name,
      mesh_ip = excluded.mesh_ip,
      public_key = excluded.public_key,
      endpoint = excluded.endpoint,
      status = excluded.status
  `).run(peer.id, peer.teamId, peer.serverId, peer.serverName, peer.meshIp, peer.publicKey, peer.endpoint, peer.status, peer.createdAt)
}

export function listMeshPeers(teamId = 'team-default'): MeshPeerRecord[] {
  const rows = getStateDb().query('SELECT * FROM mesh_peers WHERE team_id = ? ORDER BY mesh_ip ASC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    serverId: r.server_id,
    serverName: r.server_name,
    meshIp: r.mesh_ip,
    publicKey: r.public_key,
    endpoint: r.endpoint,
    status: r.status,
    createdAt: r.created_at,
  }))
}

export function registerPushToken(input: Omit<PushTokenRecord, 'id' | 'createdAt'>): PushTokenRecord {
  const rec: PushTokenRecord = {
    ...input,
    id: generateId('push'),
    createdAt: new Date().toISOString(),
  }
  getStateDb().prepare(`
    INSERT INTO push_tokens (id, team_id, user_id, platform, token, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(token) DO UPDATE SET team_id = excluded.team_id, user_id = excluded.user_id, platform = excluded.platform
  `).run(rec.id, rec.teamId, rec.userId, rec.platform, rec.token, rec.createdAt)
  return rec
}

export function listPushTokens(teamId = 'team-default'): PushTokenRecord[] {
  const rows = getStateDb().query('SELECT * FROM push_tokens WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    userId: r.user_id,
    platform: r.platform,
    token: r.token,
    createdAt: r.created_at,
  }))
}

export function insertBackgroundJob(job: BackgroundJobRecord): void {
  getStateDb().prepare('INSERT INTO background_jobs (id, team_id, queue, job_name, payload_json, status, attempts, max_attempts, last_error, created_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(job.id, job.teamId, job.queue, job.jobName, JSON.stringify(job.payload), job.status, job.attempts, job.maxAttempts, job.lastError || null, job.createdAt, job.finishedAt || null)
}

export function updateBackgroundJobStatus(id: string, patch: { status: BackgroundJobRecord['status'], attempts?: number, lastError?: string, finishedAt?: string }): void {
  const db = getStateDb()
  const cur = db.query('SELECT attempts FROM background_jobs WHERE id = ?').get(id) as { attempts: number } | null
  if (!cur)
    return
  db.prepare('UPDATE background_jobs SET status = ?, attempts = ?, last_error = ?, finished_at = ? WHERE id = ?')
    .run(patch.status, patch.attempts ?? cur.attempts, patch.lastError ?? null, patch.finishedAt ?? null, id)
}

export function listBackgroundJobs(teamId = 'team-default', limit = 50): BackgroundJobRecord[] {
  const rows = getStateDb().query('SELECT * FROM background_jobs WHERE team_id = ? ORDER BY created_at DESC LIMIT ?').all(teamId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    queue: r.queue,
    jobName: r.job_name,
    payload: JSON.parse(r.payload_json || '{}'),
    status: r.status,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    lastError: r.last_error || undefined,
    createdAt: r.created_at,
    finishedAt: r.finished_at || undefined,
  }))
}

export interface GpuNodeRecord {
  id: string
  teamId: string
  provider: 'hetzner' | 'aws' | 'gcp' | 'runpod'
  name: string
  gpuModel: string
  vramGb: number
  vramUsedPct: number
  tokensPerSec: number
  runtime: 'vllm' | 'ollama' | 'tgi'
  modelId: string
  autoStopIdleMinutes: number
  status: 'running' | 'hibernating' | 'stopped'
  hourlyCents: number
  createdAt: string
}

export interface DevTunnelRecord {
  id: string
  teamId: string
  slug: string
  localPort: number
  publicUrl: string
  requireSso: boolean
  status: 'active' | 'closed'
  createdAt: string
}

export interface TunnelRequestRecord {
  id: string
  teamId: string
  tunnelId: string
  method: string
  path: string
  headers: Record<string, string>
  bodyText: string
  statusCode: number
  receivedAt: string
}

export interface DemoSandboxRecord {
  id: string
  teamId: string
  projectId: string
  name: string
  branch: string
  url: string
  status: 'active' | 'reaped'
  expiresAt: string
  createdAt: string
}

export function upsertGpuNode(node: GpuNodeRecord): void {
  getStateDb().prepare(`
    INSERT INTO gpu_nodes (id, team_id, provider, name, gpu_model, vram_gb, vram_used_pct, tokens_per_sec, runtime, model_id, auto_stop_idle_minutes, status, hourly_cents, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      vram_used_pct = excluded.vram_used_pct,
      tokens_per_sec = excluded.tokens_per_sec,
      status = excluded.status
  `).run(node.id, node.teamId, node.provider, node.name, node.gpuModel, node.vramGb, node.vramUsedPct, node.tokensPerSec, node.runtime, node.modelId, node.autoStopIdleMinutes, node.status, node.hourlyCents, node.createdAt)
}

export function listGpuNodes(teamId = 'team-default'): GpuNodeRecord[] {
  const rows = getStateDb().query('SELECT * FROM gpu_nodes WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    provider: r.provider,
    name: r.name,
    gpuModel: r.gpu_model,
    vramGb: r.vram_gb,
    vramUsedPct: r.vram_used_pct,
    tokensPerSec: r.tokens_per_sec,
    runtime: r.runtime,
    modelId: r.model_id,
    autoStopIdleMinutes: r.auto_stop_idle_minutes,
    status: r.status,
    hourlyCents: r.hourly_cents,
    createdAt: r.created_at,
  }))
}

export function insertDevTunnel(t: DevTunnelRecord): void {
  getStateDb().prepare('INSERT INTO dev_tunnels (id, team_id, slug, local_port, public_url, require_sso, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(t.id, t.teamId, t.slug, t.localPort, t.publicUrl, t.requireSso ? 1 : 0, t.status, t.createdAt)
}

export function listDevTunnels(teamId = 'team-default'): DevTunnelRecord[] {
  const rows = getStateDb().query('SELECT * FROM dev_tunnels WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    slug: r.slug,
    localPort: r.local_port,
    publicUrl: r.public_url,
    requireSso: Boolean(r.require_sso),
    status: r.status,
    createdAt: r.created_at,
  }))
}

export function insertTunnelRequest(req: TunnelRequestRecord): void {
  getStateDb().prepare('INSERT INTO tunnel_requests (id, team_id, tunnel_id, method, path, headers_json, body_text, status_code, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(req.id, req.teamId, req.tunnelId, req.method, req.path, JSON.stringify(req.headers), req.bodyText, req.statusCode, req.receivedAt)
}

export function listTunnelRequests(tunnelId: string, teamId = 'team-default', limit = 30): TunnelRequestRecord[] {
  const rows = getStateDb().query('SELECT * FROM tunnel_requests WHERE team_id = ? AND tunnel_id = ? ORDER BY received_at DESC LIMIT ?').all(teamId, tunnelId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    tunnelId: r.tunnel_id,
    method: r.method,
    path: r.path,
    headers: JSON.parse(r.headers_json || '{}'),
    bodyText: r.body_text,
    statusCode: r.status_code,
    receivedAt: r.received_at,
  }))
}

export function insertDemoSandbox(sb: DemoSandboxRecord): void {
  getStateDb().prepare('INSERT INTO demo_sandboxes (id, team_id, project_id, name, branch, url, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(sb.id, sb.teamId, sb.projectId, sb.name, sb.branch, sb.url, sb.status, sb.expiresAt, sb.createdAt)
}

export function listDemoSandboxes(teamId = 'team-default'): DemoSandboxRecord[] {
  const rows = getStateDb().query('SELECT * FROM demo_sandboxes WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    name: r.name,
    branch: r.branch,
    url: r.url,
    status: r.status,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }))
}

export function reapExpiredDemoSandboxes(nowIso = new Date().toISOString()): number {
  const res = getStateDb().prepare('UPDATE demo_sandboxes SET status = ? WHERE status = ? AND expires_at <= ?').run('reaped', 'active', nowIso)
  return res.changes
}

export function getBackgroundJobById(id: string, teamId = 'team-default'): BackgroundJobRecord | null {
  const r = getStateDb().query('SELECT * FROM background_jobs WHERE id = ? AND team_id = ?').get(id, teamId) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    queue: r.queue,
    jobName: r.job_name,
    payload: JSON.parse(r.payload_json || '{}'),
    status: r.status,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    lastError: r.last_error || undefined,
    createdAt: r.created_at,
    finishedAt: r.finished_at || undefined,
  }
}
