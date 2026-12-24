import { join } from 'node:path'
import process from 'node:process'
import type { CloudAccess } from './CloudAccountAccess'

export type AwsAccess = Extract<CloudAccess, { provider: 'aws' }>

export type AwsJob = { access: AwsAccess } & (
  | { type: 'collect', label: string, regions: string[] }
  | { type: 'reboot' | 'poweron' | 'poweroff' | 'terminate' | 'delete-volume' | 'delete-security-group', region: string, target: string }
  | { type: 'snapshot', region: string, target: string, name: string }
  | { type: 'close-port', region: string, target: string, port: number }
)

export type AwsJobResult = { ok: true, data: any } | { ok: false, error: string }

const WORKER = join(import.meta.dir, '..', 'Support', 'aws-account-worker.ts')
const COLLECT_TIMEOUT_MS = 60_000
const ACTION_TIMEOUT_MS = 30_000

/** Runs one AWS job in its own process. It never throws; a failure is a result. */
export async function runAwsJob(job: AwsJob): Promise<AwsJobResult> {
  const timeoutMs = job.type === 'collect' ? COLLECT_TIMEOUT_MS : ACTION_TIMEOUT_MS
  const child = Bun.spawn([process.execPath, '--config=/dev/null', '--no-env-file', WORKER], {
    stdin: new Blob([JSON.stringify(job)]),
    stdout: 'pipe',
    stderr: 'ignore',
    // Lets a compiled InfraHQ binary run the script as bun would.
    env: { ...process.env, BUN_BE_BUN: '1' },
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, timeoutMs)
  try {
    const output = await new Response(child.stdout).text()
    await child.exited
    if (timedOut)
      return { ok: false, error: `AWS did not answer within ${timeoutMs / 1000}s.` }
    return JSON.parse(output) as AwsJobResult
  }
  catch {
    return { ok: false, error: 'The AWS worker stopped without a result.' }
  }
  finally {
    clearTimeout(timer)
  }
}
