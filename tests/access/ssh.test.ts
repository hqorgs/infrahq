import { describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { computeCronNextRuns } from '../../app/Services/EnterpriseAndEcosystemService'
import { issueSshCertificate } from '../../app/Services/SshCertificateService'
import { buildDatabaseBackupAndRestoreDrill } from '../../app/Services/SshExecutorService'
import { getOverrideValue } from '../../app/Support/state-store'
import { useProductionInstall } from './harness'

useProductionInstall()

function inTempDir<T>(work: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'ihq-test-'))
  try {
    return work(dir)
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('SSH certificates', () => {
  const server = { id: 'srv-1', ipv4: '203.0.113.5', sshUser: 'deploy' }
  const issue = (publicKey: string, over: object = {}) => issueSshCertificate({ server, teamId: 'team-1', actorEmail: 'a@example.com', publicKey, ...over })

  it('are ones OpenSSH accepts, for one login and a few hours', () => inTempDir((dir) => {
    const key = join(dir, 'id')
    spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])
    const publicKey = readFileSync(`${key}.pub`, 'utf8')
    const read = (over: object = {}) => {
      const res = issue(publicKey, over)
      if (!res.ok)
        throw new Error(res.error)
      const file = join(dir, 'cert.pub')
      writeFileSync(file, res.certificate.certificate)
      return { ...res.certificate, details: spawnSync('ssh-keygen', ['-L', '-f', file], { encoding: 'utf8' }).stdout }
    }
    const first = read()
    expect(first.details).toContain('user certificate')
    expect(first.details).toMatch(/Principals:\s+deploy\n/)
    expect(Date.parse(first.validBefore) - Date.now()).toBeLessThanOrEqual(4 * 3_600_000)

    const ca = (details: string) => details.match(/Signing CA: (.+)/)![1]
    expect(ca(read().details)).toBe(ca(first.details))
    expect(first.trustCommand).toContain(first.caPublicKey)
    // Each server trusts its own authority, so a certificate opens one server only.
    expect(ca(read({ server: { ...server, id: 'srv-2' } }).details)).not.toBe(ca(first.details))
    expect(getOverrideValue('ssh-ca', 'srv-1', 'team-1')).not.toContain('PRIVATE KEY')
  }))

  it('need a public key and a sensible login', () => {
    for (const bad of ['', 'hello', '-----BEGIN OPENSSH PRIVATE KEY-----', 'ssh-ed25519 AAAA\nssh-ed25519 BBBB'])
      expect(issue(bad)).toMatchObject({ ok: false, status: 422 })
    expect(issue('ssh-ed25519 AAAA', { server: { ...server, sshUser: '-oProxyCommand=x' } })).toMatchObject({ ok: false, status: 422 })
  })
})

describe('backup scripts', () => {
  it('are valid shell for every engine, whatever the names hold', () => {
    for (const engine of ['postgres', 'mysql', 'sqlite-litestream'] as const) {
      const scripts = buildDatabaseBackupAndRestoreDrill({ engine, dbName: '$(touch x)"; prod', bucket: 'b`id`' })
      for (const script of [scripts.backupScript, scripts.restoreVerificationScript]) {
        expect(spawnSync('bash', ['-n'], { input: script }).status).toBe(0)
        expect(script).not.toContain('touch x')
        expect(script).not.toContain('`id`')
      }
    }
  })

  it.skipIf(!Bun.which('zstd') || !Bun.which('sqlite3'))('bring back what they saved, and fail when they cannot', () => inTempDir((dir) => {
    // Stand-ins: a folder for the bucket, and a gpg that only copies.
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    mkdirSync(join(dir, 'bucket'))
    const program = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/usr/bin/env bash\nset -e\n${body}\n`)
      chmodSync(join(bin, name), 0o755)
    }
    program('aws', `last() { echo "${dir}/bucket/$(basename "$1")"; }
if [ "$2" = ls ]; then ls "${dir}/bucket" | awk '{print "2026-01-01 00:00:00 1 " $1}'; exit; fi
case "$4" in s3://*) cp "$(last "$4")" "$5" ;; *) cp "$4" "$(last "$5")" ;; esac`)
    program('gpg', 'while [ $# -gt 0 ]; do case "$1" in --output) out="$2"; shift ;; --passphrase-fd|--cipher-algo|--compress-algo|--pinentry-mode) shift ;; --*) ;; *) in="$1" ;; esac; shift; done; cat "${in:--}" > "$out"')

    const db = join(dir, 'prod.sqlite')
    spawnSync('sqlite3', [db, 'create table orders (id); insert into orders values (1);'])
    const scripts = buildDatabaseBackupAndRestoreDrill({ engine: 'sqlite-litestream', dbName: 'prod', bucket: 'backups' })
    const run = (script: string, env: object = { INFRAHQ_BACKUP_KEY: 'k' }) => spawnSync('bash', [], { input: script.replace('/var/lib/infrahq/prod.sqlite', db), encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env } })

    const nothingYet = run(scripts.restoreVerificationScript)
    expect(nothingYet.status).toBe(1)
    expect(nothingYet.stderr).toContain('no backup')
    expect(run(scripts.backupScript, { INFRAHQ_BACKUP_KEY: '' }).status).not.toBe(0)
    expect(run(scripts.backupScript)).toMatchObject({ status: 0 })
    const restored = run(scripts.restoreVerificationScript)
    expect(restored.stdout).toContain('1 tables')
  }))
})

describe('the schedule preview', () => {
  const next = (expression: string, count = 2) => computeCronNextRuns(expression, count, Date.parse('2026-03-01T10:07:30Z')).nextRunsIso
  it('names the times a schedule really runs', () => {
    expect(next('*/15 * * * *')).toEqual(['2026-03-01T10:15:00Z', '2026-03-01T10:30:00Z'])
    expect(next('0 3 * * *')).toEqual(['2026-03-02T03:00:00Z', '2026-03-03T03:00:00Z'])
    expect(next('30 9 * * 1-5', 1)).toEqual(['2026-03-02T09:30:00Z'])
    expect(computeCronNextRuns('0 0 30 2 *')).toMatchObject({ valid: true, nextRunsIso: [] })
  })
})
