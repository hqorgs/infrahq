/**
 * A linked site's nginx configuration, made from its records.
 *
 * The names a site answers to, the certificates those names have, its
 * redirect rules and the paths it asks a password for are separate
 * resources in this API and one file on the server. Whenever any of them
 * changes the file is written again from all of them, as they are when the
 * server gets to it, not as they were when the request was made.
 */
import type { SiteCtx } from './context'
import type { ForgeCall } from './engine'
import type { RemoteResult } from './remote'
import { recordEvent, remoteSite } from './context'
import { act, isLinked } from './remote'
import * as scripts from './remote-scripts'
import { getRecordById, listRecords, patchRecord, unseal } from './store'

export interface SiteTask {
  script: () => string
  done: (result: RemoteResult) => void
}

function passwordFile(key: string, ruleId: number): string {
  return `/etc/nginx/forge-auth/${key}/${ruleId}`
}

/** The configuration a site's records add up to now, and the script that puts its password files in place. */
export function siteNginx(teamId: string, site: SiteCtx): { config: string, prepare: string } {
  const target = remoteSite(site)
  const scope = { serverId: site.server.id, siteId: site.id }
  // Only a certificate that is on the server can be named in the file: nginx
  // will not start with a path that is not there.
  const certificates = listRecords(teamId, 'certificate', { siteId: site.id })
    .filter(row => row.data.active && row.status === 'installed' && row.data.server_files)
  const domains = listRecords(teamId, 'domain', scope)
    .filter(row => row.name && row.status !== 'disabled')
    .map(row => ({
      name: row.name!,
      www: row.data.www_redirect_type ?? 'none',
      wildcard: Boolean(row.data.allow_wildcard_subdomains),
      tls: certificates.find(certificate => certificate.parentId === row.id)?.data.server_files ?? null,
    }))
  const redirects = listRecords(teamId, 'redirect-rule', scope)
    .sort((a, b) => (a.data.position ?? a.id) - (b.data.position ?? b.id) || a.id - b.id)
    .map(row => ({ from: String(row.data.from), to: String(row.data.to), type: row.data.type }))
  const rules = listRecords(teamId, 'security-rule', scope)
  const config = scripts.nginxConfig(target, {
    domains,
    redirects,
    protect: rules.map(row => ({ name: row.name, path: row.data.path, file: passwordFile(target.domain, row.id) })),
  })
  const prepare = scripts.passwordFiles(target.domain, rules.map(row => ({
    file: passwordFile(target.domain, row.id),
    credentials: ((row.data.credentials ?? []) as Array<Record<string, any>>).map(entry => ({ username: String(entry.username), password: unseal(entry.password_sealed) })),
  })))
  return { config, prepare }
}

/**
 * The task that brings the server's file up to date. The configuration is
 * built when the server gets to the task, so a certificate that failed to
 * install a moment earlier is not in it.
 */
export function siteTask(teamId: string, site: SiteCtx): SiteTask {
  let previous: string | null = null
  let written = false
  return {
    script: () => {
      const row = getRecordById(site.row.id)
      if (!row)
        return 'echo "The site has been removed."\n'
      const now: SiteCtx = { ...site, row }
      const target = remoteSite(now)
      // A configuration someone wrote by hand is theirs. Replacing it would
      // undo their work, so the change is refused and says why.
      if (row.data.nginx_edited)
        return `echo "The nginx configuration of ${target.domain} was edited by hand, so it was left as it is. Add this change to it yourself."\nexit 1\n`
      const { config, prepare } = siteNginx(teamId, now)
      previous = row.data.nginx_config ?? null
      patchRecord(row.id, { data: { nginx_config: config } })
      written = true
      return scripts.updateNginx(target.domain, config, prepare)
    },
    // nginx refused it and kept the old file, so this goes back to showing the old one.
    done: (result) => {
      if (written && !result.ok && result.exitCode !== 255)
        patchRecord(site.row.id, { data: { nginx_config: previous } })
    },
  }
}

/** Record a change to a site and, on a linked server, write its configuration again. */
export function reconfigure(call: ForgeCall, site: SiteCtx, description: string): number {
  if (!isLinked(site.server)) {
    recordEvent(call, site.server.id, description, '', site.id)
    return 0
  }
  return act(call, site.server, description, { siteId: site.id, ...siteTask(call.org.teamId, site) })
}
