/**
 * SSH certificates that expire by themselves, so nobody's key has to live on a server.
 *
 * Every server has its own certificate authority: a certificate signed for one is
 * worth nothing on another. The server has to trust its authority once, and
 * `trustCommand` does that.
 */
import type { ServerRecord } from '../Support/state-store'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decryptString, encryptString, generateId } from '../Support/crypto'
import { getOverrideValue, setOverride } from '../Support/state-store'

const NAMESPACE = 'ssh-ca'
const PUBLIC_KEY = /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+={0,2}(?: [^\r\n]*)?$/
const LOGIN = /^[a-z_][\w-]{0,31}$/i

export interface SshCertificate {
  certId: string
  principal: string
  validBefore: string
  ttlHours: number
  caPublicKey: string
  /** Goes next to the private key, as `<key>-cert.pub`. */
  certificate: string
  sshCommand: string
  /** Run once on the server, as root, so that it accepts certificates like this one. */
  trustCommand: string
}

function keygen(args: string[]): void {
  const run = spawnSync('ssh-keygen', ['-q', ...args], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] })
  if (run.status !== 0)
    throw new Error(run.error ? 'ssh-keygen is not installed where InfraHQ runs.' : `ssh-keygen: ${run.stderr.trim().split('\n').pop()}`)
}

export function issueSshCertificate(input: {
  server: Pick<ServerRecord, 'id' | 'ipv4' | 'sshUser'>
  teamId: string
  actorEmail: string
  publicKey: string
  ttlHours?: number
}): { ok: true, certificate: SshCertificate } | { ok: false, status: number, error: string } {
  const { server } = input
  const publicKey = input.publicKey.trim()
  if (!PUBLIC_KEY.test(publicKey))
    return { ok: false, status: 422, error: 'Send your SSH public key, the line in ~/.ssh/id_ed25519.pub.' }
  if (!LOGIN.test(server.sshUser))
    return { ok: false, status: 422, error: 'The server has no usable SSH login.' }
  if (!server.ipv4)
    return { ok: false, status: 409, error: 'The server has no address yet.' }
  const hours = Number(input.ttlHours ?? 4)
  const ttlHours = Number.isFinite(hours) ? Math.max(1, Math.min(12, Math.round(hours))) : 4

  const dir = mkdtempSync(join(tmpdir(), 'ihq-ca-'))
  try {
    chmodSync(dir, 0o700)
    const ca = join(dir, 'ca')
    const stored = getOverrideValue(NAMESPACE, server.id, input.teamId)
    if (stored) {
      writeFileSync(ca, decryptString(stored), { mode: 0o600 })
    }
    else {
      keygen(['-t', 'ed25519', '-N', '', '-C', `infrahq-ca-${server.id}`, '-f', ca])
      setOverride(NAMESPACE, server.id, encryptString(readFileSync(ca, 'utf8')), input.teamId)
    }
    const derived = spawnSync('ssh-keygen', ['-y', '-f', ca], { encoding: 'utf8', timeout: 10_000 })
    const caPublicKey = derived.stdout.trim().split(' ').slice(0, 2).join(' ')

    const certId = generateId('sshcert')
    const user = join(dir, 'user.pub')
    writeFileSync(user, `${publicKey}\n`)
    const issuedAt = Date.now()
    // The minute before allows for a server whose clock runs a little behind.
    keygen(['-s', ca, '-I', `${certId}:${input.actorEmail.replace(/[^\w.@+-]/g, '')}`, '-n', server.sshUser, '-V', `-1m:+${ttlHours}h`, user])
    return {
      ok: true,
      certificate: {
        certId,
        principal: server.sshUser,
        validBefore: new Date(issuedAt + ttlHours * 3_600_000).toISOString(),
        ttlHours,
        caPublicKey,
        certificate: readFileSync(join(dir, 'user-cert.pub'), 'utf8').trim(),
        sshCommand: `ssh -i ~/.ssh/id_ed25519 -o CertificateFile=~/.ssh/id_ed25519-cert.pub ${server.sshUser}@${server.ipv4}`,
        trustCommand: `echo '${caPublicKey}' > /etc/ssh/infrahq_ca.pub && echo 'TrustedUserCAKeys /etc/ssh/infrahq_ca.pub' > /etc/ssh/sshd_config.d/60-infrahq-ca.conf && sshd -t && (systemctl reload ssh || systemctl reload sshd)`,
      },
    }
  }
  catch (error) {
    return { ok: false, status: 502, error: error instanceof Error ? error.message : 'Could not sign the certificate.' }
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
