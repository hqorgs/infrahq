/**
 * Stacks-aligned background job dispatcher with persistent tracking,
 * named queues (`critical`, `deployments`, `polling`, `backups`), retries,
 * dead-letter queue (DLQ) visibility, and realtime status broadcast.
 */
import type { BackgroundJobRecord } from '../Support/state-store'
import { generateId } from '../Support/crypto'
import { publishRealtimeEvent } from '../Support/realtime-bus'
import { insertBackgroundJob, listBackgroundJobs, updateBackgroundJobStatus } from '../Support/state-store'

export type InfraQueueName = 'critical' | 'deployments' | 'polling' | 'backups' | 'webhooks'

export type JobHandler = (payload: Record<string, unknown>, job: BackgroundJobRecord) => Promise<void>

const handlers = new Map<string, JobHandler>()

export function registerInfraJob(jobName: string, handler: JobHandler): void {
  handlers.set(jobName, handler)
}

export async function dispatchInfraJob(input: {
  teamId: string
  queue: InfraQueueName
  jobName: string
  payload: Record<string, unknown>
  maxAttempts?: number
  runImmediately?: boolean
}): Promise<BackgroundJobRecord> {
  const job: BackgroundJobRecord = {
    id: generateId('job'),
    teamId: input.teamId,
    queue: input.queue,
    jobName: input.jobName,
    payload: input.payload,
    status: 'queued',
    attempts: 0,
    maxAttempts: Math.max(1, Math.min(5, input.maxAttempts ?? 3)),
    createdAt: new Date().toISOString(),
  }

  insertBackgroundJob(job)
  publishRealtimeEvent(`private-team.${job.teamId}.jobs`, 'job.queued', { id: job.id, queue: job.queue, jobName: job.jobName })

  const handler = handlers.get(job.jobName)
  if (handler && input.runImmediately !== false) {
    await executeJobWithRetries(job, handler)
  }
  return job
}

async function executeJobWithRetries(job: BackgroundJobRecord, handler: JobHandler): Promise<void> {
  for (let attempt = 1; attempt <= job.maxAttempts; attempt++) {
    job.attempts = attempt
    job.status = 'running'
    updateBackgroundJobStatus(job.id, { status: 'running', attempts: attempt })

    try {
      await handler(job.payload, job)
      job.status = 'completed'
      job.finishedAt = new Date().toISOString()
      updateBackgroundJobStatus(job.id, { status: 'completed', attempts: attempt, finishedAt: job.finishedAt })
      publishRealtimeEvent(`private-team.${job.teamId}.jobs`, 'job.completed', { id: job.id, jobName: job.jobName, attempts: attempt })
      return
    }
    catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      job.lastError = message
      const isFinal = attempt === job.maxAttempts
      job.status = isFinal ? 'dlq' : 'failed'
      job.finishedAt = isFinal ? new Date().toISOString() : undefined
      updateBackgroundJobStatus(job.id, {
        status: job.status,
        attempts: attempt,
        lastError: message,
        finishedAt: job.finishedAt,
      })
      if (isFinal) {
        publishRealtimeEvent(`private-team.${job.teamId}.jobs`, 'job.dlq', { id: job.id, jobName: job.jobName, error: message })
      }
    }
  }
}

export function getTeamJobsOverview(teamId = 'team-default'): {
  jobs: BackgroundJobRecord[]
  counts: { queued: number, running: number, completed: number, dlq: number }
} {
  const jobs = listBackgroundJobs(teamId, 50)
  return {
    jobs,
    counts: {
      queued: jobs.filter(j => j.status === 'queued').length,
      running: jobs.filter(j => j.status === 'running').length,
      completed: jobs.filter(j => j.status === 'completed').length,
      dlq: jobs.filter(j => j.status === 'dlq').length,
    },
  }
}


/**
 * Retries a failed or DLQ background job by ID (`#292`).
 */
export async function retryInfraJob(id: string, teamId = 'team-default'): Promise<{ ok: true, job: BackgroundJobRecord } | { ok: false, error: string }> {
  const { getBackgroundJobById } = await import('../Support/state-store')
  const existing = getBackgroundJobById(id, teamId)
  if (!existing)
    return { ok: false, error: 'Background job not found' }
  const handler = handlers.get(existing.jobName)
  existing.status = 'queued'
  existing.lastError = undefined
  updateBackgroundJobStatus(existing.id, { status: 'queued', attempts: 0 })
  if (handler) {
    await executeJobWithRetries(existing, handler)
  }
  return { ok: true, job: existing }
}

export default {
  name: 'JobDispatcher',
  enabled: false,
  async handle() {},
}
