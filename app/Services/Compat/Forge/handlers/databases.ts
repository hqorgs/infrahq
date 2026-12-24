/**
 * Databases on a server: schemas, users, and scheduled backups.
 */
import type { ForgeCall, ForgeItem } from '../engine'
import type { ForgeRow } from '../store'
import { recordAuditLog } from '../../../../Support/state-store'
import { removeBackup, restoreBackup, startBackup, storedObject } from '../backups'
import { recordEvent, serverOf } from '../context'
import { idParam, rowList } from '../engine'
import { conflict, invalid, invalidField, notFound } from '../http'
import { on } from '../registry'
import * as scripts from '../remote-scripts'
import { resource } from '../resource'
import { deleteRecord, findRecord, insertRecord, listRecords, updateRecord } from '../store'
import { nextRun } from '../../../../Support/cron'

const NAME = /^\w[\w-]*$/

/** Check that every id in a list names a record of a kind on this server. */
function ownedIds(call: ForgeCall, kind: string, serverId: number, ids: unknown, field: string): number[] {
  if (!Array.isArray(ids))
    return []
  const known = new Set(listRecords(call.org.teamId, kind, { serverId }).map(row => row.id))
  const errors: Record<string, string[]> = {}
  ids.forEach((id, index) => {
    if (!known.has(id))
      errors[`${field}.${index}`] = [`The selected ${field.replace(/_/g, ' ')}.${index} is invalid.`]
  })
  if (Object.keys(errors).length)
    throw invalid(errors)
  return [...new Set(ids as number[])]
}

resource({
  kind: 'database-user',
  route: '@$/database/users',
  param: 'databaseUser',
  ops: 'lcrud',
  label: 'database user',
  unique: 'name',
  create: (call, scoped) => {
    if (!NAME.test(call.body.name))
      throw invalidField('name', 'The name field format is invalid.')
    return {
      name: call.body.name,
      status: 'installed',
      data: { database_ids: ownedIds(call, 'database', scoped.serverId, call.body.database_ids, 'database_ids'), read_only: call.body.read_only ?? false },
    }
  },
  update: (call, row, scoped) => ({
    data: { database_ids: call.body.database_ids ? ownedIds(call, 'database', scoped.serverId, call.body.database_ids, 'database_ids') : row.data.database_ids },
  }),
  attrs: row => ({ name: row.name, status: row.status, created_at: row.createdAt, updated_at: row.updatedAt }),
  remote: {
    // The password is used here and never kept.
    created: (call, row) => {
      const password = String(call.body.password)
      const databases = databaseNames(call.org.teamId, row.data.database_ids)
      return () => scripts.createDatabaseUser(row.name ?? '', password, databases, Boolean(row.data.read_only))
    },
    removed: (_call, row) => () => scripts.dropDatabaseUser(row.name ?? ''),
  },
})

function databaseNames(teamId: string, ids: number[] = []): string[] {
  return ids.map(id => findRecord(teamId, 'database', id)?.name).filter((name): name is string => Boolean(name))
}

resource({
  kind: 'database',
  route: '@$/database/schemas',
  param: 'database',
  ops: 'lcrd',
  label: 'database',
  unique: 'name',
  create: (call, scoped) => {
    if (!NAME.test(call.body.name))
      throw invalidField('name', 'The name field format is invalid.')
    if (call.body.user && !call.body.password)
      throw invalidField('password', 'The password field is required when user is present.')
    return {
      name: call.body.name,
      status: 'installed',
      data: { backup_configuration_ids: ownedIds(call, 'backup-config', scoped.serverId, call.body.backup_configuration_ids, 'backup_configuration_ids') },
    }
  },
  created: (call, row, scoped) => {
    // Creating a database can create its user in the same request.
    if (call.body.user) {
      insertRecord({
        teamId: call.org.teamId,
        kind: 'database-user',
        serverId: scoped.serverId,
        name: call.body.user,
        status: 'installed',
        data: { database_ids: [row.id], read_only: false },
      })
    }
    for (const id of row.data.backup_configuration_ids as number[]) {
      const config = findRecord(call.org.teamId, 'backup-config', id)
      if (config)
        updateRecord(config, { data: { database_ids: [...config.data.database_ids, row.id] } })
    }
    for (const config of listRecords(call.org.teamId, 'backup-config', { serverId: scoped.serverId })) {
      if (config.data.include_new_databases && !config.data.database_ids.includes(row.id))
        updateRecord(config, { data: { database_ids: [...config.data.database_ids, row.id] } })
    }
  },
  removed: (call, row, scoped) => {
    // A removed database leaves the users and backups that named it.
    for (const kind of ['database-user', 'backup-config']) {
      for (const other of listRecords(call.org.teamId, kind, { serverId: scoped.serverId })) {
        if (other.data.database_ids?.includes(row.id))
          updateRecord(other, { data: { database_ids: other.data.database_ids.filter((id: number) => id !== row.id) } })
      }
    }
  },
  attrs: row => ({ name: row.name, status: row.status, created_at: row.createdAt, updated_at: row.updatedAt }),
  remote: {
    created: (call, row) => {
      // A user asked for in the same request is made right after its database.
      const user = call.body.user ? { name: String(call.body.user), password: String(call.body.password) } : null
      return () => [
        scripts.createDatabase(row.name ?? ''),
        ...(user ? [scripts.createDatabaseUser(user.name, user.password, [row.name ?? ''], false)] : []),
      ].join('\n')
    },
    removed: (_call, row) => () => scripts.dropDatabase(row.name ?? ''),
  },
})

on('POST @$/database/schemas/synchronizations', (call) => {
  recordEvent(call, serverOf(call).id, 'Syncing databases.')
})

on('PUT @$/database/password', (call) => {
  // The password goes to the server and is not kept here.
  recordEvent(call, serverOf(call).id, 'Updating database password.')
})

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** The cron expression and the sentence Forge shows for a backup frequency. */
function schedule(body: Record<string, any>): { cron: string, text: string } {
  const [hour, minute] = String(body.time ?? '00:00').split(':').map(Number)
  switch (body.frequency) {
    case 'hourly': return { cron: '0 * * * *', text: 'Hourly' }
    case 'daily': return { cron: `${minute} ${hour} * * *`, text: `Daily at ${body.time ?? '00:00'}` }
    case 'weekly': return { cron: `${minute} ${hour} * * ${body.day ?? 0}`, text: `Weekly on ${DAYS[Number(body.day ?? 0)]} at ${body.time ?? '00:00'}` }
    default: return { cron: body.cron, text: `Custom (${body.cron})` }
  }
}

function backupData(call: ForgeCall, serverId: number): Record<string, any> {
  const body = call.body
  const storage = findRecord(call.org.teamId, 'storage-provider', body.storage_provider_id)
  if (!storage)
    throw invalidField('storage_provider_id', 'The selected storage provider id is invalid.')
  if (body.frequency === 'custom' && !body.cron)
    throw invalidField('cron', 'The cron field is required when frequency is custom.')
  if (body.frequency === 'custom' && nextRun(body.cron) === null)
    throw invalidField('cron', 'The cron field must be a valid cron expression.')
  const { cron, text } = schedule(body)
  return {
    storage_provider_id: storage.id,
    provider: storage.data.provider,
    bucket: body.bucket ?? storage.data.bucket ?? null,
    directory: body.directory ?? storage.data.directory ?? '',
    schedule: body.frequency,
    displayable_schedule: text,
    day_of_week: body.frequency === 'weekly' ? Number(body.day ?? 0) : null,
    time: body.frequency === 'daily' || body.frequency === 'weekly' ? body.time ?? '00:00' : null,
    cron_schedule: cron,
    database_ids: ownedIds(call, 'database', serverId, body.database_ids, 'database_ids'),
    include_new_databases: body.include_new_databases ?? false,
    retention: body.retention,
    notify_email: body.notification_email ?? null,
    // A new schedule starts now and does not make up for times before it.
    scheduled_from: new Date().toISOString(),
  }
}

const configs = resource({
  kind: 'backup-config',
  route: '@$/database/backups',
  param: 'backupConfiguration',
  ops: 'lcrud',
  label: 'backup configuration',
  create: (call, scoped) => ({ name: call.body.name ?? 'Database backup', status: 'installed', data: backupData(call, scoped.serverId) }),
  update: (call, row, scoped) => ({ name: call.body.name ?? row.name, data: backupData(call, scoped.serverId) }),
  removed: (call, row) => {
    for (const backup of listRecords(call.org.teamId, 'backup', { parentId: row.id }))
      deleteRecord(backup)
  },
  attrs: row => ({
    ...row.data,
    // Undefined, so it is left out: it is for the scheduler.
    scheduled_from: undefined,
    name: row.name,
    status: row.status,
    next_run_time: nextRun(row.data.cron_schedule) ?? '',
  }),
})

function backupItem(call: ForgeCall, config: ForgeRow, row: ForgeRow): ForgeItem {
  return {
    id: row.id,
    attrs: { status: row.status, is_partial: row.status === 'partial' ? '1' : '', size: row.data.size, finished_at: row.data.finished_at, created_at: row.createdAt, updated_at: row.updatedAt },
    self: `orgs/${call.org.slug}/servers/${config.serverId}/database/backups/${config.id}/instances/${row.id}`,
  }
}

function backupOf(call: ForgeCall, config: ForgeRow): ForgeRow {
  const row = findRecord(call.org.teamId, 'backup', idParam(call, 'backup'))
  if (!row || row.parentId !== config.id)
    throw notFound()
  return row
}

on('GET @$/database/backups/{backupConfiguration}/instances', (call) => {
  const { row: config } = configs.find(call)
  return rowList(listRecords(call.org.teamId, 'backup', { parentId: config.id }, true), row => backupItem(call, config, row), false, true)
})

on('POST @$/database/backups/{backupConfiguration}/instances', (call) => {
  const server = serverOf(call)
  const { row: config } = configs.find(call)
  startBackup(call, server, config)
})

on('GET @$/database/backups/{backupConfiguration}/instances/{backup}', (call) => {
  const { row: config } = configs.find(call)
  return backupItem(call, config, backupOf(call, config))
})

on('DELETE @$/database/backups/{backupConfiguration}/instances/{backup}', (call) => {
  const server = serverOf(call)
  const { row: config } = configs.find(call)
  const backup = backupOf(call, config)
  if (backup.status === 'running')
    throw conflict('This backup is still being taken.')
  if (backup.status !== 'deleting')
    removeBackup(call, server, config, backup)
})

on('POST @$/database/backups/{backupConfiguration}/instances/{backup}/restores', (call) => {
  const server = serverOf(call)
  const { row: config } = configs.find(call)
  const backup = backupOf(call, config)
  const database = findRecord(call.org.teamId, 'database', call.body.database_id)
  if (!database || database.serverId !== server.id)
    throw invalidField('database_id', 'The selected database id is invalid.')
  const object = storedObject(backup, database.id)
  if (!object)
    throw invalidField('database_id', `This backup does not hold ${database.name}.`)
  restoreBackup(call, server, backup, object)
  recordAuditLog({ teamId: call.org.teamId, actor: call.ctx.actorEmail, role: call.ctx.role, action: 'backup.restore_started', targetType: 'database', targetId: String(database.id), metadata: { database: database.name, backupId: backup.id, server: server.native.name } })
})
