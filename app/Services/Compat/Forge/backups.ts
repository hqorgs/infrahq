/**
 * Database backups: dumped on the server they live on, and sent from there to
 * the workspace's own storage.
 *
 * The keys of that storage never reach the server. It is given addresses that
 * InfraHQ signed for one object each, which stop working after a few hours.
 */
import type { ServerCtx } from './context'
import type { Actor } from './remote'
import type { ForgeRow } from './store'
import { nextRun } from '../../../Support/cron'
import { insertBackupSnapshot } from '../../../Support/state-store'
import { buildAwsS3PresignedUrl } from '../../CloudRuntimeEngineService'
import { sendViaCommsHq } from '../../SelfTelemetryService'
import { broadcastTeamWebhookEvent } from '../../WebhookService'
import { serverById, slugify } from './context'
import { act, isLinked, remoteEnabled } from './remote'
import * as scripts from './remote-scripts'
import { deleteRecord, findRecord, getRecordById, insertRecord, listRecords, patchRecord, recordsInStatus, timestamp, unseal, updateRecord } from './store'

const TIMEOUT_MS = 2 * 3_600_000
/** Longer than the work may take, since an address has to last until its turn comes. */
const SIGNED_SECONDS = 3 * 3600

/** A file in the storage. `size` is 0 until it is known to be there. */
export interface StoredObject { database: string, databaseId: number, key: string, size: number }

/** Where each provider answers, for those whose address follows from the region. */
const ENDPOINTS: Record<string, (region: string) => string> = {
  spaces: region => `https://${region}.digitaloceanspaces.com`,
  hetzner: region => `https://${region}.your-objectstorage.com`,
  ovh: region => `https://s3.${region}.io.cloud.ovh.net`,
  scaleway: region => `https://s3.${region}.scw.cloud`,
}

type Sign = (method: 'GET' | 'PUT' | 'DELETE', key: string) => string

/** Signs for the storage a backup goes to, or says why that is not possible. */
function signer(teamId: string, storageId: unknown, bucket: string | null): Sign | string {
  const storage = findRecord(teamId, 'storage-provider', Number(storageId))
  if (!storage)
    return 'The storage of this backup is no longer connected.'
  const { provider, assume_role: assumeRole } = storage.data
  const accessKeyId = unseal(storage.data.access_key_sealed)
  const secretAccessKey = unseal(storage.data.secret_key_sealed)
  if (!accessKeyId || !secretAccessKey)
    return assumeRole ? `${storage.name} relies on a role of the server. InfraHQ needs an access key and a secret key.` : `${storage.name} has no access key and secret key.`
  if (!bucket)
    return `Neither the backup nor ${storage.name} names a bucket.`
  const region = storage.data.region || (provider === 's3' || provider === 'custom' ? 'us-east-1' : '')
  const endpoint = storage.data.endpoint || (region && ENDPOINTS[provider]?.(region)) || undefined
  if (provider !== 's3' && !endpoint)
    return `${storage.name} has neither an endpoint nor a region.`
  if (endpoint && !/^https?:\/\/[^\s/?#@]+(?:\/[^\s?#]*)?$/.test(endpoint))
    return `The endpoint of ${storage.name} is not an http or https address.`
  const keys = { accessKeyId, secretAccessKey }
  return (method, key) => buildAwsS3PresignedUrl({ bucket, key, region, endpoint, method, keys, expiresSec: SIGNED_SECONDS }).url
}

/** The databases a configuration covers now. */
function covered(config: ForgeRow): ForgeRow[] {
  return listRecords(config.teamId, 'database', { serverId: config.serverId })
    .filter(database => config.data.include_new_databases || config.data.database_ids.includes(database.id))
}

const objectsOf = (backup: ForgeRow): StoredObject[] => backup.data.objects ?? []

/** Why a backup of this configuration cannot be taken, or null when it can. */
function obstacle(server: ServerCtx, config: ForgeRow): string | null {
  if (!isLinked(server) || !remoteEnabled())
    return `InfraHQ is not connected to ${server.native.name}.`
  const sign = signer(config.teamId, config.data.storage_provider_id, config.data.bucket)
  if (typeof sign === 'string')
    return sign
  return covered(config).length ? null : 'It covers no database that still exists.'
}

/** Takes a backup, or keeps a failed one that says why none was taken. */
export function startBackup(actor: Actor, server: ServerCtx, config: ForgeRow): ForgeRow {
  const { teamId } = config
  const description = `Running backup ${config.name}.`
  const blank = { teamId, kind: 'backup', serverId: server.id, parentId: config.id }
  const reason = obstacle(server, config)
  if (reason) {
    const backup = insertRecord({ ...blank, status: 'failed', data: { size: 0, finished_at: seconds() } })
    insertRecord({
      teamId,
      kind: 'event',
      serverId: server.id,
      name: description,
      data: { ran_as: 'forge', initiated_by: actor.ctx.actorEmail, output: `No backup was taken. ${reason}\nFinished at ${timestamp()}.` },
    })
    settle(actor, server, config, backup, reason)
    return backup
  }

  const backup = insertRecord({ ...blank, status: 'running', data: { size: 0, finished_at: null, storage_provider_id: config.data.storage_provider_id, bucket: config.data.bucket } })
  const folder = [
    ...String(config.data.directory ?? '').split('/').filter(part => part && part !== '.' && part !== '..'),
    slugify(server.native.name) || `server-${server.id}`,
    `${timestamp().replace(/:/g, '-')}-${backup.id}`,
  ].join('/')
  const objects: StoredObject[] = covered(config).map(database => ({ database: database.name!, databaseId: database.id, key: `${folder}/${database.name}.sql.gz`, size: 0 }))
  // Written down before they exist, so that what an interrupted run left behind can be removed.
  updateRecord(backup, { data: { objects } })
  act(actor, server, description, {
    timeoutMs: TIMEOUT_MS,
    unfinished: { records: [{ id: backup.id, status: 'failed', data: { finished_at: seconds() } }] },
    script: () => {
      const sign = signer(teamId, config.data.storage_provider_id, config.data.bucket)
      if (typeof sign === 'string')
        throw new Error(sign)
      return scripts.backupDatabases(objects.map(({ database, key }) => ({ name: database, url: sign('PUT', key) })))
    },
    done: (result) => {
      const sizes = scripts.storedDatabases(result.output)
      const stored = objects.map(object => ({ ...object, size: sizes.get(object.database) ?? 0 }))
      const size = stored.reduce((sum, object) => sum + object.size, 0)
      const status = sizes.size === 0 ? 'failed' : result.ok ? 'finished' : 'partial'
      const row = patchRecord(backup.id, { status, data: { objects: stored, size, finished_at: seconds() } })
      if (row)
        settle(actor, server, config, row, result.ok ? null : result.output.replace(/^infrahq-stored .*$/gm, '').trim().split('\n').slice(-3).join(' '))
    },
  })
  return backup
}

const seconds = () => Math.floor(Date.now() / 1000)

/** What follows a backup: it shows on the dashboard, old ones go, and a first failure is told. */
function settle(actor: Actor, server: ServerCtx, config: ForgeRow, backup: ForgeRow, problem: string | null): void {
  insertBackupSnapshot({
    id: `snap-forge-${backup.id}`,
    teamId: backup.teamId,
    targetType: 'server',
    targetId: server.native.id,
    targetName: `${server.native.name}: ${config.name}`,
    destination: 's3',
    encrypted: false,
    sizeMb: Math.round(backup.data.size / 10_000) / 100,
    status: backup.status === 'finished' ? 'completed' : 'failed',
    createdAt: new Date().toISOString(),
  })
  const all = listRecords(backup.teamId, 'backup', { parentId: config.id }, true)
  retain(actor, server, getRecordById(config.id), all)
  const previous = all.find(row => row.id < backup.id && row.status !== 'running')
  if (!problem || (previous && previous.status !== 'finished'))
    return
  const summary = `Backup ${config.name} of ${server.native.name} ${backup.status === 'partial' ? 'is not complete' : 'failed'}: ${problem.slice(0, 500)}`
  void broadcastTeamWebhookEvent(backup.teamId, 'alert.critical', { summary, serverId: server.native.id, backupId: backup.id }).catch(() => {})
  if (config.data.notify_email && process.env.COMMSHQ_KEY)
    void sendViaCommsHq({ to: config.data.notify_email, subject: `Backup ${config.name} of ${server.native.name} failed`, text: summary, html: `<p>${Bun.escapeHTML(summary)}</p>` }).catch(() => {})
}

/** Keeps the newest of each kind. Complete backups never make way for failed or partial ones. */
function retain(actor: Actor, server: ServerCtx, config: ForgeRow | null, backups: ForgeRow[]): void {
  if (!config)
    return
  for (const status of ['finished', 'partial', 'failed']) {
    for (const old of backups.filter(backup => backup.status === status).slice(Math.max(1, Number(config.data.retention) || 1)))
      removeBackup(actor, server, config, old)
  }
}

/** Removes a backup and its files. When the files cannot be removed it stays listed, so nobody loses track of them. */
export function removeBackup(actor: Actor, server: ServerCtx, config: ForgeRow, backup: ForgeRow): void {
  const description = `Deleting a backup of ${config.name}.`
  const { status } = backup
  const objects = objectsOf(backup)
  if (!objects.length) {
    deleteRecord(backup)
    act(actor, server, description)
    return
  }
  const queued = act(actor, server, description, {
    timeoutMs: 10 * 60_000,
    unfinished: { records: [{ id: backup.id, status }] },
    script: () => {
      const sign = signer(backup.teamId, backup.data.storage_provider_id, backup.data.bucket)
      if (typeof sign === 'string')
        throw new Error(sign)
      return scripts.deleteStored(objects.map(object => sign('DELETE', object.key)))
    },
    done: (result) => {
      const row = getRecordById(backup.id)
      if (row && result.ok)
        deleteRecord(row)
      else if (row)
        updateRecord(row, { status })
    },
  })
  if (queued)
    updateRecord(backup, { status: 'deleting' })
}

/** The file a backup holds of a database, if it was stored. */
export function storedObject(backup: ForgeRow, databaseId: number): StoredObject | undefined {
  return objectsOf(backup).find(object => object.databaseId === databaseId && object.size > 0)
}

export function restoreBackup(actor: Actor, server: ServerCtx, backup: ForgeRow, object: StoredObject): void {
  act(actor, server, `Restoring database ${object.database} from backup.`, {
    timeoutMs: TIMEOUT_MS,
    script: () => {
      const sign = signer(backup.teamId, backup.data.storage_provider_id, backup.data.bucket)
      if (typeof sign === 'string')
        throw new Error(sign)
      return scripts.restoreDatabase(object.database, sign('GET', object.key))
    },
  })
}

/** Starts every backup whose time has come. One that was missed is taken once, late. Returns how many. */
export function runDueBackups(now = new Date()): number {
  let started = 0
  for (const config of recordsInStatus('backup-config', ['installed'])) {
    const due = nextRun(config.data.cron_schedule, new Date(config.data.scheduled_from ?? config.createdAt))
    if (!due || Date.parse(due) > now.getTime())
      continue
    updateRecord(config, { data: { scheduled_from: now.toISOString() } })
    // The last one still going means there is nothing new to say about this one.
    if (listRecords(config.teamId, 'backup', { parentId: config.id }).some(backup => backup.status === 'running'))
      continue
    try {
      startBackup({ org: { teamId: config.teamId }, ctx: { actorEmail: 'schedule' } }, serverById(config.teamId, config.serverId), config)
      started++
    }
    catch (error) {
      // One configuration, or a server that is gone, does not hold up the rest.
      console.error(`[infrahq] Backup ${config.id} could not be started: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return started
}
