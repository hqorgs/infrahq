/**
 * Multi-cloud WireGuard private mesh networking engine (`10.99.0.0/16`).
 * Connects AWS, Google Cloud, and Hetzner servers over an encrypted zero-config
 * mesh so databases and internal queues never need public internet exposure.
 */
import * as crypto from 'node:crypto'
import type { MeshPeerRecord } from '../Support/state-store'
import type { AuthContext } from '../Support/team-permissions'
import { generateId } from '../Support/crypto'
import { listMeshPeers, listServers, recordAuditLog, upsertMeshPeer } from '../Support/state-store'

export function generateWireGuardKeypair(): { publicKey: string, privateKey: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519', {
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  })
  // WireGuard raw 32-byte keys are the last 32 bytes of X25519 DER structures
  return {
    publicKey: Buffer.from(publicKey.subarray(-32)).toString('base64'),
    privateKey: Buffer.from(privateKey.subarray(-32)).toString('base64'),
  }
}

export function enrollServerInPrivateMesh(
  serverId: string,
  ctx: AuthContext,
): { ok: true, peer: MeshPeerRecord, wgConfig: string } | { ok: false, error: string } {
  const server = listServers(ctx.teamId).find(s => s.id === serverId)
  if (!server)
    return { ok: false, error: 'Server not found' }

  const existing = listMeshPeers(ctx.teamId)
  const current = existing.find(p => p.serverId === server.id)
  const keys = generateWireGuardKeypair()
  const hostIndex = current
    ? Number(current.meshIp.split('.')[3] || '2')
    : Math.min(254, existing.length + 2)
  const meshIp = current?.meshIp || `10.99.0.${hostIndex}`

  const peer: MeshPeerRecord = {
    id: current?.id || generateId('wg'),
    teamId: ctx.teamId,
    serverId: server.id,
    serverName: server.name,
    meshIp,
    publicKey: keys.publicKey,
    endpoint: `${server.ipv4}:51820`,
    status: 'active',
    createdAt: current?.createdAt || new Date().toISOString(),
  }
  upsertMeshPeer(peer)

  const otherPeers = listMeshPeers(ctx.teamId).filter(p => p.serverId !== server.id)
  const wgConfig = [
    '[Interface]',
    `Address = ${peer.meshIp}/24`,
    'ListenPort = 51820',
    `PrivateKey = ${keys.privateKey}`,
    '',
    ...otherPeers.flatMap(other => [
      `# Peer: ${other.serverName}`,
      '[Peer]',
      `PublicKey = ${other.publicKey}`,
      `AllowedIPs = ${other.meshIp}/32`,
      `Endpoint = ${other.endpoint}`,
      'PersistentKeepalive = 25',
      '',
    ]),
  ].join('\n')

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'mesh.peer.enrolled',
    targetType: 'server',
    targetId: server.id,
    metadata: { meshIp, endpoint: peer.endpoint, peerCount: otherPeers.length },
  })

  return { ok: true, peer, wgConfig }
}
