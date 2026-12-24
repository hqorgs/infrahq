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
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import infrahqConfig from '../../../../config/infrahq'
import { isValidIpv4Address } from '../../../Support/crypto'
import { updateDeploymentStatus, updateServer } from '../../../Support/state-store'
import { PersistentCompatStore } from '../CompatStore'
import { getRecordById, insertRecord, patchRecord, recordsInStatus, recordsWhereData, seal, timestamp, unseal } from './store'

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

/** `onOutput` is given everything printed so far, each time there is more. */
export type RemoteRunner = (target: RemoteTarget, script: string, timeoutMs: number, onOutput?: (soFar: string) => void) => Promise<RemoteResult>

const USER = /^[a-z_][a-z0-9_-]{0,31}$/

const KEPT_HEAD = 32 * 1024
const KEPT_TAIL = 224 * 1024

/**
 * What a script printed, kept within a quarter of a megabyte however much
 * that was: the beginning, where it says what it set out to do, and the
 * end, where it says how that went.
 */
export class Captured {
  private head = ''
  private tail = ''
  private dropped = 0

  add(text: string): void {
    if (this.head.length < KEPT_HEAD) {
      const room = KEPT_HEAD - this.head.length
      this.head += text.slice(0, room)
      text = text.slice(room)
    }
    if (!text)
      return
    this.tail += text
    if (this.tail.length > KEPT_TAIL * 2) {
      this.dropped += this.tail.length - KEPT_TAIL
      this.tail = this.tail.slice(-KEPT_TAIL)
    }
  }

  text(): string {
    const over = Math.max(0, this.tail.length - KEPT_TAIL)
    const dropped = this.dropped + over
    if (!dropped)
      return this.head + this.tail
    return `${this.head}\n[${dropped} characters left out]\n${over ? this.tail.slice(over) : this.tail}`
  }
}

async function drain(stream: ReadableStream<Uint8Array>, sink: (text: string) => void): Promise<void> {
  const decoder = new TextDecoder()
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>)
    sink(decoder.decode(chunk, { stream: true }))
}

// One connection per server is kept open for a minute after its last use and
// shared by whatever runs next, so a run of changes to one server pays for
// one handshake, not one each.
let controlDir: string | null = null

function closeConnections(): void {
  if (!controlDir)
    return
  try {
    for (const name of readdirSync(controlDir))
      Bun.spawnSync(['ssh', '-o', `ControlPath=${join(controlDir, name)}`, '-O', 'exit', 'infrahq'], { stdout: 'ignore', stderr: 'ignore' })
  }
  catch {
    // They close by themselves a minute after their last use.
  }
  rmSync(controlDir, { recursive: true, force: true })
  controlDir = null
}

function controlPath(target: RemoteTarget): string | null {
  if (!infrahqConfig.forge.sshReuse)
    return null
  if (!controlDir) {
    // A socket's path has to fit in about a hundred bytes, and a Mac's
    // temporary directory alone is half of that.
    controlDir = mkdtempSync(join(tmpdir().length <= 40 ? tmpdir() : '/tmp', 'ihq-'))
    process.once('exit', closeConnections)
  }
  // Named for the key as well: after a server's key is replaced the next
  // connection is a new one, and so proves the new key works.
  return join(controlDir, createHash('sha256').update(`${target.user}@${target.host}:${target.port}\n${target.privateKey}`).digest('hex').slice(0, 24))
}

const MUX_TROUBLE = /mux_client|control socket|controlsocket|multiplex|session open refused/i

async function ssh(target: RemoteTarget, script: string, timeoutMs: number, onOutput: ((soFar: string) => void) | undefined, shared: string | null): Promise<RemoteResult> {
  const started = Date.now()
  const dir = mkdtempSync(join(tmpdir(), 'infrahq-forge-'))
  const keyFile = join(dir, 'key')
  const knownHosts = join(dir, 'known_hosts')
  let proc: ReturnType<typeof Bun.spawn> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    writeFileSync(keyFile, openSshPrivateKey(target.privateKey), { mode: 0o600 })
    writeFileSync(knownHosts, target.hostKey, { mode: 0o600 })
    const seconds = Math.max(1, Math.ceil(timeoutMs / 1000))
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
      ...(shared ? ['-o', 'ControlMaster=auto', '-o', `ControlPath=${shared}`, '-o', 'ControlPersist=60'] : ['-o', 'ControlPath=none']),
      '-F',
      '/dev/null',
      `${target.user}@${target.host}`,
      '--',
      // The whole script is read before any of it runs. Fed to `bash -s`, a
      // command in it that reads its input (apt, git, a deploy script) would
      // swallow the lines after it, and the rest would silently not happen.
      //
      // The server keeps the time itself: when this side gives up, closing
      // the connection does not stop what was started over it, and a script
      // that hung would hold its place on the machine for good.
      `${target.user === 'root' ? '' : 'sudo -n '}timeout --kill-after=10 ${seconds} bash -c 'eval "$(cat)"'`,
    ], { stdin: Buffer.from(script), stdout: 'pipe', stderr: 'pipe' })
    let timedOut = false
    timer = setTimeout(() => {
      timedOut = true
      proc?.kill('SIGKILL')
    }, timeoutMs + 20_000)
    const printed = new Captured()
    const complaints = new Captured()
    const reading = Promise.all([
      drain(proc.stdout as ReadableStream<Uint8Array>, (text) => {
        printed.add(text)
        onOutput?.(printed.text())
      }),
      drain(proc.stderr as ReadableStream<Uint8Array>, text => complaints.add(text)),
    ]).catch(() => {})
    const exitCode = await proc.exited
    // Both pipes close when ssh exits. Should something else be holding one
    // open, what has arrived a second later is all there will be.
    await Promise.race([reading, new Promise(resolve => setTimeout(resolve, 1000))])
    if (exitCode === 124)
      timedOut = true
    const output = [printed.text().trimEnd(), complaints.text().trimEnd(), timedOut ? `Timed out after ${seconds}s.` : ''].filter(Boolean).join('\n')
    return { ok: !timedOut && exitCode === 0, exitCode: timedOut ? 124 : exitCode, output, durationMs: Date.now() - started, hostKey: readFileSync(knownHosts, 'utf8') || target.hostKey }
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

/**
 * Run a script on the target as root, fed to bash on standard input so no
 * part of it passes through a shell on this side. The host key is pinned on
 * first use: a later connection to a different key is refused by ssh.
 */
export const sshRunner: RemoteRunner = async (target, script, timeoutMs, onOutput) => {
  if (!isValidIpv4Address(target.host) || !USER.test(target.user))
    return { ok: false, exitCode: 255, output: 'Invalid SSH host or user.', durationMs: 0 }
  const shared = controlPath(target)
  const result = await ssh(target, script, timeoutMs, onOutput, shared)
  // 255 from ssh itself means nothing ran. When what failed was the shared
  // connection (too many sessions on it, a socket left by a dead process),
  // a connection of its own still works.
  if (shared && result.exitCode === 255 && MUX_TROUBLE.test(result.output))
    return ssh(target, script, timeoutMs, onOutput, null)
  return result
}

let injected: RemoteRunner | null = null

/** Replace ssh with something else, for a test. `null` puts ssh back. */
export function setRemoteRunner(runner: RemoteRunner | null): void {
  injected = runner
}

/** Whether any machine is contacted at all. Never under test, unless the test supplies the runner. */
export function remoteEnabled(): boolean {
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

async function execute(server: ServerCtx, script: string, timeoutMs: number, onOutput?: (soFar: string) => void): Promise<RemoteResult> {
  refresh(server)
  const result = await (injected ?? sshRunner)(targetOf(server), script, timeoutMs, onOutput)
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

/** Who is doing something to a server, and for which team. A Forge API call is one. */
export interface Actor { org: { teamId: string }, ctx: { actorEmail: string } }

/** What to put right if the process ends before the work does. */
export interface Unfinished {
  /** Records to change: a resource left `installing` becomes `failed`. */
  records?: Array<{ id: number, status?: string | null, data?: Record<string, any> }>
  /** A deployment to mark failed. */
  deployment?: { id: string, teamId: string }
}

export interface RemoteAction {
  siteId?: number
  /** The script to run as root. A function, so a bad value fails the action, not the request. */
  script: () => string
  timeoutMs?: number
  /** Given what has been printed so far, about once a second while it runs. */
  progress?: (soFar: string) => void
  /** Told how it went, once it has. */
  done?: (result: RemoteResult) => void
  /** Kept with the event, and applied by the next process if this one never calls `done`. */
  unfinished?: Unfinished
}

function eventRow(call: Actor, serverId: number, description: string, output: string, siteId = 0, open?: Unfinished): ForgeRow {
  return insertRecord({
    teamId: call.org.teamId,
    kind: 'event',
    serverId,
    siteId,
    name: description,
    status: open ? 'queued' : null,
    data: { ran_as: 'forge', initiated_by: call.ctx.actorEmail, output, ...(open ? { unfinished: open, worker: WORKER } : {}) },
  })
}

/** The events this process has queued or running. */
const mine = new Set<number>()

/**
 * The API and the scheduler both work on servers, each from its own process.
 * One that has work in hand says so every few seconds, so the other does not
 * take that work for something a dead process left behind.
 */
const WORKER = randomUUID()
const BEAT_MS = 15_000
const workers = new PersistentCompatStore<number>('forge:workers')
let beating: ReturnType<typeof setInterval> | null = null

function keepBeating(): void {
  if (beating)
    return
  workers.set(WORKER, Date.now())
  beating = setInterval(() => workers.set(WORKER, Date.now()), BEAT_MS)
  beating.unref()
}

function stopBeating(): void {
  if (!beating || mine.size)
    return
  clearInterval(beating)
  beating = null
  workers.delete(WORKER)
}

/** The processes heard from lately. The others are forgotten. */
function workersAlive(): Set<string> {
  const alive = new Set<string>()
  for (const [worker, at] of workers.entries()) {
    if (at > Date.now() - BEAT_MS * 4)
      alive.add(worker)
    else
      workers.delete(worker)
  }
  return alive
}

const cancelled = new Set<number>()

/** How many tasks one server may have waiting. Past this a caller is asking faster than the machine works. */
export const QUEUE_LIMIT = 200
const waiting = new Map<number, number>()

/** Whether this server already has as much waiting as it may. */
export function queueFull(server: ServerCtx): boolean {
  return (waiting.get(server.id) ?? 0) >= QUEUE_LIMIT
}

/** Where a running task's process group is written on the server, so it can be stopped. */
function taskFile(eventId: number): string {
  return `/run/infrahq-task-${eventId}`
}

/**
 * Record that something was done to a server and, when the server is linked,
 * do it. Returns the event's id when it was handed to the machine and 0 when
 * it was only recorded: a caller that keeps a status sets `installing` only
 * for the first.
 */
export function act(call: Actor, server: ServerCtx, description: string, action?: RemoteAction): number {
  if (!action || !isLinked(server) || !remoteEnabled()) {
    const nothingRun = action ? `\nInfraHQ is not connected to ${server.native.name}, so this was recorded and nothing was run.` : ''
    eventRow(call, server.id, description, `${description}${nothingRun}\nFinished at ${timestamp()}.`, action?.siteId)
    return 0
  }
  const event = eventRow(call, server.id, description, `${description}\nQueued at ${timestamp()}.`, action.siteId, action.unfinished ?? {})
  mine.add(event.id)
  keepBeating()
  waiting.set(server.id, (waiting.get(server.id) ?? 0) + 1)
  void enqueue(server.id, async () => {
    let result: RemoteResult
    try {
      refresh(server)
      if (cancelled.has(event.id)) {
        result = { ok: false, exitCode: 130, output: 'Cancelled before it started.', durationMs: 0 }
      }
      else if (server.row.data.link !== 'connected') {
        result = { ok: false, exitCode: 255, output: `The server is not connected: ${server.row.data.link_error ?? 'it has not been reached yet'}.`, durationMs: 0 }
      }
      else {
        patchRecord(event.id, { status: 'running' })
        let shown = 0
        const file = taskFile(event.id)
        // The script's process group, which `timeout` leads, written where a
        // cancellation can find it.
        const script = `echo "$(ps -o pgid= -p $$ | tr -d ' ')" > ${file}\ntrap 'rm -f ${file}' EXIT\n${action.script()}`
        result = await execute(server, script, action.timeoutMs ?? 120_000, (soFar) => {
          const now = Date.now()
          if (now - shown < 1000)
            return
          shown = now
          patchRecord(event.id, { data: { output: soFar } })
          try {
            action.progress?.(soFar)
          }
          catch {
            // Showing progress must not be what stops the work.
          }
        })
        if (cancelled.has(event.id))
          result = { ...result, ok: false, exitCode: 130, output: `${result.output}\nCancelled.`.trimStart() }
      }
    }
    catch (error) {
      result = { ok: false, exitCode: 1, output: error instanceof Error ? error.message : String(error), durationMs: 0 }
    }
    patchRecord(event.id, {
      status: null,
      data: { unfinished: undefined, output: `${result.output}\n${result.ok ? 'Finished' : `Failed with code ${result.exitCode}`} at ${timestamp()}.`.trimStart() },
    })
    mine.delete(event.id)
    stopBeating()
    cancelled.delete(event.id)
    const left = (waiting.get(server.id) ?? 1) - 1
    if (left > 0)
      waiting.set(server.id, left)
    else
      waiting.delete(server.id)
    try {
      action.done?.(result)
    }
    catch (error) {
      // What happened on the server is already recorded on the event. What
      // the task was tracking still has to leave `installing`, or it would
      // read that way for ever.
      if (action.unfinished)
        settleUnfinished(action.unfinished)
      patchRecord(event.id, { data: { output: `${String(getRecordById(event.id)?.data.output ?? '')}
InfraHQ could not record the result: ${error instanceof Error ? error.message : String(error)}` } })
    }
  })
  return event.id
}

/**
 * Stop a task: one still waiting never starts, and one that is running has
 * its whole process group ended on the server. Its `done` is still called,
 * with exit code 130. Returns whether there was anything to stop.
 */
export async function cancelRemote(server: ServerCtx, eventId: number): Promise<boolean> {
  if (!mine.has(eventId))
    return false
  cancelled.add(eventId)
  const file = taskFile(eventId)
  // Not queued behind the task it is stopping.
  await execute(server, `set -u\ngroup=$(cat ${file} 2>/dev/null || true)\n[ -n "$group" ] && kill -TERM -- "-$group" 2>/dev/null\nexit 0\n`, 20_000).catch(() => null)
  return true
}

const reading = new Map<number, number>()

/** A server's connection carries ten sessions at once by default; the queue's own work is one of them. */
const READS_AT_ONCE = 4

/**
 * Read something off a linked server now: a log, a status. `null` when the
 * server is not linked or could not be read, so the caller falls back to
 * what it has stored.
 *
 * A read does not wait its turn behind the server's queued work: a log has
 * to be readable while the deployment that is writing it runs.
 */
export async function readRemote(server: ServerCtx, script: string, timeoutMs = 20_000): Promise<string | null> {
  if (!isLinked(server) || !remoteEnabled())
    return null
  refresh(server)
  if (server.row.data.link !== 'connected')
    return null
  const now = reading.get(server.id) ?? 0
  if (now >= READS_AT_ONCE)
    return null
  reading.set(server.id, now + 1)
  try {
    const result = await execute(server, script, timeoutMs)
    return result.ok ? result.output : null
  }
  catch {
    return null
  }
  finally {
    const left = (reading.get(server.id) ?? 1) - 1
    if (left > 0)
      reading.set(server.id, left)
    else
      reading.delete(server.id)
  }
}

// ---------------------------------------------------------------------------
// After a restart
// ---------------------------------------------------------------------------

let recovered = false
let lookAgainAt = 0

/**
 * Close the books on work a previous process started and never finished.
 *
 * The queue lives in memory, so a restart loses it: a deployment in the
 * middle of its script, a database waiting its turn. Left alone those would
 * read `deploying` and `installing` for ever, and a site that reads
 * `deploying` is refused its next deployment. Each such task is marked as
 * interrupted, and whatever it was tracking is put into the state its
 * `unfinished` note names.
 *
 * Whether the script got to the end on the server is not known, and the
 * records say failed rather than guess. Everything here can be asked for
 * again.
 *
 * Runs on the first request, and again every few minutes in case the other
 * process is gone. Returns how many tasks it closed.
 */
/** Put what a task was tracking into the state its note names: failed, as a rule. */
function settleUnfinished(note: Unfinished): void {
  for (const record of note.records ?? [])
    patchRecord(record.id, { status: record.status, data: record.data })
  if (note.deployment)
    updateDeploymentStatus(note.deployment.id, { status: 'failed', finishedAt: new Date().toISOString() }, note.deployment.teamId)
}

export function recoverInterrupted(again = false): number {
  if (!again && Date.now() < lookAgainAt)
    return 0
  const first = !recovered || again
  recovered = true
  lookAgainAt = Date.now() + 5 * 60_000
  let closed = 0
  const alive = workersAlive()
  for (const event of recordsInStatus('event', ['queued', 'running'])) {
    if (mine.has(event.id))
      continue
    if (event.data.worker !== WORKER && alive.has(event.data.worker)) {
      lookAgainAt = Date.now() + BEAT_MS * 4
      continue
    }
    settleUnfinished((event.data.unfinished ?? {}) as Unfinished)
    const was = event.status === 'running' ? 'while this was running' : 'before this started'
    patchRecord(event.id, {
      status: null,
      data: { unfinished: undefined, output: `${String(event.data.output ?? '')}\nInterrupted: InfraHQ restarted ${was}. Whether it finished on the server is not known.`.trimStart() },
    })
    closed++
  }
  // Only the API connects to servers, so after its first look these are its own.
  for (const row of first ? recordsWhereData('server', 'link', 'pending') : []) {
    if (queues.has(row.id))
      continue
    patchRecord(row.id, { data: { link: 'failed', link_error: 'InfraHQ restarted while it was connecting. Update the server to try again.', link_checked_at: timestamp() } })
    if (row.nativeId)
      updateServer(row.nativeId, { status: 'degraded' }, row.teamId)
    closed++
  }
  return closed
}
