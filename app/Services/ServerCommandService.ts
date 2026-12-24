/**
 * Runs maintenance commands on servers InfraHQ is connected to.
 *
 * Every way of running one ends up here: the dashboard, the API, and the Vapor
 * and Cloud APIs. A server that is not connected runs nothing and says so.
 */
import type { AuthContext } from '../Support/team-permissions'
import type { ServerCtx, SiteCtx } from './Compat/Forge/context'
import { getServer, recordAuditLog } from '../Support/state-store'
import { allServers, allSites, remoteSite } from './Compat/Forge/context'
import { linkedSites } from './Compat/Forge/linked-deploys'
import { act, isLinked, queueFull, remoteEnabled } from './Compat/Forge/remote'
import * as scripts from './Compat/Forge/remote-scripts'
import { isAllowedRemoteCommand, REMOTE_COMMAND_REFUSED } from './ForgeServerService'

export interface CommandState {
  status: 'running' | 'finished' | 'failed'
  /** Null while it runs, and when it never did. */
  exitCode: number | null
  output: string
}

type Started = { ok: true, state: CommandState } | { ok: false, status: number, error: string }

/** These act on the machine. Anything else needs the directory of a site. */
const ON_THE_MACHINE = /^(?:systemctl|uptime|df|free|uname|pantry) ?/

function start(ctx: AuthContext, server: ServerCtx, site: SiteCtx | undefined, command: string, update: (state: CommandState) => void): Started {
  if (queueFull(server))
    return { ok: false, status: 429, error: `${server.native.name} already has as much work waiting as it can take.` }
  act({ org: { teamId: ctx.teamId }, ctx }, server, `Running ${command}`, {
    siteId: site?.id,
    timeoutMs: 10 * 60_000,
    script: () => site ? scripts.command(remoteSite(site), command) : scripts.recipe('root', command),
    progress: output => update({ status: 'running', exitCode: null, output }),
    done: result => update({ status: result.ok ? 'finished' : 'failed', exitCode: result.exitCode, output: result.output }),
  })
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action: 'remote.command_started', targetType: site ? 'site' : 'server', targetId: (site ?? server).native.id, metadata: { command } })
  return { ok: true, state: { status: 'running', exitCode: null, output: '' } }
}

/** Runs a command in a project's directory. `update` is told what it has printed, and how it ended. */
export function startProjectCommand(projectId: string, command: string, ctx: AuthContext, update: (state: CommandState) => void): Started {
  const clean = command.trim()
  if (!isAllowedRemoteCommand(clean))
    return { ok: false, status: 422, error: REMOTE_COMMAND_REFUSED }
  const [site] = linkedSites(ctx.teamId, projectId)
  if (!site)
    return { ok: false, status: 409, error: 'Nothing was run: this project has no site on a connected server.' }
  return start(ctx, site.server, site, clean, update)
}

/** Runs a command on a server and waits for it, up to `waitMs`. */
export async function runServerCommand(serverId: string, command: string, ctx: AuthContext, waitMs = 60_000):
Promise<{ ok: true, receipt: CommandState & { targetId: string, command: string, executedAt: string } } | { ok: false, status: number, error: string }> {
  const clean = command.trim()
  if (!isAllowedRemoteCommand(clean))
    return { ok: false, status: 400, error: REMOTE_COMMAND_REFUSED }
  if (!getServer(serverId, ctx.teamId))
    return { ok: false, status: 404, error: 'Server not found' }
  const server = allServers(ctx.teamId).find(s => s.native.id === serverId)!
  if (!remoteEnabled() || !isLinked(server))
    return { ok: false, status: 409, error: `Nothing was run: InfraHQ is not connected to ${server.native.name}.` }

  let site: SiteCtx | undefined
  if (!ON_THE_MACHINE.test(clean)) {
    const sites = allSites(ctx.teamId, server)
    if (sites.length !== 1)
      return { ok: false, status: 422, error: sites.length ? 'This server has several sites. Run the command on one of them.' : 'This command needs a site, and the server has none.' }
    site = sites[0]
  }

  const executedAt = new Date().toISOString()
  let latest: CommandState = { status: 'running', exitCode: null, output: '' }
  const { promise, resolve } = Promise.withResolvers<void>()
  const started = start(ctx, server, site, clean, (state) => {
    latest = state
    if (state.status !== 'running')
      resolve()
  })
  if (!started.ok)
    return started
  const timer = setTimeout(resolve, waitMs)
  await promise
  clearTimeout(timer)
  return { ok: true, receipt: { ...latest, targetId: serverId, command: clean, executedAt } }
}
