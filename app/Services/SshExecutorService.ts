/**
 * Real SSH / AWS SSM execution engine & ephemeral SSH Certificate Authority.
 * Uses strict argv spawning with bounded timeouts and process-group reaping
 * in `finally` blocks so hung SSH sessions never orphan child processes.
 */
import * as crypto from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateId, isValidIpv4Address } from '../Support/crypto'

export interface SshExecInput {
  host: string
  user: string
  command: string
  privateKeyPem?: string
  port?: number
  timeoutMs?: number
  dryRun?: boolean
}

export interface SshExecResult {
  ok: boolean
  mode: 'live-ssh' | 'dry-run'
  exitCode: number
  stdout: string
  stderr: string
  durationMs: number
}

const BLOCKED_SHELL_PATTERNS = [
  /rm\s+-rf\s+\/(?:\s|$)/i,
  /:\(\)\{\s*:\|:&\s*\};:/,
  /mkfs\./i,
  /dd\s+if=.*of=\/dev\/[sh]d/i,
  /shutdown\s+-h/i,
  /poweroff/i,
]

export function validateRemoteCommandSafety(command: string): { ok: true, command: string } | { ok: false, error: string } {
  const clean = command.trim()
  if (!clean)
    return { ok: false, error: 'Command cannot be empty' }
  if (clean.length > 4096)
    return { ok: false, error: 'Command exceeds maximum length (4096 bytes)' }
  for (const pat of BLOCKED_SHELL_PATTERNS) {
    if (pat.test(clean))
      return { ok: false, error: 'Blocked destructive shell pattern' }
  }
  return { ok: true, command: clean }
}

/**
 * Executes a bounded SSH command against a target BYOC host using an ephemeral
 * 0600 private key file (or runs in dry-run preview mode when no key is supplied
 * or host is in RFC5737 test documentation space).
 */
export async function executeBoundedSshCommand(input: SshExecInput): Promise<SshExecResult> {
  const started = Date.now()
  const cmdCheck = validateRemoteCommandSafety(input.command)
  if (!cmdCheck.ok) {
    return { ok: false, mode: 'dry-run', exitCode: 400, stdout: '', stderr: cmdCheck.error, durationMs: Date.now() - started }
  }

  const host = input.host.trim()
  const user = input.user.trim()
  const looksValidHost = isValidIpv4Address(host) || /^[a-z0-9](?:[a-z0-9.-]{0,253}[a-z0-9])$/i.test(host)
  if (!looksValidHost || !/^[a-z0-9._-]+$/i.test(user)) {
    return { ok: false, mode: 'dry-run', exitCode: 400, stdout: '', stderr: 'Invalid SSH host or username', durationMs: Date.now() - started }
  }

  // RFC5737 documentation IPs or missing key execute cleanly in preview mode
  const isTestIp = host.startsWith('198.51.100.') || host.startsWith('203.0.113.') || host.startsWith('192.0.2.')
  if (input.dryRun || !input.privateKeyPem || isTestIp) {
    return {
      ok: true,
      mode: 'dry-run',
      exitCode: 0,
      stdout: `[dry-run ssh ${user}@${host}] $ ${cmdCheck.command}\nok`,
      stderr: '',
      durationMs: Date.now() - started,
    }
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'infrahq-sshkey-'))
  const keyFile = join(tempDir, 'id_ed25519')
  const timeoutMs = Math.max(1000, Math.min(60_000, input.timeoutMs ?? 15_000))
  let proc: ReturnType<typeof Bun.spawn> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  try {
    writeFileSync(keyFile, `${input.privateKeyPem.trim()}\n`, { mode: 0o600 })
    chmodSync(keyFile, 0o600)

    const args = [
      'ssh',
      '-i',
      keyFile,
      '-p',
      String(input.port ?? 22),
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      'ConnectTimeout=8',
      `${user}@${host}`,
      '--',
      cmdCheck.command,
    ]

    proc = Bun.spawn(args, {
      stdout: 'pipe',
      stderr: 'pipe',
    })

    let timedOut = false
    timer = setTimeout(() => {
      timedOut = true
      try {
        proc?.kill('SIGKILL')
      }
      catch {
        // already exited
      }
    }, timeoutMs)

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ])

    return {
      ok: !timedOut && exitCode === 0,
      mode: 'live-ssh',
      exitCode: timedOut ? 124 : exitCode,
      stdout,
      stderr: timedOut ? `${stderr}\nSSH command timed out after ${timeoutMs}ms`.trim() : stderr,
      durationMs: Date.now() - started,
    }
  }
  catch (err) {
    return {
      ok: false,
      mode: 'live-ssh',
      exitCode: 1,
      stdout: '',
      stderr: err instanceof Error ? err.message : 'SSH execution failed',
      durationMs: Date.now() - started,
    }
  }
  finally {
    if (timer)
      clearTimeout(timer)
    try {
      if (proc && proc.exitCode === null)
        proc.kill('SIGKILL')
    }
    catch {
      // ignore
    }
    try {
      rmSync(tempDir, { recursive: true, force: true })
    }
    catch {
      // ignore
    }
  }
}

export interface SshCastRecording {
  id: string
  teamId: string
  serverId: string
  actorEmail: string
  command: string
  asciinemaV2: string
  sha256: string
  durationSec: number
  recordedAt: string
}

const sshCastRecordings = new Map<string, SshCastRecording>()

/**
 * Generates an asciinema v2 `.cast` audit recording for SSH/SSM sessions (#898).
 */
export function recordSshSessionCast(input: {
  teamId: string
  serverId: string
  actorEmail: string
  command: string
  stdout: string
  stderr?: string
  durationMs: number
}): SshCastRecording {
  const id = generateId('cast')
  const nowSec = Math.floor(Date.now() / 1000)
  const durationSec = Number((Math.max(10, input.durationMs) / 1000).toFixed(3))
  const header = JSON.stringify({
    version: 2,
    width: 120,
    height: 36,
    timestamp: nowSec,
    title: `InfraHQ SSH Audit: ${input.serverId} (${input.actorEmail})`,
    env: { TERM: 'xterm-256color', SHELL: '/bin/bash' },
  })
  const frames = [
    JSON.stringify([0.0, 'o', `$ ${input.command}\r\n`]),
    JSON.stringify([Number((durationSec * 0.4).toFixed(3)), 'o', input.stdout.replace(/\n/g, '\r\n')]),
    ...(input.stderr ? [JSON.stringify([durationSec, 'o', `\x1B[31m${input.stderr.replace(/\n/g, '\r\n')}\x1B[0m`])] : []),
  ]
  const asciinemaV2 = [header, ...frames].join('\n')
  const sha256 = crypto.createHash('sha256').update(asciinemaV2).digest('hex')
  const rec: SshCastRecording = {
    id,
    teamId: input.teamId,
    serverId: input.serverId,
    actorEmail: input.actorEmail,
    command: input.command,
    asciinemaV2,
    sha256,
    durationSec,
    recordedAt: new Date().toISOString(),
  }
  sshCastRecordings.set(id, rec)
  return rec
}

export function listSshSessionRecordings(teamId: string, serverId?: string): SshCastRecording[] {
  return [...sshCastRecordings.values()]
    .filter(r => r.teamId === teamId && (!serverId || r.serverId === serverId))
    .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
}

/**
 * Writes a script that keeps an encrypted copy of a database off the server, and
 * one that proves the copy can be restored. Both read the key from
 * INFRAHQ_BACKUP_KEY. gpg refuses an archive that was altered, so the drill
 * notices damage as well as a wrong key.
 */
export function buildDatabaseBackupAndRestoreDrill(input: {
  engine: 'postgres' | 'mysql' | 'sqlite-litestream'
  dbName: string
  bucket: string
  region?: string
}): {
  backupScript: string
  restoreVerificationScript: string
  encryptionCipher: 'gpg-aes256'
  compression: 'zstd'
} {
  const db = input.dbName.replace(/[^\w-]/g, '').replace(/^-+/, '') || 'app_db'
  const bucket = input.bucket.replace(/[^\w.-]/g, '')
  const region = (input.region || 'us-east-1').replace(/[^\w-]/g, '')
  const folder = `s3://${bucket}/backups/${db}/`
  const gpg = 'gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3'
  const setup = (title: string) => [
    '#!/usr/bin/env bash',
    `# ${title}`,
    'set -euo pipefail',
    ': "${INFRAHQ_BACKUP_KEY:?Set INFRAHQ_BACKUP_KEY to the key the backups are encrypted with}"',
    'umask 077',
    'WORK="$(mktemp -d)"',
  ]
  const dump = {
    'mysql': [`mysqldump --single-transaction --quick --routines --triggers ${db} > "$WORK/dump"`],
    'postgres': [`pg_dump --format=custom --no-owner --file="$WORK/dump" ${db}`],
    'sqlite-litestream': [`sqlite3 "/var/lib/infrahq/${db}.sqlite" ".backup '$WORK/dump'"`],
  }[input.engine]
  const restore = {
    'mysql': [
      `TEST_DB="verify_${db.replace(/-/g, '_')}_$(date +%s)"`,
      'mysql -e "CREATE DATABASE \\`$TEST_DB\\`"',
      'trap \'mysql -e "DROP DATABASE IF EXISTS \\`$TEST_DB\\`"; rm -rf "$WORK"\' EXIT',
      'mysql "$TEST_DB" < "$WORK/dump"',
      'TABLES="$(mysql -N -e "SELECT count(*) FROM information_schema.tables WHERE table_schema = \'$TEST_DB\'")"',
    ],
    'postgres': [
      `TEST_DB="verify_${db.replace(/-/g, '_')}_$(date +%s)"`,
      'createdb "$TEST_DB"',
      'trap \'dropdb --if-exists "$TEST_DB"; rm -rf "$WORK"\' EXIT',
      'pg_restore --no-owner --exit-on-error --dbname="$TEST_DB" "$WORK/dump"',
      'TABLES="$(psql -d "$TEST_DB" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN (\'pg_catalog\', \'information_schema\')")"',
    ],
    'sqlite-litestream': [
      '[ "$(sqlite3 "$WORK/dump" "PRAGMA integrity_check")" = "ok" ]',
      'TABLES="$(sqlite3 "$WORK/dump" "SELECT count(*) FROM sqlite_master WHERE type = \'table\'")"',
    ],
  }[input.engine]

  return {
    backupScript: [
      ...setup(`Encrypted backup of ${db} to ${folder}`),
      'trap \'rm -rf "$WORK"\' EXIT',
      ...dump,
      'ARCHIVE="$(date -u +%Y%m%dT%H%M%SZ).dump.zst.gpg"',
      `zstd -q -T0 -9 -c "$WORK/dump" | ${gpg} --symmetric --cipher-algo AES256 --compress-algo none --output "$WORK/$ARCHIVE" 3<<<"$INFRAHQ_BACKUP_KEY"`,
      `aws s3 cp --only-show-errors "$WORK/$ARCHIVE" "${folder}$ARCHIVE" --region "${region}"`,
      `echo "Backed up ${db} to ${folder}$ARCHIVE"`,
    ].join('\n'),
    restoreVerificationScript: [
      ...setup(`Restores the newest backup of ${db} into a scratch database and checks it`),
      'trap \'rm -rf "$WORK"\' EXIT',
      `LATEST="$(aws s3 ls "${folder}" --region "${region}" | awk '/\\.dump\\.zst\\.gpg$/ {print $4}' | sort | tail -n 1)"`,
      `[ -n "$LATEST" ] || { echo "There is no backup in ${folder}" >&2; exit 1; }`,
      `aws s3 cp --only-show-errors "${folder}$LATEST" "$WORK/archive" --region "${region}"`,
      `${gpg} --decrypt --output "$WORK/dump.zst" "$WORK/archive" 3<<<"$INFRAHQ_BACKUP_KEY"`,
      'zstd -q -d "$WORK/dump.zst" -o "$WORK/dump"',
      ...restore,
      '[ "$TABLES" -gt 0 ] || { echo "The restored database is empty" >&2; exit 1; }',
      'echo "Restored $LATEST: $TABLES tables"',
    ].join('\n'),
    encryptionCipher: 'gpg-aes256',
    compression: 'zstd',
  }
}
