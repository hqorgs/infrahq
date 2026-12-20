/**
 * Deployments: triggering one, following it, and the settings around it
 * (script, hook, push to deploy, deploy key, webhooks).
 *
 * A deployment made here is an InfraHQ deployment of the site's project, so
 * it runs the same pipeline, honours deploy freezes, and appears in the
 * dashboard with every other deploy.
 */
import type { DeploymentRecord } from '../../../../Support/state-store'
import type { SiteCtx } from '../context'
import type { ForgeCall, ForgeItem, ForgeList } from '../engine'
import type { ForgeRow } from '../store'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { generateOpaqueToken } from '../../../../Support/crypto'
import {
  getDeployment,
  listDeployments,
  updateDeploymentStatus,
  updateProjectDeployHook,
  updateSite,
} from '../../../../Support/state-store'
import { triggerDeployment } from '../../../DeploymentEngineService'
import { generateAtomicDeployScript } from '../../../ForgeServerService'
import { allSites, recordEvent, remoteSite, serverOf, siteOf, sitePath, stamp } from '../context'
import { idParam } from '../engine'
import { conflict, failedAction, ForgeError, invalidField, notFound } from '../http'
import { on } from '../registry'
import { act, cancelRemote, isLinked } from '../remote'
import * as scripts from '../remote-scripts'
import { resource } from '../resource'
import { findRecord, handlesFor, insertRecord, patchRecord, seal, unseal, updateRecord } from '../store'
import { projectOf } from './sites'

interface DeploymentCtx {
  id: number
  row: ForgeRow
  native: DeploymentRecord
  site: SiteCtx
}

const STATUS: Record<DeploymentRecord['status'], string> = {
  queued: 'queued',
  building: 'deploying',
  migrating: 'deploying',
  healthcheck: 'deploying',
  live: 'finished',
  failed: 'failed',
  rolled_back: 'cancelled',
  cancelled: 'cancelled',
}

/** A site's deployments, newest first. */
function deploymentsOf(call: ForgeCall, site: SiteCtx): DeploymentCtx[] {
  const projectId = site.native.projectId
  if (!projectId)
    return []
  // Oldest first here, so handles made for deployments that began outside
  // this API are numbered in the order they happened.
  const natives = listDeployments(call.org.teamId, projectId, 500).reverse()
  const handles = handlesFor(call.org.teamId, 'deployment', natives.map(native => ({
    nativeId: native.id,
    scope: { serverId: site.server.id, siteId: site.id },
    createdAt: stamp(native.createdAt) ?? undefined,
  })))
  return natives
    .map((native) => {
      const row = handles.get(native.id)!
      return { id: row.id, row, native, site }
    })
    .sort((a, b) => b.id - a.id)
}

function deploymentItem(call: ForgeCall, deployment: DeploymentCtx): ForgeItem {
  const { native, row, site } = deployment
  // A deployment run on the server knows its commit only once the script has
  // finished, and says nothing about it until then.
  const commit = row.data.on_server
    ? { hash: row.data.commit_hash ?? null, author: row.data.commit_author ?? null, message: row.data.commit_message ?? null }
    : { hash: native.commitSha || null, author: native.author || null, message: native.commitMessage || null }
  const item: ForgeItem = {
    id: deployment.id,
    attrs: {
      commit: { ...commit, branch: native.branch || null },
      type: row.data.type ?? 'manual',
      status: STATUS[native.status],
      started_at: stamp(native.createdAt),
      ended_at: stamp(native.finishedAt) ?? '',
      created_at: stamp(native.createdAt),
      updated_at: stamp(native.finishedAt) ?? stamp(native.createdAt),
      commit_hash: commit.hash,
      commit_message: commit.message,
      commit_author: commit.author,
    },
    self: `${sitePath(call, site.server.id, site.id)}/deployments/${deployment.id}`,
  }
  const include = call.query.include
  if (include?.includes('site')) {
    item.rels = { site: { type: 'sites', id: site.id } }
    item.included = [{ shape: 'SiteResource', item: { id: site.id, attrs: { name: site.native.domain }, self: sitePath(call, site.server.id, site.id) } }]
  }
  return item
}

function deploymentList(call: ForgeCall, deployments: DeploymentCtx[]): ForgeList<DeploymentCtx> {
  return { rows: deployments, idOf: deployment => deployment.id, toItem: deployment => deploymentItem(call, deployment), desc: true }
}

function deploymentOf(call: ForgeCall, site = siteOf(call)): DeploymentCtx {
  const row = findRecord(call.org.teamId, 'deployment', idParam(call, 'deployment'))
  if (!row || row.siteId !== site.id || !row.nativeId)
    throw notFound()
  const native = getDeployment(row.nativeId, call.org.teamId)
  if (!native)
    throw notFound()
  return { id: row.id, row, native, site }
}

on('GET @$%/deployments', call => deploymentList(call, deploymentsOf(call, siteOf(call))))

on('GET @$/deployments', (call) => {
  const server = serverOf(call)
  const deployments = allSites(call.org.teamId, server).flatMap(site => deploymentsOf(call, site))
  return deploymentList(call, deployments.sort((a, b) => b.id - a.id))
})

on('POST @$%/deployments', (call) => {
  const site = siteOf(call)
  return deploymentItem(call, deploy(call, site, 'manual'))
})

/** Run a deployment of a site through InfraHQ's deployment engine. */
export function deploy(call: ForgeCall, site: SiteCtx, type: 'manual' | 'push' | 'hook'): DeploymentCtx {
  const project = projectOf(call, site)
  const result = triggerDeployment({ projectId: project.id, branch: site.row.data.branch ?? undefined }, call.ctx)
  if (!result.ok) {
    // A frozen project is the one refusal a caller can do something about.
    if (result.status === 423)
      throw new ForgeError(423, result.error)
    throw result.status === 404 ? notFound() : failedAction(result.error)
  }
  const native = result.deployment
  const row = insertRecord({
    teamId: call.org.teamId,
    kind: 'deployment',
    nativeId: native.id,
    serverId: site.server.id,
    siteId: site.id,
    data: { type },
  })
  if (isLinked(site.server))
    return deployOnServer(call, { id: row.id, row, native, site })
  updateRecord(site.row, { data: { deployment_status: STATUS[native.status] } })
  updateSite(site.native.id, { currentReleaseSha: native.commitSha }, call.org.teamId)
  recordEvent(call, site.server.id, `Deploying ${site.native.domain}.`, native.buildLogs.join('\n'), site.id)
  return { id: row.id, row, native, site }
}

/** The deploy script a site has, or the one it starts with. */
function deployScript(site: SiteCtx): string {
  if (site.row.data.deployment_script != null)
    return site.row.data.deployment_script
  return isLinked(site.server) ? scripts.defaultDeployScript() : generateAtomicDeployScript(site.native, site.row.data.branch ?? 'main')
}

/**
 * Run the site's deploy script on its server. The deployment is `deploying`
 * until the script exits; what it printed is the deployment's log, and its
 * exit code decides between `finished` and `failed`.
 */
function deployOnServer(call: ForgeCall, deployment: DeploymentCtx): DeploymentCtx {
  const { native, site, row } = deployment
  const teamId = call.org.teamId
  const started = Date.now()
  updateDeploymentStatus(native.id, { status: 'building', buildLogs: [`Queued on ${site.server.native.name}.`] }, teamId)
  native.status = 'building'
  native.buildLogs = [`Queued on ${site.server.native.name}.`]
  updateRecord(site.row, { data: { deployment_status: 'deploying' } })
  updateRecord(row, { data: { on_server: true } })
  const script = deployScript(site)
  const target = remoteSite(site)
  const event = act(call, site.server, `Deploying ${site.native.domain}.`, {
    siteId: site.id,
    timeoutMs: 30 * 60_000,
    script: () => scripts.deploy({ site: target, script, branch: site.row.data.branch ?? 'main', env: { FORGE_DEPLOYMENT_ID: String(row.id) } }),
    // The log fills in while the script runs, so `forge deploy` and a
    // dashboard watching it show what the server is doing now.
    progress: output => void updateDeploymentStatus(native.id, { buildLogs: output.split('\n').filter(line => !scripts.DEPLOYED.test(line)) }, teamId),
    unfinished: { records: [{ id: site.row.id, data: { deployment_status: null } }], deployment: { id: native.id, teamId } },
    done: (result) => {
      const ended: Record<string, string> = {}
      const lines = result.output.split('\n').filter((line) => {
        const match = scripts.DEPLOYED.exec(line)
        if (match)
          ended[match[1]!] = match[2]!
        return !match
      })
      const commit = /^[0-9a-f]{7,40}$/.test(ended.COMMIT ?? '') ? ended.COMMIT : undefined
      updateDeploymentStatus(native.id, {
        // 130 is a deployment that was told to stop.
        status: result.ok ? 'live' : result.exitCode === 130 ? 'cancelled' : 'failed',
        buildLogs: lines,
        durationMs: Date.now() - started,
        finishedAt: new Date().toISOString(),
      }, teamId)
      if (commit) {
        patchRecord(row.id, { data: { commit_hash: commit, commit_author: ended.AUTHOR ?? null, commit_message: ended.MESSAGE ?? null } })
        if (result.ok)
          updateSite(site.native.id, { currentReleaseSha: commit.slice(0, 12) }, teamId)
      }
      // Idle again either way: the deployment itself says how it went, and a
      // site left showing a status would be refused its next deploy.
      patchRecord(site.row.id, { data: { deployment_status: null } })
    },
  })
  if (event)
    updateRecord(row, { data: { event_id: event } })
  return deployment
}

on('GET @$%/deployments/{deployment}', call => deploymentItem(call, deploymentOf(call)))

on('GET @$%/deployments/{deployment}/log', (call) => {
  const deployment = deploymentOf(call)
  return {
    id: deployment.id,
    attrs: { output: deployment.native.buildLogs.join('\n') },
    self: `${sitePath(call, deployment.site.server.id, deployment.site.id)}/deployments/${deployment.id}/log`,
  }
})

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

on('GET @$%/deployments/status', (call) => {
  const site = siteOf(call)
  const latest = deploymentsOf(call, site)[0]
  return {
    id: site.id,
    attrs: { status: latest ? STATUS[latest.native.status] : null, started_at: latest ? stamp(latest.native.createdAt) : '' },
    self: `${sitePath(call, site.server.id, site.id)}/deployments/status`,
  }
})

// Resetting the status cancels a deployment that is still running. On a
// linked server that stops the script: one still waiting never starts, and
// one that is running has its processes ended.
on('DELETE @$%/deployments/status', async (call) => {
  const site = siteOf(call)
  const latest = deploymentsOf(call, site)[0]
  if (latest && STATUS[latest.native.status] !== 'finished' && STATUS[latest.native.status] !== 'failed' && STATUS[latest.native.status] !== 'cancelled') {
    updateDeploymentStatus(latest.native.id, { status: 'cancelled', finishedAt: new Date().toISOString() }, call.org.teamId)
    if (latest.row.data.event_id)
      await cancelRemote(site.server, Number(latest.row.data.event_id))
  }
  updateRecord(site.row, { data: { deployment_status: null } })
  recordEvent(call, site.server.id, `Resetting deployment status of ${site.native.domain}.`, '', site.id)
})

// ---------------------------------------------------------------------------
// Script
// ---------------------------------------------------------------------------

function scriptItem(call: ForgeCall, site: SiteCtx): ForgeItem {
  return {
    id: site.id,
    attrs: {
      content: deployScript(site),
      auto_source: site.row.data.auto_source ?? true,
    },
    self: `${sitePath(call, site.server.id, site.id)}/deployments/script`,
  }
}

on('GET @$%/deployments/script', call => scriptItem(call, siteOf(call)))

on('PUT @$%/deployments/script', (call) => {
  const site = siteOf(call)
  updateRecord(site.row, { data: { deployment_script: call.body.content, auto_source: call.body.auto_source ?? site.row.data.auto_source ?? true } })
  return scriptItem(call, site)
})

// ---------------------------------------------------------------------------
// Deploy hook and push to deploy
// ---------------------------------------------------------------------------

function hookItem(call: ForgeCall, site: SiteCtx): ForgeItem {
  const token = unseal(site.row.data.deploy_hook_sealed)
  return {
    id: site.id,
    // A project made outside this API keeps its hook token to itself until
    // the hook is regenerated here.
    attrs: { url: token ? `${call.root.replace(/\/forge$/, '')}/hooks/deploy/${token}` : '' },
    self: `${sitePath(call, site.server.id, site.id)}/deployments/deploy-hook`,
  }
}

on('GET @$%/deployments/deploy-hook', (call) => {
  const site = siteOf(call)
  projectOf(call, site)
  return hookItem(call, site)
})

on('PUT @$%/deployments/deploy-hook', (call) => {
  const site = siteOf(call)
  const project = projectOf(call, site)
  const token = generateOpaqueToken('hook')
  updateProjectDeployHook(project.id, token, call.org.teamId)
  updateRecord(site.row, { data: { deploy_hook_sealed: seal(token) } })
  recordEvent(call, site.server.id, `Regenerating deploy hook of ${site.native.domain}.`, '', site.id)
  return hookItem(call, site)
})

on('POST @$%/deployments/push-to-deploy', (call) => {
  const site = siteOf(call)
  if (!site.row.data.repository)
    throw conflict('This site has no repository installed.')
  updateRecord(site.row, { data: { quick_deploy: true } })
})

on('DELETE @$%/deployments/push-to-deploy', (call) => {
  updateRecord(siteOf(call).row, { data: { quick_deploy: false } })
})

// ---------------------------------------------------------------------------
// Deploy key
// ---------------------------------------------------------------------------

function deployKeyItem(call: ForgeCall, site: SiteCtx): ForgeItem {
  return {
    id: site.id,
    attrs: { key: site.row.data.deploy_key ?? null },
    self: `${sitePath(call, site.server.id, site.id)}/deploy-key`,
  }
}

on('GET @$%/deploy-key', call => deployKeyItem(call, siteOf(call)))

on('POST @$%/deploy-key', (call) => {
  const site = siteOf(call)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)
  const type = Buffer.from('ssh-ed25519')
  const length = (value: number): Buffer => {
    const buffer = Buffer.alloc(4)
    buffer.writeUInt32BE(value)
    return buffer
  }
  const blob = Buffer.concat([length(type.length), type, length(raw.length), raw])
  updateRecord(site.row, {
    data: {
      deploy_key: `ssh-ed25519 ${blob.toString('base64')} deploy@${site.native.domain}`,
      deploy_key_fingerprint: `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`,
      deploy_key_private_sealed: seal(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()),
    },
  })
  return deployKeyItem(call, site)
})

on('DELETE @$%/deploy-key', (call) => {
  const site = siteOf(call)
  if (!site.row.data.deploy_key)
    throw notFound()
  updateRecord(site.row, { data: { deploy_key: null, deploy_key_fingerprint: null, deploy_key_private_sealed: null } })
})

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

resource({
  kind: 'deployment-webhook',
  route: '@$%/webhooks',
  param: 'deploymentWebhook',
  ops: 'lcrd',
  create: (call) => {
    let url: URL
    try {
      url = new URL(call.body.url)
    }
    catch {
      throw invalidField('url', 'The url field must be a valid URL.')
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
      throw invalidField('url', 'The url field must be a valid URL.')
    return { data: { url: url.toString() } }
  },
  attrs: row => ({ url: row.data.url, created_at: row.createdAt, updated_at: row.updatedAt }),
})

