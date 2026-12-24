/**
 * Backups of databases on linked servers.
 *
 * The scripts really run here, in bash and with curl, against storage on this
 * machine. Only the database's own programs are stand-ins that keep each
 * database in a file. `scripts/forge-real.ts` does the same with Postgres.
 */
import type { FakeStorage } from './storage'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { runDueBackups } from '../../app/Services/Compat/Forge/backups'
import { recoverInterrupted, remoteSettled, setRemoteRunner } from '../../app/Services/Compat/Forge/remote'
import * as scripts from '../../app/Services/Compat/Forge/remote-scripts'
import { deleteRecord, getRecordById, insertRecord, patchRecord, recordsInStatus } from '../../app/Services/Compat/Forge/store'
import { PersistentCompatStore } from '../../app/Services/Compat/CompatStore'
import { listAuditLogs, listBackupSnapshots } from '../../app/Support/state-store'
import { bootForgeApi, forge, makeServer, org, shutdownForgeApi, TEAM } from './harness'
import { startStorage } from './storage'

const PROGRAMS: Record<string, string> = {
  systemctl: 'for last; do :; done; [ "$last" = "$ENGINE" ]',
  sudo: 'shift 2; exec "$@"',
  pg_dump: 'cat "$DATA/$1"',
  mysqldump: 'for last; do :; done; cat "$DATA/$last"',
  psql: 'while [ $# -gt 0 ]; do [ "$1" = -d ] && db=$2; shift; done; cat > "$DATA/.new"; if grep -q BROKEN "$DATA/.new"; then exit 3; fi; mv "$DATA/.new" "$DATA/$db"',
  mysql: 'if [ "$1" = -e ]; then echo "$2" >> "$DATA/.statements"; exit 0; fi; cat > "$DATA/$1"; ! grep -q BROKEN "$DATA/$1"',
}

let home = ''
let data = ''
let storage: FakeStorage
let engine = 'postgresql'
let sent: string[] = []

beforeAll(async () => {
  await bootForgeApi('backups')
  home = mkdtempSync(join(tmpdir(), 'infrahq-backups-'))
  data = join(home, 'data')
  mkdirSync(data)
  for (const [name, body] of Object.entries(PROGRAMS)) {
    writeFileSync(join(home, name), `#!/bin/bash\n${body}\n`)
    chmodSync(join(home, name), 0o755)
  }
  storage = startStorage('AKIDTEST', 'test-secret', 'eu-test-1')
})

afterAll(async () => {
  await remoteSettled()
  setRemoteRunner(null)
  storage.stop()
  rmSync(home, { recursive: true, force: true })
  shutdownForgeApi()
})

beforeEach(() => {
  sent = []
  engine = 'postgresql'
  storage.refuse = null
  storage.objects.clear()
  storage.requests.length = 0
  setRemoteRunner(async (_target, script) => {
    sent.push(script)
    const ours = script.includes('infrahq-backup')
    const child = Bun.spawn(['bash', '-c', ours ? script : 'true'], { env: { PATH: `${home}:${process.env.PATH}`, DATA: data, ENGINE: engine }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
    const [output, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited])
    return { ok: exitCode === 0, exitCode, output, durationMs: 1, hostKey: '[203.0.113.9]:22 ssh-ed25519 AAAAhostkey\n' }
  })
})

let address = 0
async function setUp(options: { databases?: string[], retention?: number, storage?: Record<string, unknown>, all?: boolean } = {}) {
  const made = await forge('POST', org('/servers'), { name: `db-${++address}`, provider: 'custom', type: 'app', ubuntu_version: '24.04', custom: { ip_address: `198.18.7.${address}` } })
  await remoteSettled()
  const server = org(`/servers/${made.data.id}`)
  const ids: Record<string, number> = {}
  for (const name of options.databases ?? ['shop', 'crm']) {
    ids[name] = Number((await forge('POST', `${server}/database/schemas`, { name })).data.id)
    writeFileSync(join(data, name), `-- ${name} v1`)
  }
  const store = await forge('POST', org('/storage-providers'), { name: 'Backups', provider: 'custom', region: 'eu-test-1', endpoint: storage.endpoint, bucket: 'my-bucket', directory: '/nightly/../', access_key: 'AKIDTEST', secret_key: 'test-secret', ...options.storage })
  const config = { storage_provider_id: Number(store.data.id), name: 'Nightly', frequency: 'daily', time: '02:30', database_ids: Object.values(ids), retention: options.retention ?? 3, include_new_databases: options.all ?? false }
  expect((await forge('POST', `${server}/database/backups`, config)).status).toBe(202)
  await remoteSettled()
  const configId = Number((await forge('GET', `${server}/database/backups`)).data[0].id)
  const path = `${server}/database/backups/${configId}`
  sent = []
  return {
    server,
    serverId: Number(made.data.id),
    ids,
    config,
    configId,
    path,
    storageId: Number(store.data.id),
    take: async () => {
      expect((await forge('POST', `${path}/instances`)).status).toBe(202)
      await remoteSettled()
      return (await list(path))[0]
    },
  }
}

const list = async (path: string): Promise<any[]> => (await forge('GET', `${path}/instances`)).data
const lastEvent = async (server: string): Promise<string> => {
  const event = (await forge('GET', `${server}/events`)).data[0]
  return (await forge('GET', `${server}/events/${event.id}/output`)).data.attributes.output
}
const unpacked = (key: string) => Buffer.from(Bun.gunzipSync(storage.objects.get(key)! as Uint8Array<ArrayBuffer>)).toString()

describe('taking a backup', () => {
  it('stores each database and says how large it is', async () => {
    const box = await setUp()
    const backup = await box.take()
    expect(backup.attributes).toMatchObject({ status: 'finished', is_partial: '' })
    const keys = [...storage.objects.keys()].sort()
    expect(keys.map(key => key.replace(/\/[^/]*Z-\d+\//, '/<time>/'))).toEqual([`/my-bucket/nightly/db-${address}/<time>/crm.sql.gz`, `/my-bucket/nightly/db-${address}/<time>/shop.sql.gz`])
    expect(keys.map(unpacked)).toEqual(['-- crm v1', '-- shop v1'])
    expect(backup.attributes.size).toBe([...storage.objects.values()].reduce((sum, object) => sum + object.length, 0))
    expect(listBackupSnapshots(TEAM)[0]).toMatchObject({ status: 'completed', targetName: `db-${address}: Nightly` })
    // The server is never given the keys, and nobody on it can read the address.
    expect(sent.join('')).not.toContain('test-secret')
    expect(await lastEvent(box.server)).not.toContain('X-Amz')
    expect(readdirSync('/var/tmp').filter(name => name.startsWith('infrahq-backup.'))).toEqual([])
  })

  it('works the same with MySQL', async () => {
    engine = 'mysql'
    const box = await setUp({ databases: ['wiki'] })
    expect((await box.take()).attributes.status).toBe('finished')
    expect([...storage.objects.keys()].map(unpacked)).toEqual(['-- wiki v1'])
  })

  it('covers databases made later only when asked to', async () => {
    const some = await setUp({ databases: ['aa'] })
    await forge('POST', `${some.server}/database/schemas`, { name: 'bb' })
    writeFileSync(join(data, 'bb'), '-- bb')
    await some.take()
    expect(storage.objects.size).toBe(1)
    storage.objects.clear()
    const all = await setUp({ databases: ['aa'], all: true })
    await forge('POST', `${all.server}/database/schemas`, { name: 'bb' })
    await all.take()
    expect(storage.objects.size).toBe(2)
  })

  it('is partial when one database fails, and failed when all do', async () => {
    const box = await setUp()
    rmSync(join(data, 'crm'))
    expect((await box.take()).attributes).toMatchObject({ status: 'partial', is_partial: '1' })
    expect(await lastEvent(box.server)).toContain('crm could not be dumped.')
    storage.refuse = () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })
    expect((await box.take()).attributes).toMatchObject({ status: 'failed', size: 0 })
    expect(await lastEvent(box.server)).toContain('The storage refused with HTTP 403. AccessDenied')
    expect(listBackupSnapshots(TEAM)[0]!.status).toBe('failed')
  })

  it.each([
    ['wrong keys', { secret_key: 'other' }, 'SignatureDoesNotMatch'],
    ['no keys', { access_key: null, secret_key: null }, 'has no access key'],
    ['a role instead of keys', { access_key: null, secret_key: null, assume_role: true }, 'relies on a role'],
    ['no bucket', { bucket: null }, 'names a bucket'],
    ['nowhere to go', { endpoint: undefined, region: undefined, provider: 'hetzner' }, 'neither an endpoint nor a region'],
    ['an address that is not http', { endpoint: 'ftp://example.com' }, 'not an http or https address'],
  ])('fails and says why with %s', async (_what, change, reason) => {
    const box = await setUp({ databases: ['shop'], storage: change })
    expect((await box.take()).attributes.status).toBe('failed')
    expect(await lastEvent(box.server)).toContain(reason)
  })

  it('does not pretend on a server it cannot reach', async () => {
    const id = await makeServer()
    const server = org(`/servers/${id}`)
    const database = await forge('POST', `${server}/database/schemas`, { name: 'shop' })
    const store = await forge('POST', org('/storage-providers'), { name: 'B', provider: 's3', bucket: 'b', access_key: 'a', secret_key: 's' })
    await forge('POST', `${server}/database/backups`, { storage_provider_id: Number(store.data.id), name: 'N', frequency: 'hourly', database_ids: [Number(database.data.id)], retention: 1 })
    const path = `${server}/database/backups/${(await forge('GET', `${server}/database/backups`)).data[0].id}`
    await forge('POST', `${path}/instances`)
    expect((await list(path))[0].attributes.status).toBe('failed')
    expect(await lastEvent(server)).toContain('InfraHQ is not connected to')
  })
})

describe('keeping backups', () => {
  it('removes the oldest with its files, and never a good one for a failed one', async () => {
    const box = await setUp({ databases: ['shop'], retention: 2 })
    for (let run = 0; run < 3; run++)
      await box.take()
    await remoteSettled()
    expect((await list(box.path)).map(row => row.attributes.status)).toEqual(['finished', 'finished'])
    expect(storage.objects.size).toBe(2)
    storage.refuse = method => method === 'PUT' ? new Response('', { status: 500 }) : undefined
    patchRecord(box.configId, { data: { retention: 1 } })
    rmSync(join(data, 'shop'))
    await box.take()
    await box.take()
    await remoteSettled()
    expect((await list(box.path)).map(row => row.attributes.status)).toEqual(['failed', 'finished'])
    expect(storage.objects.size).toBe(1)
  })

  it('stays listed while its files cannot be removed', async () => {
    const box = await setUp({ databases: ['shop'] })
    const backup = await box.take()
    storage.refuse = () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })
    expect((await forge('DELETE', `${box.path}/instances/${backup.id}`)).status).toBe(202)
    await remoteSettled()
    expect((await list(box.path)).map(row => row.attributes.status)).toEqual(['finished'])
    storage.refuse = null
    await forge('DELETE', `${box.path}/instances/${backup.id}`)
    await remoteSettled()
    expect(await list(box.path)).toEqual([])
    expect(storage.objects.size).toBe(0)
  })
})

describe('restoring', () => {
  it('puts a database back, in one transaction with Postgres', async () => {
    const box = await setUp()
    const backup = await box.take()
    writeFileSync(join(data, 'shop'), '-- shop v2')
    sent = []
    expect((await forge('POST', `${box.path}/instances/${backup.id}/restores`, { database_id: box.ids.shop })).status).toBe(202)
    await remoteSettled()
    const restored = readFileSync(join(data, 'shop'), 'utf8')
    expect(restored).toEndWith('-- shop v1')
    expect(restored).toContain('DROP SCHEMA')
    expect(sent[0]).toContain('--single-transaction -v ON_ERROR_STOP=1 -d shop')
    expect(await lastEvent(box.server)).toContain('shop is restored.')
    expect(listAuditLogs(TEAM).some(entry => entry.action === 'backup.restore_started')).toBe(true)
  })

  it('leaves the database alone when the file is damaged or gone', async () => {
    const box = await setUp({ databases: ['shop'] })
    const backup = await box.take()
    writeFileSync(join(data, 'shop'), '-- shop v2')
    const [key, object] = [...storage.objects][0]!
    for (const [change, message] of [[() => storage.objects.set(key, object.slice(0, -6)), 'The backup is damaged. Nothing was changed.'], [() => storage.objects.delete(key), 'NoSuchKey\nNothing was changed.']] as const) {
      change()
      await forge('POST', `${box.path}/instances/${backup.id}/restores`, { database_id: box.ids.shop })
      await remoteSettled()
      expect(await lastEvent(box.server)).toContain(message)
      expect(readFileSync(join(data, 'shop'), 'utf8')).toBe('-- shop v2')
    }
  })

  it('goes back to the earlier content when MySQL does not take the backup', async () => {
    engine = 'mysql'
    const box = await setUp({ databases: ['wiki'] })
    writeFileSync(join(data, 'wiki'), '-- BROKEN')
    const backup = await box.take()
    writeFileSync(join(data, 'wiki'), '-- wiki v2')
    await forge('POST', `${box.path}/instances/${backup.id}/restores`, { database_id: box.ids.wiki })
    await remoteSettled()
    expect(await lastEvent(box.server)).toContain('The backup could not be loaded. wiki is as it was.')
    expect(readFileSync(join(data, 'wiki'), 'utf8')).toBe('-- wiki v2')
    expect(readFileSync(join(data, '.statements'), 'utf8')).toContain('DROP DATABASE IF EXISTS `wiki`')
  })

  it('needs a database this backup holds', async () => {
    const box = await setUp({ databases: ['shop'] })
    const other = await forge('POST', `${box.server}/database/schemas`, { name: 'other' })
    const backup = await box.take()
    const refused = await forge('POST', `${box.path}/instances/${backup.id}/restores`, { database_id: Number(other.data.id) })
    expect(refused.status).toBe(422)
    expect(refused.text).toContain('does not hold other')
  })
})

describe('the schedule', () => {
  // Only what a test sets up itself is due in it.
  beforeEach(() => {
    for (const config of recordsInStatus('backup-config', ['installed']))
      deleteRecord(config)
  })

  it('starts what is due once, and catches up once after a pause', async () => {
    const box = await setUp({ databases: ['shop'], retention: 9 })
    const from = new Date('2030-05-01T12:00:00Z')
    patchRecord(box.configId, { data: { scheduled_from: from.toISOString() } })
    const at = async (time: string) => {
      const started = runDueBackups(new Date(time))
      await remoteSettled()
      return started
    }
    expect(await at('2030-05-02T02:29:00Z')).toBe(0)
    expect(await at('2030-05-02T02:30:20Z')).toBe(1)
    expect(await at('2030-05-02T02:31:20Z')).toBe(0)
    expect(await at('2030-05-09T17:00:00Z')).toBe(1)
    expect(await at('2030-05-09T17:01:00Z')).toBe(0)
    expect((await list(box.path)).map(row => row.attributes.status)).toEqual(['finished', 'finished'])
  })

  it('does not start a second one while the first is still going', async () => {
    const box = await setUp({ databases: ['shop'] })
    insertRecord({ teamId: TEAM, kind: 'backup', serverId: box.serverId, parentId: box.configId, status: 'running', data: { size: 0 } })
    patchRecord(box.configId, { data: { scheduled_from: '2030-05-01T12:00:00Z' } })
    expect(runDueBackups(new Date('2030-05-02T02:30:20Z'))).toBe(0)
    expect(sent).toEqual([])
  })
})

describe('work of the scheduler', () => {
  it('is left to it while it is alive, and closed off once it is not', async () => {
    const box = await setUp({ databases: ['shop'] })
    const backup = insertRecord({ teamId: TEAM, kind: 'backup', serverId: box.serverId, parentId: box.configId, status: 'running', data: { size: 0 } })
    const event = insertRecord({ teamId: TEAM, kind: 'event', serverId: box.serverId, name: 'Running backup.', status: 'running', data: { output: '', worker: 'scheduler', unfinished: { records: [{ id: backup.id, status: 'failed' }] } } })
    const workers = new PersistentCompatStore<number>('forge:workers')
    workers.set('scheduler', Date.now())
    expect(recoverInterrupted(true)).toBe(0)
    expect(getRecordById(backup.id)!.status).toBe('running')
    workers.set('scheduler', Date.now() - 120_000)
    expect(recoverInterrupted(true)).toBe(1)
    expect([getRecordById(backup.id)!.status, getRecordById(event.id)!.status]).toEqual(['failed', null])
  })
})

it('keeps names it was given out of the script', () => {
  expect(() => scripts.backupDatabases([{ name: 'a; reboot', url: 'http://x' }])).toThrow('Refusing to run')
  expect(() => scripts.restoreDatabase('a$(reboot)', 'http://x')).toThrow('Refusing to run')
  expect(scripts.deleteStored(['http://x/$(reboot)'])).not.toContain('reboot')
  expect(existsSync('/reboot')).toBe(false)
})
