#!/usr/bin/env bun
/**
 * Runs InfraHQ in production as one unit, for a container or a systemd service.
 *
 * Production is more than one process: the web server renders the pages and
 * forwards /api to the API server, and the scheduler polls the clouds. This
 * starts them as config/cloud.ts does on a server, passes a stop signal on to
 * each, and ends when any one of them ends, so that whatever supervises this
 * process (Docker, Kubernetes, systemd) sees the failure and restarts it all.
 *
 *   APP_KEY             required, 32 characters or more
 *   PORT                the web server, reachable from outside (3000)
 *   PORT_API            the API server, on 127.0.0.1 only (3008)
 *   INFRAHQ_DB_PATH     the SQLite file (database/infrahq-state.sqlite)
 *   INFRAHQ_SCHEDULER   "off" to leave the scheduler out
 *
 * The state is one SQLite file, so run one copy of this per file.
 */
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'

export interface ProductionProcess {
  name: string
  command: string[]
  env: Record<string, string>
}

export interface ProductionPlan {
  databasePath: string
  processes: ProductionProcess[]
}

const ROOT = resolve(import.meta.dir, '..')
const EXAMPLE_KEYS = /change.?me|replace|example|secret.?key|your.?key/i

function port(name: string, value: string | undefined, fallback: number): number {
  const parsed = value?.trim() ? Number(value) : fallback
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535)
    throw new Error(`${name} must be a port between 1 and 65535, not "${value}".`)
  return parsed
}

/** What would be started for this environment. Throws when it cannot run safely. */
export function planProduction(env: Record<string, string | undefined>, root = ROOT): ProductionPlan {
  const key = (env.APP_KEY ?? '').trim()
  if (key.length < 32 || EXAMPLE_KEYS.test(key))
    throw new Error('Set APP_KEY to a secret of 32 characters or more, for example from `openssl rand -hex 32`. It encrypts the stored cloud credentials, so keep a copy: without it they cannot be read again.')

  const web = port('PORT', env.PORT, 3000)
  const api = port('PORT_API', env.PORT_API, 3008)
  if (web === api)
    throw new Error(`PORT and PORT_API are both ${web}. The web server and the API server need a port each.`)

  const databasePath = resolve(root, env.INFRAHQ_DB_PATH?.trim() || 'database/infrahq-state.sqlite')
  const shared = {
    APP_ENV: env.APP_ENV?.trim() || 'production',
    NODE_ENV: 'production',
    // The accounts and the control plane share one file; see config/database.ts.
    DB_CONNECTION: 'sqlite',
    INFRAHQ_DB_PATH: databasePath,
    // The login and token routes without the framework's admin dashboard.
    STACKS_DEFAULT_ROUTES: env.STACKS_DEFAULT_ROUTES?.trim() || 'auth',
  }
  const installed = (file: string) => join(root, 'node_modules/@stacksjs', file)
  const processes: ProductionProcess[] = [
    {
      name: 'api',
      command: ['bun', '--smol', installed('actions/dist/serve/api.js')],
      env: { ...shared, PORT: String(api), API_HOST: '127.0.0.1' },
    },
    {
      name: 'web',
      command: ['bun', '--smol', installed('buddy/dist/serve-entry.js')],
      env: { ...shared, PORT: String(web), PORT_API: String(api), API_URL: `http://127.0.0.1:${api}` },
    },
  ]
  if (!/^(?:off|0|false|no)$/i.test(env.INFRAHQ_SCHEDULER?.trim() ?? '')) {
    processes.push({
      name: 'scheduler',
      command: ['bun', '--smol', installed('buddy/dist/cli.js'), 'schedule:run'],
      env: shared,
    })
  }
  return { databasePath, processes }
}

/** Starts everything and resolves with the exit code once all of it has stopped. */
export async function runProduction(plan: ProductionPlan, root = ROOT, graceMs = 20_000): Promise<number> {
  const folder = dirname(plan.databasePath)
  mkdirSync(folder, { recursive: true })
  try {
    accessSync(folder, constants.W_OK)
    if (existsSync(plan.databasePath))
      accessSync(plan.databasePath, constants.W_OK)
  }
  catch {
    throw new Error(`${plan.databasePath} is not writable by user ${process.getuid?.() ?? 'unknown'}. Give the mounted volume to that user.`)
  }

  const children = plan.processes.map(({ name, command, env }) => ({
    name,
    child: Bun.spawn(command, { cwd: root, env: { ...process.env, ...env }, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' }),
  }))
  let stopping = false
  const stop = (signal: NodeJS.Signals) => {
    stopping = true
    for (const { child } of children)
      child.kill(signal)
  }
  const onSignal = (signal: NodeJS.Signals) => stop(signal)
  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)

  const first = await Promise.race(children.map(({ name, child }) => child.exited.then(code => ({ name, code }))))
  const failed = !stopping
  if (failed) {
    console.error(`[infrahq] The ${first.name} process ended with status ${first.code}; stopping the rest.`)
    stop('SIGTERM')
  }
  const force = setTimeout(() => children.forEach(({ child }) => child.kill('SIGKILL')), graceMs)
  await Promise.all(children.map(({ child }) => child.exited))
  clearTimeout(force)
  process.off('SIGTERM', onSignal)
  process.off('SIGINT', onSignal)
  return failed ? first.code || 1 : 0
}

if (import.meta.main) {
  try {
    process.exit(await runProduction(planProduction(process.env)))
  }
  catch (error) {
    console.error(`[infrahq] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
