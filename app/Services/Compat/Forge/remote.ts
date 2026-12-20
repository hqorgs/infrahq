/**
 * The machine behind a server record.
 *
 * A server made with the `custom` provider at an address InfraHQ can reach is
 * linked: InfraHQ holds a key pair for it, connects over SSH, prepares the
 * machine, and from then on every change made through this API is carried
 * out there, with what the machine printed kept as the event's output.
 *
 * A server that is not linked is unchanged by this file: its resources are
 * recorded and nothing is contacted. That covers the cloud providers, whose
 * machines InfraHQ does not create yet, and any address in the ranges set
 * aside for documentation.
 *
 * Work for one server runs one script at a time, in the order it was asked
 * for, so a site exists before it is deployed to.
 */
import type { ServerCtx } from './context'
import type { ForgeCall } from './engine'
import type { ForgeRow } from './store'
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import infrahqConfig from '../../../../config/infrahq'
import { isValidIpv4Address } from '../../../Support/crypto'
import { updateServer } from '../../../Support/state-store'
import { getRecordById, insertRecord, patchRecord, seal, timestamp, unseal } from './store'

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

function lengthPrefixed(...parts: Array<Buffer | string>): Buffer {
  return Buffer.concat(parts.flatMap((part) => {
    const bytes = typeof part === 'string' ? Buffer.from(part) : part
    const length = Buffer.alloc(4)
    length.writeUInt32BE(bytes.length)
    return [length, bytes]
  }))
}

/** OpenSSH wire format for an ed25519 public key, and its SHA256 fingerprint. */
export function openSshPublicKey(raw: Buffer, comment: string): { publicKey: string, fingerprint: string } {
  const blob = lengthPrefixed('ssh-ed25519', raw)
  return {
    publicKey: `ssh-ed25519 ${blob.toString('base64')} ${comment}`,
    fingerprint: `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`,
  }
}

/**
 * An ed25519 private key in the file format `ssh -i` reads. The key is kept
 * as PKCS#8, which not every OpenSSH build accepts for this key type.
 */
export function openSshPrivateKey(pkcs8Pem: string, comment = 'infrahq'): string {
  const key = createPrivateKey(pkcs8Pem)
  // The last 32 bytes of each DER encoding are the raw key.
  const seed = key.export({ type: 'pkcs8', format: 'der' }).subarray(-32)
  const publicRaw = createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32)
  const publicBlob = lengthPrefixed('ssh-ed25519', publicRaw)
  const check = randomBytes(4)
  let secret = Buffer.concat([check, check, lengthPrefixed('ssh-ed25519', publicRaw, Buffer.concat([seed, publicRaw]), comment)])
  for (let pad = 1; secret.length % 8 !== 0; pad++)
    secret = Buffer.concat([secret, Buffer.from([pad])])
  const count = Buffer.alloc(4)
  count.writeUInt32BE(1)
  const body = Buffer.concat([Buffer.from('openssh-key-v1\0'), lengthPrefixed('none', 'none', ''), count, lengthPrefixed(publicBlob, secret)])
  const lines = body.toString('base64').match(/.{1,70}/g) ?? []
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines.join('\n')}\n-----END OPENSSH PRIVATE KEY-----\n`
}

export interface ServerKey { publicKey: string, fingerprint: string, sealedPrivateKey: string }

export function newServerKey(serverName: string): ServerKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const key = openSshPublicKey(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32), `worker@${serverName}`)
  return { ...key, sealedPrivateKey: seal(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()) }
}

export function storeServerKey(server: ServerCtx, key: ServerKey): void {
  const row = patchRecord(server.row.id, { data: { local_public_key: key.publicKey, local_key_fingerprint: key.fingerprint, local_private_key_sealed: key.sealedPrivateKey } })
  if (row)
    server.row = row
}

/** The server's own key pair, made the first time it is needed. `renew` replaces it. */
export function ensureServerKey(server: ServerCtx, renew = false): { publicKey: string, fingerprint: string } {
  const data = server.row.data
  if (renew || !data.local_public_key || !data.local_private_key_sealed)
    storeServerKey(server, newServerKey(server.native.name))
  return { publicKey: server.row.data.local_public_key, fingerprint: server.row.data.local_key_fingerprint }
}

// ---------------------------------------------------------------------------
// Which addresses may be contacted
// ---------------------------------------------------------------------------

export type AddressClass = 'public' | 'private' | 'reserved'

/**
 * `reserved` is never contacted: the documentation ranges, and anything that
 * is not an address. `private` is the loopback, link-local and RFC 1918
 * ranges, which a hosted control plane must not be talked into probing; a
 * self-hosted one managing its own network turns them on.
 */
export function addressClass(address: string): AddressClass {
  if (!isValidIpv4Address(address))
    return 'reserved'
  const [a, b, c] = address.split('.').map(Number) as [number, number, number]
  if (a === 0 || a >= 224)
    return 'reserved'
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113))
    return 'reserved'
  if (a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127))
    return 'private'
  return 'public'
}

// ---------------------------------------------------------------------------
// Running a script
// ---------------------------------------------------------------------------

export interface RemoteTarget {
  host: string
  port: number
  user: string
  privateKey: string
  /** The host key seen on the first connection, as known_hosts lines. */
  hostKey: string
}

export interface RemoteResult {
  ok: boolean
  /** 255 is ssh itself failing: nothing ran. */
  exitCode: number
  output: string
  durationMs: number
  hostKey?: string
}

export type RemoteRunner = (target: RemoteTarget, script: string, timeoutMs: number) => Promise<RemoteResult>

const USER = /^[a-z_][a-z0-9_-]{0,31}$/

/**
 * Run a script on the target as root, fed to bash on standard input so no
 * part of it passes through a shell on this side. The host key is pinned on
 * first use: a later connection to a different key is refused by ssh.
 */
export const sshRunner: RemoteRunner = async (target, script, timeoutMs) => {
  const started = Date.now()
  if (!isValidIpv4Address(target.host) || !USER.test(target.user))
    return { ok: false, exitCode: 255, output: 'Invalid SSH host or user.', durationMs: 0 }
  const dir = mkdtempSync(join(tmpdir(), 'infrahq-forge-'))
  const keyFile = join(dir, 'key')
  const knownHosts = join(dir, 'known_hosts')
  let proc: ReturnType<typeof Bun.spawn> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    writeFileSync(keyFile, openSshPrivateKey(target.privateKey), { mode: 0o600 })
    writeFileSync(knownHosts, target.hostKey, { mode: 0o600 })
    proc = Bun.spawn([
      'ssh',
      '-i',
      keyFile,
      '-p',
      String(target.port),
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'IdentityAgent=none',
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      `UserKnownHostsFile=${knownHosts}`,
      '-o',
      'GlobalKnownHostsFile=/dev/null',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'LogLevel=ERROR',
      '-F',
      '/dev/null',
      `${target.user}@${target.host}`,
      '--',
      // The whole script is read before any of it runs. Fed to `bash -s`, a
      // command in it that reads its input (apt, git, a deploy script) would
      // swallow the lines after it, and the rest would silently not happen.
      `${target.user === 'root' ? '' : 'sudo -n '}bash -c 'eval "$(cat)"'`,
    ], { stdin: Buffer.from(script), stdout: 'pipe', stderr: 'pipe' })
    let timedOut = false
    timer = setTimeout(() => {
      timedOut = true
      proc?.kill('SIGKILL')
    }, timeoutMs)
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ])
    const output = [stdout.trimEnd(), stderr.trimEnd(), timedOut ? `Timed out after ${Math.round(timeoutMs / 1000)}s.` : ''].filter(Boolean).join('\n')
    return { ok: !timedOut && exitCode === 0, exitCode: timedOut ? 124 : exitCode, output, durationMs: Date.now() - started, hostKey: readFileSync(knownHosts, 'utf8') }
  }
  catch (error) {
    return { ok: false, exitCode: 255, output: error instanceof Error ? error.message : 'SSH failed.', durationMs: Date.now() - started }
  }
  finally {
    if (timer)
      clearTimeout(timer)
    if (proc && proc.exitCode === null)
      proc.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  }
}

let injected: RemoteRunner | null = null

/** Replace ssh with something else, for a test. `null` puts ssh back. */
export function setRemoteRunner(runner: RemoteRunner | null): void {
  injected = runner
}

/** Whether any machine is contacted at all. Never under test, unless the test supplies the runner. */
function remoteEnabled(): boolean {
  if (injected)
    return true
  return infrahqConfig.forge.remote && process.env.NODE_ENV !== 'test'
}

// ---------------------------------------------------------------------------
// The link
// ---------------------------------------------------------------------------

export type LinkState = 'pending' | 'connected' | 'failed'

/** Whether this server's machine is one InfraHQ works on. */
export function isLinked(server: ServerCtx): boolean {
  return Boolean(server.row.data.link)
}

/** Whether a server at this address would be linked when created. */
export function linkable(address: string): boolean {
  if (!remoteEnabled())
    return false
  const kind = addressClass(address)
  return kind === 'public' || (kind === 'private' && infrahqConfig.forge.remotePrivateHosts)
}

function targetOf(server: ServerCtx): RemoteTarget {
  const data = server.row.data
  ensureServerKey(server)
  return {
    host: server.native.ipv4,
    port: Number(data.ssh_port ?? 22),
    user: String(data.ssh_user ?? 'root'),
    privateKey: unseal(data.local_private_key_sealed),
    hostKey: String(data.host_key ?? ''),
  }
}

const queues = new Map<number, Promise<unknown>>()
const inFlight = new Set<Promise<unknown>>()

/** Run `work` after everything already queued for this server. */
function enqueue<T>(serverId: number, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(serverId) ?? Promise.resolve()).then(work, work)
  const settled = next.catch(() => {})
  queues.set(serverId, settled)
  inFlight.add(settled)
  void settled.then(() => {
    inFlight.delete(settled)
    if (queues.get(serverId) === settled)
      queues.delete(serverId)
  })
  return next
}

/** Resolves once nothing is queued or running for any server. For tests and for scripts that exit. */
export async function remoteSettled(): Promise<void> {
  while (inFlight.size)
    await Promise.all([...inFlight])
}

/** The server as it is now: queued work runs after the request that asked for it has gone. */
function refresh(server: ServerCtx): void {
  server.row = getRecordById(server.row.id) ?? server.row
}

function patchServer(server: ServerCtx, data: Record<string, any>): void {
  server.row = patchRecord(server.row.id, { data }) ?? server.row
}

async function execute(server: ServerCtx, script: string, timeoutMs: number): Promise<RemoteResult> {
  refresh(server)
  const result = await (injected ?? sshRunner)(targetOf(server), script, timeoutMs)
  if (result.hostKey && result.hostKey !== server.row.data.host_key)
    patchServer(server, { host_key: result.hostKey })
  return result
}

/** How long to wait before each try at reaching a new server: about eight minutes in all. */
const LINK_DELAYS = [0, 5, 10, 20, 30, 60, 60, 60, 120, 120]

function setLink(server: ServerCtx, state: LinkState, error: string | null, teamId: string): void {
  patchServer(server, { link: state, link_error: error, link_checked_at: timestamp() })
  const status = state === 'connected' ? 'running' : state === 'pending' ? 'provisioning' : 'degraded'
  updateServer(server.native.id, { status }, teamId)
  server.native.status = status
}

/**
 * Reach the server and prepare it, trying again while the owner is still
 * installing the key. `prepare` is the provisioning script; it runs once the
 * connection works, and the server is ready when it succeeds.
 */
export function link(call: ForgeCall, server: ServerCtx, prepare: string): void {
  const teamId = call.org.teamId
  ensureServerKey(server)
  setLink(server, 'pending', null, teamId)
  const event = insertRecord({
    teamId,
    kind: 'event',
    serverId: server.id,
    name: `Provisioning server ${server.native.name}.`,
    data: { ran_as: 'root', initiated_by: call.ctx.actorEmail, output: `Waiting to reach ${server.native.ipv4}.` },
  })
  const delays = injected ? [0] : LINK_DELAYS
  void enqueue(server.id, async () => {
    let last: RemoteResult | null = null
    for (const delay of delays) {
      if (delay)
        await new Promise(resolve => setTimeout(resolve, delay * 1000))
      last = await execute(server, 'echo connected', 20_000)
      if (last.ok)
        break
    }
    if (!last?.ok) {
      const reason = last?.output || 'The server could not be reached.'
      setLink(server, 'failed', reason, teamId)
      patchRecord(event.id, { data: { output: `Could not connect to ${server.native.ipv4}.\n${reason}\nFinished at ${timestamp()}.` } })
      return
    }
    const result = await execute(server, prepare, 15 * 60_000)
    setLink(server, result.ok ? 'connected' : 'failed', result.ok ? null : `Provisioning exited with code ${result.exitCode}.`, teamId)
    patchRecord(event.id, { data: { output: `${result.output}\nFinished at ${timestamp()}.` } })
  })
}

// ---------------------------------------------------------------------------
// Doing something on a server
// ---------------------------------------------------------------------------

export interface RemoteAction {
  siteId?: number
  /** The script to run as root. A function, so a bad value fails the action, not the request. */
  script: () => string
  timeoutMs?: number
  /** Told how it went, once it has. */
  done?: (result: RemoteResult) => void
}

function eventRow(call: ForgeCall, serverId: number, description: string, output: string, siteId = 0): ForgeRow {
  return insertRecord({
    teamId: call.org.teamId,
    kind: 'event',
    serverId,
    siteId,
    name: description,
    data: { ran_as: 'forge', initiated_by: call.ctx.actorEmail, output },
  })
}

/**
 * Record that something was done to a server and, when the server is linked,
 * do it. Returns whether it was handed to the machine: a caller that keeps a
 * status sets `installing` only then.
 */
export function act(call: ForgeCall, server: ServerCtx, description: string, action?: RemoteAction): boolean {
  if (!action || !isLinked(server) || !remoteEnabled()) {
    eventRow(call, server.id, description, `${description}\nFinished at ${timestamp()}.`, action?.siteId)
    return false
  }
  const event = eventRow(call, server.id, description, `${description}\nQueued at ${timestamp()}.`, action.siteId)
  void enqueue(server.id, async () => {
    let result: RemoteResult
    try {
      refresh(server)
      if (server.row.data.link !== 'connected')
        result = { ok: false, exitCode: 255, output: `The server is not connected: ${server.row.data.link_error ?? 'it has not been reached yet'}.`, durationMs: 0 }
      else
        result = await execute(server, action.script(), action.timeoutMs ?? 120_000)
    }
    catch (error) {
      result = { ok: false, exitCode: 1, output: error instanceof Error ? error.message : String(error), durationMs: 0 }
    }
    patchRecord(event.id, { data: { output: `${result.output}\n${result.ok ? 'Finished' : `Failed with code ${result.exitCode}`} at ${timestamp()}.`.trimStart() } })
    try {
      action.done?.(result)
    }
    catch {
      // What happened on the server is already recorded on the event.
    }
  })
  return true
}

/**
 * Read something off a linked server now: a log, a status. `null` when the
 * server is not linked or could not be read, so the caller falls back to
 * what it has stored.
 */
export async function readRemote(server: ServerCtx, script: string, timeoutMs = 20_000): Promise<string | null> {
  if (!isLinked(server) || !remoteEnabled())
    return null
  refresh(server)
  if (server.row.data.link !== 'connected')
    return null
  const result = await enqueue(server.id, () => execute(server, script, timeoutMs))
  return result.ok ? result.output : null
}
