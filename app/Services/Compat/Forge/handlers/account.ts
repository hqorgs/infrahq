/**
 * The caller, their organization, and who else is in it: users, teams,
 * roles, permissions and invitations.
 *
 * An InfraHQ workspace is a Forge organization. Forge teams are groupings
 * inside it, used to share servers, credentials and recipes; what a person
 * may actually do is still decided by their InfraHQ workspace role.
 */
import type { TeamMemberRecord } from '../../../../Support/state-store'
import type { ForgeCall, ForgeItem } from '../engine'
import type { ForgeRow } from '../store'
import { hashApiToken, generateOpaqueToken } from '../../../../Support/crypto'
import {
  createTeamInvite,
  findAppUserById,
  listTeamMembers,
  recordAuditLog,
  revokeTeamInvite,
} from '../../../../Support/state-store'
import { canIssueTokenWith } from '../../../../Support/team-permissions'
import { enforceWorkspaceQuota } from '../../../BillingService'
import { allServers, contextList, serverById, serverItem, stamp } from '../context'
import { forgeRequest } from '../contract'
import { idParam, mustExist, rowList } from '../engine'
import { ForgeError, forbidden, invalidField, notFound } from '../http'
import { on } from '../registry'
import { resource } from '../resource'
import { deleteRecord, findRecord, handleFor, handlesFor, insertRecord, listRecords, updateRecord } from '../store'
import { credentialItem, credentialsOf } from './credentials'
import { recipeApi } from './recipes'

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

interface UserCtx {
  id: number
  row: ForgeRow
  member: TeamMemberRecord
}

function nameOf(userId: string, email: string): string {
  return findAppUserById(userId)?.name || email.split('@')[0] || email
}

function orgUsers(teamId: string): UserCtx[] {
  const members = listTeamMembers(teamId)
  const handles = handlesFor(teamId, 'user', members.map(member => ({ nativeId: member.userId, createdAt: stamp(member.joinedAt) ?? undefined })))
  return members
    .map((member) => {
      const row = handles.get(member.userId)!
      return { id: row.id, row, member }
    })
    .sort((a, b) => a.id - b.id)
}

function currentUser(call: ForgeCall): ForgeItem {
  const row = handleFor(call.org.teamId, 'user', call.ctx.userId)
  return {
    id: row.id,
    attrs: { name: nameOf(call.ctx.userId, call.ctx.actorEmail), email: call.ctx.actorEmail, created_at: row.createdAt, updated_at: row.updatedAt },
    self: 'user',
  }
}

on('GET /user', currentUser)
on('GET /me', currentUser)

// ---------------------------------------------------------------------------
// Organizations
// ---------------------------------------------------------------------------

function organizationItem(call: ForgeCall): ForgeItem {
  const row = handleFor(call.org.teamId, 'organization', call.org.teamId, {}, stamp(call.org.createdAt) ?? undefined)
  return {
    id: row.id,
    attrs: { name: call.org.name, slug: call.org.slug, created_at: stamp(call.org.createdAt), updated_at: row.updatedAt },
    self: `orgs/${call.org.slug}`,
  }
}

on('GET /orgs', call => [organizationItem(call)])
on('GET @', organizationItem)

// ---------------------------------------------------------------------------
// Permissions and roles
// ---------------------------------------------------------------------------

/** Forge's permission names, in the order its API lists them. */
export const PERMISSIONS: string[] = forgeRequest('CreateRoleRequest').props!.permissions!.items!.e as string[]

function permissionItem(name: string): ForgeItem {
  const id = PERMISSIONS.indexOf(name) + 1
  return { id, attrs: { name }, self: `permissions/${id}` }
}

on('GET /permissions', () => PERMISSIONS.map(permissionItem))
on('GET /permissions/{permission}', call => permissionItem(mustExist(PERMISSIONS[idParam(call, 'permission') - 1])))

/** InfraHQ's four workspace roles, in Forge's permission vocabulary. */
const PREDEFINED: Array<{ role: TeamMemberRecord['role'], name: string, can: (permission: string) => boolean }> = [
  { role: 'owner', name: 'Owner', can: () => true },
  { role: 'admin', name: 'Admin', can: permission => permission !== 'organization:delete' && permission !== 'billing:manage' },
  {
    role: 'operator',
    name: 'Operator',
    can: permission => permission.endsWith(':view')
      || /^site:manage-(?:commands|deploys|queues|heartbeats)$/.test(permission)
      || /^server:(?:manage-services|manage-logs|create-daemons|delete-daemons|create-schedulers|delete-schedulers|create-backups|web-terminal)$/.test(permission),
  },
  { role: 'viewer', name: 'Viewer', can: permission => permission.endsWith(':view') },
]

/** Predefined roles share the id space of custom roles, so a `role_id` is never ambiguous. */
const GLOBAL = '*'

function predefinedRoles(): Array<{ row: ForgeRow, role: typeof PREDEFINED[number] }> {
  const handles = handlesFor(GLOBAL, 'role', PREDEFINED.map(role => ({ nativeId: role.role })))
  return PREDEFINED.map(role => ({ row: handles.get(role.role)!, role }))
}

function withPermissions(call: ForgeCall, item: ForgeItem, names: string[]): ForgeItem {
  if (call.query.include?.includes('permissions')) {
    item.rels = { permissions: names.map(name => ({ type: 'permissions', id: PERMISSIONS.indexOf(name) + 1 })) }
    item.included = names.map(name => ({ shape: 'PermissionResource', item: permissionItem(name) }))
  }
  return item
}

function predefinedItem(call: ForgeCall, entry: ReturnType<typeof predefinedRoles>[number]): ForgeItem {
  return withPermissions(call, {
    id: entry.row.id,
    attrs: { name: entry.role.name, created_at: entry.row.createdAt, updated_at: entry.row.updatedAt },
    self: `predefined-roles/${entry.row.id}`,
  }, PERMISSIONS.filter(entry.role.can))
}

on('GET /predefined-roles', call => predefinedRoles().map(entry => predefinedItem(call, entry)))
on('GET /predefined-roles/{role}', (call) => {
  const id = idParam(call, 'role')
  return predefinedItem(call, mustExist(predefinedRoles().find(entry => entry.row.id === id)))
})

const roles = resource({
  kind: 'role',
  route: '@/roles',
  param: 'role',
  ops: 'lcud',
  unique: 'name',
  create: call => ({ name: call.body.name, data: { permissions: call.body.permissions ?? [], description: call.body.description ?? null } }),
  update: (call, row) => ({ name: call.body.name, data: { permissions: call.body.permissions ?? row.data.permissions, description: call.body.description ?? row.data.description } }),
  attrs: row => ({ name: row.name, created_at: row.createdAt, updated_at: row.updatedAt }),
})

on('GET @/roles/{role}', (call) => {
  const { row, scoped } = roles.find(call)
  return withPermissions(call, roles.item(call, row, scoped), row.data.permissions ?? [])
})

on('GET @/roles/{role}/permissions', (call) => {
  const { row } = roles.find(call)
  return ((row.data.permissions ?? []) as string[]).map(permissionItem)
})

/** A role id from a request body: a custom role of this organization, or a predefined one. */
function roleById(call: ForgeCall, id: number, field: string): { id: number, native: TeamMemberRecord['role'] | null } {
  const predefined = predefinedRoles().find(entry => entry.row.id === id)
  if (predefined)
    return { id, native: predefined.role.role }
  if (findRecord(call.org.teamId, 'role', id))
    return { id, native: null }
  throw invalidField(field, `The selected ${field.replace(/[._]/g, ' ')} is invalid.`)
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

interface TeamMembership {
  id: number
  role_id: number | null
}

function membershipsFrom(call: ForgeCall, users: unknown): TeamMembership[] {
  if (!Array.isArray(users))
    return []
  const known = new Set(orgUsers(call.org.teamId).map(user => user.id))
  return users.map((user, index) => {
    if (!known.has(user.id))
      throw invalidField(`users.${index}.id`, `The selected users.${index}.id is invalid.`)
    return { id: user.id, role_id: user.role ? roleById(call, user.role.id, `users.${index}.role.id`).id : null }
  })
}

const teams = resource({
  kind: 'team',
  route: '@/teams',
  param: 'team',
  ops: 'lcrud',
  unique: 'name',
  attrs: row => ({ name: row.name, created_at: row.createdAt, updated_at: row.updatedAt }),
  create: call => ({ name: call.body.name, data: { users: membershipsFrom(call, call.body.users), servers: [], credentials: [], recipes: [] } }),
  update: (call, row) => ({ name: call.body.name, data: { users: call.body.users ? membershipsFrom(call, call.body.users) : row.data.users } }),
  created: (call, row) => {
    for (const invite of (call.body.invites ?? []) as Array<{ email: string, role?: { id: number } }>)
      createInvite(call, row, invite.email, invite.role?.id ?? null)
  },
  removing: (call, row) => {
    for (const invite of listRecords(call.org.teamId, 'team-invite', { parentId: row.id }))
      removeInvite(call, invite)
  },
})

function teamOf(call: ForgeCall): ForgeRow {
  return teams.find(call).row
}

function membershipItem(call: ForgeCall, team: ForgeRow, user: UserCtx, membership: TeamMembership): ForgeItem {
  return {
    id: user.id,
    attrs: { name: nameOf(user.member.userId, user.member.email), email: user.member.email, created_at: stamp(user.member.joinedAt), updated_at: team.updatedAt },
    self: `orgs/${call.org.slug}/teams/${team.id}/members/${user.id}`,
    rels: { role: membership.role_id ? { type: 'roles', id: membership.role_id } : null },
  }
}

function teamMembers(call: ForgeCall, team: ForgeRow): Array<{ user: UserCtx, membership: TeamMembership }> {
  const users = new Map(orgUsers(call.org.teamId).map(user => [user.id, user]))
  const members: Array<{ user: UserCtx, membership: TeamMembership }> = []
  for (const membership of (team.data.users ?? []) as TeamMembership[]) {
    const user = users.get(membership.id)
    if (user)
      members.push({ user, membership })
  }
  return members
}

function memberOf(call: ForgeCall, team: ForgeRow): { user: UserCtx, membership: TeamMembership } {
  const id = idParam(call, 'user')
  return mustExist(teamMembers(call, team).find(member => member.user.id === id))
}

on('GET @/teams/{team}/members', (call) => {
  const team = teamOf(call)
  return teamMembers(call, team).map(member => membershipItem(call, team, member.user, member.membership))
})

on('GET @/teams/{team}/members/{user}', (call) => {
  const team = teamOf(call)
  const member = memberOf(call, team)
  return membershipItem(call, team, member.user, member.membership)
})

on('PUT @/teams/{team}/members/{user}', (call) => {
  const team = teamOf(call)
  const member = memberOf(call, team)
  const role = roleById(call, call.body.role_id, 'role_id')
  const users = (team.data.users as TeamMembership[]).map(entry => entry.id === member.user.id ? { ...entry, role_id: role.id } : entry)
  updateRecord(team, { data: { users } })
  return membershipItem(call, team, member.user, { id: member.user.id, role_id: role.id })
})

on('DELETE @/teams/{team}/members/{user}', (call) => {
  const team = teamOf(call)
  const member = memberOf(call, team)
  updateRecord(team, { data: { users: (team.data.users as TeamMembership[]).filter(entry => entry.id !== member.user.id) } })
})

// ---------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------

/**
 * An invitation is a real workspace invite, so it passes the same two gates
 * the dashboard applies: the plan must have a seat free, and nobody can
 * invite someone at a role above their own. A custom role has no workspace
 * equivalent, so its invitee joins as a viewer.
 */
function createInvite(call: ForgeCall, team: ForgeRow, email: string, roleId: number | null): { row: ForgeRow, accept: string } {
  const role = roleId === null ? null : roleById(call, roleId, 'role_id')
  const quota = enforceWorkspaceQuota(call.org.teamId, 'seats')
  if (!quota.allowed)
    throw new ForgeError(402, quota.error)
  const allowed = canIssueTokenWith(call.ctx, role?.native ?? 'viewer', ['*'])
  if (!allowed.ok)
    throw forbidden(allowed.error)

  const token = generateOpaqueToken('ihq_inv')
  const invite = createTeamInvite({
    teamId: call.org.teamId,
    email,
    role: allowed.role,
    tokenHash: hashApiToken(token),
    invitedBy: call.ctx.actorEmail,
    expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  })
  recordAuditLog({
    teamId: call.org.teamId,
    actor: call.ctx.actorEmail,
    role: call.ctx.role,
    action: 'team.invite.created',
    targetType: 'team_invite',
    targetId: invite.id,
    metadata: { email: invite.email, role: allowed.role, via: 'forge-api' },
  })
  const row = insertRecord({
    teamId: call.org.teamId,
    kind: 'team-invite',
    nativeId: invite.id,
    parentId: team.id,
    name: invite.email,
    data: { role_id: role?.id ?? null },
  })
  return { row, accept: `/auth/register?invite=${encodeURIComponent(token)}` }
}

function removeInvite(call: ForgeCall, row: ForgeRow): void {
  if (row.nativeId)
    revokeTeamInvite(row.nativeId, call.org.teamId)
  deleteRecord(row)
}

function inviteItem(call: ForgeCall, team: ForgeRow, row: ForgeRow, accept?: string): ForgeItem {
  const item: ForgeItem = {
    id: row.id,
    attrs: { email: row.name, created_at: row.createdAt, updated_at: row.updatedAt },
    self: `orgs/${call.org.slug}/teams/${team.id}/invites/${row.id}`,
  }
  // The accept link is only known when the invitation is made; it is not stored.
  if (accept)
    item.links = { accept: `${call.root.replace(/\/api\/forge$/, '')}${accept}` }
  const include = call.query.include
  if (include) {
    item.rels = {}
    if (include.includes('role'))
      item.rels.role = row.data.role_id ? { type: 'roles', id: row.data.role_id } : null
    if (include.includes('team')) {
      item.rels.team = { type: 'teams', id: team.id }
      item.included = [{ shape: 'TeamResource', item: teams.item(call, team, teams.scoped(call)) }]
    }
    if (include.includes('organization')) {
      const organization = organizationItem(call)
      item.rels.organization = { type: 'organizations', id: organization.id }
      ;(item.included ??= []).push({ shape: 'OrganizationResource', item: organization })
    }
  }
  return item
}

function inviteOf(call: ForgeCall, team: ForgeRow): ForgeRow {
  const row = findRecord(call.org.teamId, 'team-invite', idParam(call, 'invitation'))
  if (!row || row.parentId !== team.id)
    throw notFound()
  return row
}

on('GET @/teams/{team}/invites', (call) => {
  const team = teamOf(call)
  return rowList(listRecords(call.org.teamId, 'team-invite', { parentId: team.id }), row => inviteItem(call, team, row))
})

on('POST @/teams/{team}/invites', (call) => {
  const team = teamOf(call)
  const { row, accept } = createInvite(call, team, call.body.email, call.body.role_id)
  return inviteItem(call, team, row, accept)
})

on('GET @/teams/{team}/invites/{invitation}', (call) => {
  const team = teamOf(call)
  return inviteItem(call, team, inviteOf(call, team))
})

on('DELETE @/teams/{team}/invites/{invitation}', (call) => {
  const team = teamOf(call)
  removeInvite(call, inviteOf(call, team))
})

// ---------------------------------------------------------------------------
// What a team has been given: servers, credentials, recipes
// ---------------------------------------------------------------------------

function shared(team: ForgeRow, key: 'servers' | 'credentials' | 'recipes'): number[] {
  return (team.data[key] ?? []) as number[]
}

function share(team: ForgeRow, key: 'servers' | 'credentials' | 'recipes', id: number): void {
  const ids = shared(team, key)
  if (!ids.includes(id))
    updateRecord(team, { data: { [key]: [...ids, id] } })
}

function unshare(team: ForgeRow, key: 'servers' | 'credentials' | 'recipes', id: number): void {
  const ids = shared(team, key)
  if (!ids.includes(id))
    throw notFound()
  updateRecord(team, { data: { [key]: ids.filter(entry => entry !== id) } })
}

on('GET @/teams/{team}/servers', (call) => {
  const ids = shared(teamOf(call), 'servers')
  return contextList(allServers(call.org.teamId).filter(server => ids.includes(server.id)), server => serverItem(call, server))
})

on('POST @/teams/{team}/servers', (call) => {
  const team = teamOf(call)
  const server = serverById(call.org.teamId, call.body.server_id)
  share(team, 'servers', server.id)
  return serverItem(call, server)
})

on('DELETE @/teams/{team}$', (call) => {
  unshare(teamOf(call), 'servers', idParam(call, 'server'))
})

on('GET @/teams/{team}/server-credentials', (call) => {
  const ids = shared(teamOf(call), 'credentials')
  return credentialsOf(call).filter(credential => ids.includes(credential.id)).map(credential => credentialItem(call, credential))
})

on('POST @/teams/{team}/server-credentials', (call) => {
  const team = teamOf(call)
  const credential = mustExist(credentialsOf(call).find(entry => entry.id === call.body.credential_id))
  share(team, 'credentials', credential.id)
  return credentialItem(call, credential)
})

on('DELETE @/teams/{team}/server-credentials/{credential}', (call) => {
  unshare(teamOf(call), 'credentials', idParam(call, 'credential'))
})

on('GET @/teams/{team}/recipes', (call) => {
  const ids = shared(teamOf(call), 'recipes')
  const scoped = recipeApi.scoped(call)
  return rowList(listRecords(call.org.teamId, 'recipe', scoped.scope).filter(row => ids.includes(row.id)), row => recipeApi.item(call, row, scoped))
})

on('POST @/teams/{team}/recipes', (call) => {
  const team = teamOf(call)
  const scoped = recipeApi.scoped(call)
  const row = mustExist(findRecord(call.org.teamId, 'recipe', call.body.recipe_id))
  share(team, 'recipes', row.id)
  return recipeApi.item(call, row, scoped)
})

on('DELETE @/teams/{team}/recipes/{recipe}', (call) => {
  unshare(teamOf(call), 'recipes', idParam(call, 'recipe'))
})
