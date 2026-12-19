/**
 * Which InfraHQ permission a Forge operation needs.
 *
 * Forge has its own permission vocabulary; InfraHQ authorises with its own
 * role matrix (`config/infrahq.ts`). An operation is mapped by what it
 * touches, most specific rule first, so a new operation in the contract lands
 * on a sensible permission without anyone having to remember to add it.
 */
import type { InfraPermission } from '../../../Support/team-permissions'
import type { ForgeOperation } from './contract'

type Rule = [pattern: RegExp, read: InfraPermission, write: InfraPermission]

const RULES: Rule[] = [
  // Secrets: anything that returns or stores credential material.
  [/\/(environment|deploy-key|composer\/credentials|npm\/credentials)\b/, 'secrets.view', 'secrets.manage'],
  [/\/servers\/\{server\}\/key$/, 'servers.view', 'keys.manage'],
  [/\/ssh-keys\b/, 'servers.view', 'keys.manage'],
  [/\/database\/password$/, 'databases.manage', 'databases.manage'],

  // Workspace administration.
  [/\/teams\/\{team\}\/(members|invites)\b/, 'servers.view', 'members.manage'],
  [/\/teams\b/, 'servers.view', 'teams.manage'],
  [/\/roles\b/, 'servers.view', 'members.manage'],
  [/\/(server-credentials|storage-providers)\b/, 'servers.view', 'accounts.manage'],
  [/\/orgs\/\{organization\}\/events$/, 'audit.view', 'audit.view'],
  [/\/events\b/, 'servers.view', 'servers.view'],

  // Deploying.
  [/\/(deployments|webhooks)\b/, 'deployments.view', 'deployments.create'],
  [/\/git$/, 'deployments.view', 'deployments.create'],

  // Running things on a box.
  [/\/commands\b/, 'servers.view', 'servers.ssh'],
  [/\/recipes\/\{recipe\}\/runs\b/, 'servers.view', 'servers.ssh'],
  [/\/forge-recipes\/\{forgeRecipe\}\/runs$/, 'servers.view', 'servers.ssh'],
  [/\/actions$/, 'servers.operate', 'servers.operate'],

  // Data.
  [/\/database\/backups\b/, 'servers.view', 'backups.manage'],
  [/\/database\b/, 'servers.view', 'databases.manage'],

  // Network edge of a site or server.
  [/\/firewall-rules\b/, 'servers.view', 'waf.manage'],
  [/\/(security-rules|redirect-rules)\b/, 'servers.view', 'waf.manage'],
  [/\/(domains|certificates)\b/, 'domains.view', 'domains.manage'],
  [/\/monitors\b/, 'servers.view', 'alerts.manage'],

  // Day-to-day operation of what already exists.
  [/\/(background-processes|scheduled-jobs|heartbeats|logs|integrations|healthcheck)\b/, 'servers.view', 'servers.operate'],
  [/\/servers\/archives\b/, 'servers.view', 'servers.provision'],
]

export function permissionFor(op: ForgeOperation): InfraPermission {
  const read = op.m === 'GET'
  for (const [pattern, readPermission, writePermission] of RULES) {
    if (pattern.test(op.p))
      return read ? readPermission : writePermission
  }
  // Everything left either reads inventory or changes how a server or site
  // is built, which is provisioning.
  return read ? 'servers.view' : 'servers.provision'
}
