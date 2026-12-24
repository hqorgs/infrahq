/**
 * Runs a project's deployment on the servers its sites are on.
 *
 * Every way of starting a deployment ends up here: the dashboard, the API, a
 * Git push, a deploy hook and the Forge API. The deployment engine asks which
 * sites a deployment reaches, and is told how it went on the machine.
 */
import type { DeploymentRecord } from '../../../Support/state-store'
import type { ServerCtx, SiteCtx } from './context'
import type { Actor } from './remote'
import { listSites, updateSite } from '../../../Support/state-store'
import { generateAtomicDeployScript } from '../../ForgeServerService'
import { allSites, remoteSite } from './context'
import { act, isLinked, queueFull, remoteEnabled } from './remote'
import * as scripts from './remote-scripts'
import { findRecordByNative, handleFor, patchRecord, updateRecord } from './store'

export type DeployTrigger = 'manual' | 'push' | 'hook'

export interface ServerOutcome {
  status: 'live' | 'failed' | 'cancelled'
  lines: string[]
  commit?: { sha: string, author?: string, message?: string }
}

/** The project's sites on servers InfraHQ can work on. */
export function linkedSites(teamId: string, projectId: string): SiteCtx[] {
  if (!remoteEnabled() || !listSites(teamId).some(site => site.projectId === projectId))
    return []
  return allSites(teamId).filter(site => site.native.projectId === projectId && isLinked(site.server))
}

/** The branch a site has checked out. A site without a repository has none. */
export function branchOf(site: SiteCtx): string | null {
  return site.row.data.branch ?? null
}

/** Whether a push may deploy this site: Forge's "push to deploy" switch, on unless it was turned off. */
export function deploysOnPush(site: SiteCtx): boolean {
  return site.row.data.quick_deploy !== false
}

export function busyServer(sites: SiteCtx[]): ServerCtx | null {
  return sites.find(site => queueFull(site.server))?.server ?? null
}

/** The deploy script a site has, or the one it starts with. */
export function deployScript(site: SiteCtx): string {
  if (site.row.data.deployment_script != null)
    return site.row.data.deployment_script
  return isLinked(site.server) ? scripts.defaultDeployScript() : generateAtomicDeployScript(site.native, branchOf(site) ?? 'main')
}

/** The full commit a finished deployment left its server on, or null when the server never said. */
export function deployedCommit(teamId: string, deploymentId: string): string | null {
  return findRecordByNative(teamId, 'deployment', deploymentId)?.data.commit_hash ?? null
}

/**
 * Run each site's deploy script on its server.
 *
 * `progress` is given every line printed so far, and `done` how it went once
 * every site has finished. The deployment is live only if all of them succeeded.
 */
export function deployToSites(
  deployment: DeploymentRecord,
  sites: SiteCtx[],
  actor: Actor,
  options: { trigger: DeployTrigger, commit?: string, progress: (lines: string[]) => void, done: (outcome: ServerOutcome) => void },
): void {
  const { teamId } = actor.org
  const first = sites[0]!
  const row = handleFor(teamId, 'deployment', deployment.id, { serverId: first.server.id, siteId: first.id })
  updateRecord(row, { data: { type: options.trigger, on_server: true } })

  const printed = sites.map((): string[] => [])
  const outcomes: ServerOutcome[] = []
  const all = () => sites.flatMap((site, i) => sites.length > 1 ? [`== ${site.native.domain} on ${site.server.native.name}`, ...printed[i]!] : printed[i]!)

  sites.forEach((site, i) => {
    updateRecord(site.row, { data: { deployment_status: 'deploying' } })
    const event = act(actor, site.server, `Deploying ${site.native.domain}.`, {
      siteId: site.id,
      timeoutMs: 30 * 60_000,
      script: () => scripts.deploy({
        site: remoteSite(site),
        script: deployScript(site),
        branch: branchOf(site) ?? deployment.branch,
        env: { FORGE_DEPLOYMENT_ID: String(row.id) },
        commit: options.commit,
      }),
      // The log fills in while the script runs, so `forge deploy` and a
      // dashboard watching it show what the server is doing now.
      progress: (output) => {
        printed[i] = output.split('\n').filter(line => !scripts.DEPLOYED.test(line))
        options.progress(all())
      },
      unfinished: { records: [{ id: site.row.id, data: { deployment_status: null } }], deployment: { id: deployment.id, teamId } },
      done: (result) => {
        const ended: Record<string, string> = {}
        printed[i] = result.output.split('\n').filter((line) => {
          const match = scripts.DEPLOYED.exec(line)
          if (match)
            ended[match[1]!] = match[2]!
          return !match
        })
        const sha = /^[0-9a-f]{7,40}$/.test(ended.COMMIT ?? '') ? ended.COMMIT : undefined
        // 130 is a deployment that was told to stop.
        const status = result.ok ? 'live' : result.exitCode === 130 ? 'cancelled' : 'failed'
        outcomes.push({ status, lines: [], commit: sha ? { sha, author: ended.AUTHOR, message: ended.MESSAGE } : undefined })
        if (sha) {
          patchRecord(row.id, { data: { commit_hash: sha, commit_author: ended.AUTHOR ?? null, commit_message: ended.MESSAGE ?? null } })
          if (result.ok)
            updateSite(site.native.id, { currentReleaseSha: sha.slice(0, 12) }, teamId)
        }
        // Idle again either way: the deployment itself says how it went, and a
        // site left showing a status would be refused its next deploy.
        patchRecord(site.row.id, { data: { deployment_status: null } })
        if (outcomes.length < sites.length)
          return options.progress(all())
        options.done({
          status: outcomes.find(o => o.status === 'failed')?.status ?? outcomes.find(o => o.status === 'cancelled')?.status ?? 'live',
          lines: all(),
          commit: outcomes.find(o => o.commit)?.commit,
        })
      },
    })
    updateRecord(row, { data: { event_ids: [...(row.data.event_ids ?? []), event] } })
  })
}
