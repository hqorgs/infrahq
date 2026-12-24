import type { RemoteResult } from '../../app/Services/Compat/Forge/remote'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { getCloudCommand, runCloudCommand } from '../../app/Services/Compat/CloudCompatService'
import { allServers, allSites } from '../../app/Services/Compat/Forge/context'
import { remoteSettled, setRemoteRunner } from '../../app/Services/Compat/Forge/remote'
import { updateRecord } from '../../app/Services/Compat/Forge/store'
import { getVaporCommand, runVaporCommand } from '../../app/Services/Compat/VaporCompatService'
import { createProject } from '../../app/Services/DeploymentEngineService'
import { attachSiteToServer, provisionServer } from '../../app/Services/ForgeServerService'
import { runServerCommand } from '../../app/Services/ServerCommandService'
import { listAuditLogs } from '../../app/Support/state-store'
import { signUp, useProductionInstall } from '../access/harness'

useProductionInstall()

let scripts: string[] = []
let result: Partial<RemoteResult> = {}

beforeEach(() => {
  scripts = []
  result = { output: 'all good' }
  setRemoteRunner(async (_target, script) => {
    scripts.push(script)
    return { ok: true, exitCode: 0, output: '', durationMs: 1, hostKey: '', ...result }
  })
})
afterEach(async () => {
  await remoteSettled()
  setRemoteRunner(null)
})

/** The commands inside the scripts that were sent, which carry them in base64. */
function ranOnServer(): string {
  return scripts.flatMap(script => [...script.matchAll(/printf %s '([^']+)' \| base64 -d/g)]).map(match => atob(match[1]!)).join('\n')
}

function setup(linked: boolean) {
  const { ctx } = signUp('alice@example.com')
  const { project, productionEnv } = createProject({ name: 'Shop', repoUrl: 'https://github.com/acme/shop' }, ctx)
  const { server } = provisionServer({ name: 'web-1', provider: 'hetzner', region: 'fsn1' }, ctx)
  attachSiteToServer(server.id, { projectId: project.id, domain: 'shop.example.com' }, ctx)
  if (linked)
    updateRecord(allServers(ctx.teamId)[0]!.row, { data: { link: 'connected' } })
  return { ctx, project, env: productionEnv, server }
}

describe('a server nobody connected', () => {
  it('is not called running, hardened or given an address', () => {
    const { server } = setup(false)
    expect(server).toMatchObject({ status: 'provisioning', hardened: false, ipv4: '' })
    expect(server.lastProbeAt).toBeUndefined()
  })

  it('runs nothing and says so', async () => {
    const { ctx, project, env, server } = setup(false)
    expect(await runServerCommand(server.id, 'uptime', ctx)).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('Nothing was run') })
    for (const ran of [runVaporCommand(project.id, 'production', 'migrate --force', ctx), runCloudCommand(env.id, 'php artisan migrate --force', ctx)])
      expect(ran).toMatchObject({ ok: false, status: 409, command: { exitCode: 1, output: expect.stringContaining('Nothing was run') } })
    expect(scripts).toEqual([])
  })
})

describe('a connected server', () => {
  it('runs a command on the machine and answers with what it printed', async () => {
    const { ctx, server } = setup(true)
    expect(await runServerCommand(server.id, 'df -h', ctx)).toMatchObject({ ok: true, receipt: { status: 'finished', exitCode: 0, output: 'all good', command: 'df -h' } })
    expect(ranOnServer()).toContain('df -h')
    expect(listAuditLogs(ctx.teamId, 5).some(entry => entry.action === 'remote.command_started')).toBe(true)
  })

  it('runs a site command in the site, as its user', async () => {
    const { ctx, server } = setup(true)
    await runServerCommand(server.id, 'php artisan optimize', ctx)
    expect(scripts[0]).toContain('shop.example.com')
    expect(scripts[0]).toMatch(/sudo.*-u/)
    expect(ranOnServer()).toContain('php artisan optimize')
  })

  it('reports the exit code of a command that failed', async () => {
    const { ctx, project, env, server } = setup(true)
    result = { ok: false, exitCode: 3, output: 'no such table' }
    expect(await runServerCommand(server.id, 'uptime', ctx)).toMatchObject({ ok: true, receipt: { status: 'failed', exitCode: 3 } })
    const vapor = runVaporCommand(project.id, 'production', 'migrate --force', ctx)
    const cloud = runCloudCommand(env.id, 'php artisan migrate --force', ctx)
    expect(vapor.command?.status).toBe('running')
    await remoteSettled()
    expect(getVaporCommand(vapor.command!.id, ctx.teamId)).toMatchObject({ status: 'failed', exitCode: 3, output: 'no such table' })
    expect(getCloudCommand(cloud.command!.id, ctx.teamId)).toMatchObject({ status: 'command.failure', exitCode: 3 })
  })

  it('stays inside the allowlist and the workspace', async () => {
    const { ctx, server } = setup(true)
    const mallory = signUp('mallory@example.com')
    expect(await runServerCommand(server.id, 'uptime; id', ctx)).toMatchObject({ ok: false, status: 400 })
    expect(await runServerCommand(server.id, 'uptime', mallory.ctx)).toMatchObject({ ok: false, status: 404 })
    expect(scripts).toEqual([])
    expect(allSites(mallory.teamId)).toEqual([])
  })
})
