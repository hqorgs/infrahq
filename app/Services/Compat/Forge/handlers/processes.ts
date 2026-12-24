/**
 * Background processes and scheduled jobs.
 *
 * These are InfraHQ's own daemons and cron jobs, so one made here is
 * supervised and heartbeat-checked like any other, and one made in the
 * dashboard shows up here.
 */
import type { CronJobRecord, DaemonRecord } from '../../../../Support/state-store'
import type { ServerCtx } from '../context'
import type { ForgeCall, ForgeItem } from '../engine'
import type { ForgeRow } from '../store'
import {
  deleteCronJob,
  deleteDaemon,
  getDaemon,
  listCronJobs,
  listDaemons,
  upsertDaemon,
} from '../../../../Support/state-store'
import { createCronJobWithHeartbeat, createOrUpdateDaemon } from '../../../ForgeServerService'
import { contextList, recordEvent, serverOf, siteById, siteOf } from '../context'
import { idParam } from '../engine'
import { invalidField, notFound, systemUser } from '../http'
import { on } from '../registry'
import { act, readRemote } from '../remote'
import * as scripts from '../remote-scripts'
import { deleteRecord, findRecord, handlesFor, insertRecord, timestamp, updateRecord } from '../store'
import { isCron, nextRun } from '../../../../Support/cron'

// ---------------------------------------------------------------------------
// Background processes
// ---------------------------------------------------------------------------

interface ProcessCtx {
  id: number
  row: ForgeRow
  daemon: DaemonRecord
}

const PROCESS_STATUS: Record<DaemonRecord['status'], string> = {
  running: 'running',
  stopped: 'stopped',
  restarting: 'restarting',
  failed: 'fatal',
}

function processesOf(call: ForgeCall, server: ServerCtx): ProcessCtx[] {
  const daemons = listDaemons(call.org.teamId, server.native.id)
  const handles = handlesFor(call.org.teamId, 'background-process', daemons.map(daemon => ({ nativeId: daemon.id, scope: { serverId: server.id } })))
  return daemons
    .map((daemon) => {
      const row = handles.get(daemon.id)!
      return { id: row.id, row, daemon }
    })
    .sort((a, b) => a.id - b.id)
}

function processOf(call: ForgeCall, server = serverOf(call)): ProcessCtx {
  const row = findRecord(call.org.teamId, 'background-process', idParam(call, 'backgroundProcess'))
  if (!row || row.serverId !== server.id || !row.nativeId)
    throw notFound()
  const daemon = getDaemon(row.nativeId, call.org.teamId)
  if (!daemon) {
    deleteRecord(row)
    throw notFound()
  }
  return { id: row.id, row, daemon }
}

function processItem(call: ForgeCall, process: ProcessCtx): ForgeItem {
  const { daemon, row } = process
  return {
    id: process.id,
    attrs: {
      name: daemon.name,
      command: daemon.command,
      user: daemon.user,
      directory: row.data.directory ?? null,
      processes: daemon.replicas,
      status: PROCESS_STATUS[daemon.status],
      site_id: row.siteId || null,
      created_at: row.createdAt,
    },
    self: `orgs/${call.org.slug}/servers/${row.serverId}/background-processes/${process.id}`,
  }
}

on('GET @$/background-processes', (call) => {
  const server = serverOf(call)
  return contextList(processesOf(call, server), process => processItem(call, process))
})

on('POST @$/background-processes', (call) => {
  const server = serverOf(call)
  const body = call.body
  let siteId = 0
  if (body.site_id !== undefined) {
    try {
      const site = siteById(call.org.teamId, body.site_id)
      if (site.server.id !== server.id)
        throw notFound()
      siteId = site.id
    }
    catch {
      throw invalidField('site_id', 'The selected site id is invalid.')
    }
  }
  const { daemon } = createOrUpdateDaemon(server.native.id, { name: body.name, command: body.command, user: body.user, replicas: body.processes, status: 'running' }, call.ctx)
  const row = insertRecord({
    teamId: call.org.teamId,
    kind: 'background-process',
    nativeId: daemon.id,
    serverId: server.id,
    siteId,
    data: {
      directory: body.directory ?? null,
      startsecs: body.startsecs ?? 1,
      stopwaitsecs: body.stopwaitsecs ?? 10,
      stopsignal: body.stopsignal ?? null,
    },
  })
  act(call, server, `Creating background process ${daemon.name}.`, {
    siteId,
    script: () => scripts.addDaemon({
      id: row.id,
      user: daemon.user,
      command: daemon.command,
      directory: row.data.directory,
      processes: daemon.replicas,
      startsecs: row.data.startsecs,
      stopwaitsecs: row.data.stopwaitsecs,
      stopsignal: row.data.stopsignal,
    }),
    // Whether supervisor has it running, not whether it was asked to.
    done: result => void upsertDaemon({ ...daemon, status: result.ok ? 'running' : 'failed', updatedAt: new Date().toISOString() }),
  })
  return processItem(call, { id: row.id, row, daemon })
})

on('GET @$/background-processes/{backgroundProcess}', call => processItem(call, processOf(call)))

on('PUT @$/background-processes/{backgroundProcess}', (call) => {
  const process = processOf(call)
  upsertDaemon({ ...process.daemon, name: call.body.name, updatedAt: new Date().toISOString() })
  if (call.body.config !== undefined)
    updateRecord(process.row, { data: { config: call.body.config } })
  recordEvent(call, process.row.serverId, `Updating background process ${call.body.name}.`)
})

on('DELETE @$/background-processes/{backgroundProcess}', (call) => {
  const process = processOf(call)
  deleteDaemon(process.daemon.id, call.org.teamId)
  deleteRecord(process.row)
  act(call, serverOf(call), `Removing background process ${process.daemon.name}.`, { script: () => scripts.removeDaemon(process.id) })
})

on('GET @$/background-processes/{backgroundProcess}/log', async (call) => {
  const process = processOf(call)
  const live = await readRemote(serverOf(call), scripts.tail(scripts.daemonLog({ id: process.id, user: process.daemon.user })))
  return {
    id: process.id,
    attrs: { content: live ?? process.row.data.log ?? '' },
    self: `orgs/${call.org.slug}/servers/${process.row.serverId}/background-processes/${process.id}/log`,
  }
})

const ACTIONS: Record<string, { status?: DaemonRecord['status'], text: string }> = {
  'restart': { status: 'running', text: 'Restarting' },
  'start': { status: 'running', text: 'Starting' },
  'stop': { status: 'stopped', text: 'Stopping' },
  'empty-log': { text: 'Emptying the log of' },
}

on('POST @$/background-processes/{backgroundProcess}/actions', (call) => {
  const process = processOf(call)
  const action = ACTIONS[call.body.action as string]!
  if (action.status) {
    upsertDaemon({
      ...process.daemon,
      status: action.status,
      restarts: process.daemon.restarts + (call.body.action === 'restart' ? 1 : 0),
      updatedAt: new Date().toISOString(),
    })
  }
  else {
    updateRecord(process.row, { data: { log: '' } })
  }
  act(call, serverOf(call), `${action.text} background process ${process.daemon.name}.`, {
    script: () => scripts.daemonAction({ id: process.id, user: process.daemon.user }, call.body.action),
  })
})

// ---------------------------------------------------------------------------
// Scheduled jobs
// ---------------------------------------------------------------------------

interface JobCtx {
  id: number
  row: ForgeRow
  cron: CronJobRecord
}

const FREQUENCIES: Record<string, string> = {
  minutely: '* * * * *',
  hourly: '0 * * * *',
  nightly: '0 0 * * *',
  weekly: '0 0 * * 0',
  monthly: '0 0 1 * *',
  reboot: '@reboot',
}

const BY_CRON = new Map(Object.entries(FREQUENCIES).map(([name, cron]) => [cron, name]))

function jobsOf(call: ForgeCall, server: ServerCtx, siteId?: number): JobCtx[] {
  const crons = listCronJobs(call.org.teamId).filter(cron => cron.serverId === server.native.id)
  const handles = handlesFor(call.org.teamId, 'scheduled-job', crons.map(cron => ({ nativeId: cron.id, scope: { serverId: server.id } })))
  const jobs: JobCtx[] = []
  for (const cron of crons) {
    const row = handles.get(cron.id)!
    if (siteId === undefined || row.siteId === siteId)
      jobs.push({ id: row.id, row, cron })
  }
  return jobs.sort((a, b) => a.id - b.id)
}

function jobItem(job: JobCtx, base: string): ForgeItem {
  const { cron, row } = job
  return {
    id: job.id,
    attrs: {
      name: cron.name || null,
      command: cron.command,
      status: cron.enabled ? 'installed' : 'disabled',
      user: row.data.user ?? 'forge',
      frequency: row.data.frequency ?? BY_CRON.get(cron.schedule) ?? 'custom',
      cron: cron.schedule,
      next_run_time: nextRun(cron.schedule) ?? '',
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    },
    self: `${base}/scheduled-jobs/${job.id}`,
  }
}

/** Register the job routes at one level: a server's, or a site's. */
function jobRoutes(route: '@$' | '@$%') {
  const forSite = route === '@$%'

  const target = (call: ForgeCall): { server: ServerCtx, siteId?: number, base: string } => {
    if (forSite) {
      const site = siteOf(call)
      return { server: site.server, siteId: site.id, base: `orgs/${call.org.slug}/servers/${site.server.id}/sites/${site.id}` }
    }
    const server = serverOf(call)
    return { server, base: `orgs/${call.org.slug}/servers/${server.id}` }
  }

  const find = (call: ForgeCall): { job: JobCtx, base: string } => {
    const { server, siteId, base } = target(call)
    const id = idParam(call, 'job')
    const job = jobsOf(call, server, siteId).find(entry => entry.id === id)
    if (!job)
      throw notFound()
    return { job, base }
  }

  on(`GET ${route}/scheduled-jobs`, (call) => {
    const { server, siteId, base } = target(call)
    return contextList(jobsOf(call, server, siteId), job => jobItem(job, base))
  })

  on(`POST ${route}/scheduled-jobs`, (call) => {
    const { server, siteId, base } = target(call)
    const body = call.body
    const schedule = body.frequency === 'custom' ? body.cron : FREQUENCIES[body.frequency as string]
    if (!schedule)
      throw invalidField('cron', 'The cron field is required when frequency is custom.')
    if (body.frequency === 'custom' && !isCron(schedule))
      throw invalidField('cron', 'The cron field must be a valid cron expression.')
    systemUser(body.user)
    const { cron } = createCronJobWithHeartbeat({
      serverId: server.native.id,
      name: body.name ?? '',
      schedule,
      command: body.command,
      attachStatusHq: body.heartbeat === true,
    }, call.ctx)
    const row = insertRecord({
      teamId: call.org.teamId,
      kind: 'scheduled-job',
      nativeId: cron.id,
      serverId: server.id,
      siteId: siteId ?? 0,
      data: { user: body.user, frequency: body.frequency, grace_period: body.grace_period ?? null },
    })
    act(call, server, `Creating scheduled job ${cron.name || cron.command}.`, {
      siteId: siteId ?? 0,
      script: () => scripts.addJob({ id: row.id, name: cron.name, user: body.user, schedule: cron.schedule, command: cron.command }),
    })
    return jobItem({ id: row.id, row, cron }, base)
  })

  on(`GET ${route}/scheduled-jobs/{job}`, (call) => {
    const { job, base } = find(call)
    return jobItem(job, base)
  })

  on(`DELETE ${route}/scheduled-jobs/{job}`, (call) => {
    const { job } = find(call)
    deleteCronJob(job.cron.id, call.org.teamId)
    deleteRecord(job.row)
    act(call, target(call).server, `Removing scheduled job ${job.cron.name || job.cron.command}.`, { siteId: job.row.siteId, script: () => scripts.removeJob(job.id) })
  })

  on(`GET ${route}/scheduled-jobs/{job}/output`, async (call) => {
    const { job, base } = find(call)
    const ran = job.cron.lastRunAt
    // What the job last printed, where the server can be read.
    const live = await readRemote(target(call).server, scripts.tail(scripts.jobLog({ id: job.id, user: job.row.data.user ?? 'forge' })))
    return {
      id: job.id,
      attrs: { output: live ?? (ran ? `Last run at ${ran} exited with code ${job.cron.lastExitCode ?? 0}.` : '') },
      self: `${base}/scheduled-jobs/${job.id}/output`,
    }
  })
}

jobRoutes('@$')
jobRoutes('@$%')

/** Create the scheduler job a Laravel site needs, and say which job it is. */
export function createSchedulerJob(call: ForgeCall, server: ServerCtx, siteId: number, directory: string): number {
  const { cron } = createCronJobWithHeartbeat({
    serverId: server.native.id,
    name: 'Laravel Scheduler',
    schedule: '* * * * *',
    command: `php ${directory}/artisan schedule:run`,
    attachStatusHq: false,
  }, call.ctx)
  return insertRecord({
    teamId: call.org.teamId,
    kind: 'scheduled-job',
    nativeId: cron.id,
    serverId: server.id,
    siteId,
    data: { user: 'forge', frequency: 'minutely' },
  }).id
}

export function removeJob(call: ForgeCall, jobId: number): void {
  const row = findRecord(call.org.teamId, 'scheduled-job', jobId)
  if (!row)
    return
  if (row.nativeId)
    deleteCronJob(row.nativeId, call.org.teamId)
  deleteRecord(row)
}

/** Create a daemon for a site integration (Horizon, Octane, Reverb...). */
export function createIntegrationProcess(call: ForgeCall, server: ServerCtx, siteId: number, name: string, command: string, directory: string): number {
  const { daemon } = createOrUpdateDaemon(server.native.id, { name, command, user: 'forge', replicas: 1, status: 'running' }, call.ctx)
  return insertRecord({
    teamId: call.org.teamId,
    kind: 'background-process',
    nativeId: daemon.id,
    serverId: server.id,
    siteId,
    data: { directory, created: timestamp() },
  }).id
}

export function removeProcess(call: ForgeCall, processId: number): void {
  const row = findRecord(call.org.teamId, 'background-process', processId)
  if (!row)
    return
  if (row.nativeId)
    deleteDaemon(row.nativeId, call.org.teamId)
  deleteRecord(row)
}
