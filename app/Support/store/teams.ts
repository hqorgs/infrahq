/** Workspaces: members, invites, plans, approvals and temporary access. */
import { generateId } from '../crypto'
import { getStateDb } from './connection'
import { teamSlugExists } from './platform'
import type { ProjectRecord } from './projects'
import { getProject, projectFromRow } from './projects'

export function listAllTeamIds(): string[] {
  const db = getStateDb()
  const rows = db.query(`
    SELECT DISTINCT team_id FROM (
      SELECT id AS team_id FROM teams
      UNION SELECT team_id FROM cloud_accounts
      UNION SELECT team_id FROM projects
      UNION SELECT team_id FROM servers
    )
    WHERE team_id IS NOT NULL AND team_id != ''
  `).all() as Array<{ team_id: string }>
  const ids = rows.map(r => r.team_id)
  if (!ids.includes('team-default'))
    ids.unshift('team-default')
  return ids
}

/** For events that name a repository rather than a team. Never for answering a person. */
export function listProjectsOfEveryTeam(): ProjectRecord[] {
  return getStateDb().query('SELECT * FROM projects ORDER BY created_at DESC').all().map(projectFromRow)
}

export function getProjectByIdAnyTeam(idOrSlug: string): ProjectRecord | null {
  const r = getStateDb().query('SELECT * FROM projects WHERE id = ? OR slug = ? LIMIT 1').get(idOrSlug, idOrSlug) as any
  if (!r)
    return null
  return getProject(r.id, r.team_id)
}

export interface TeamRecord {
  id: string
  slug: string
  name: string
  createdBy: string
  createdAt: string
}

export interface TeamMemberRecord {
  id: string
  teamId: string
  userId: string
  email: string
  role: 'owner' | 'admin' | 'operator' | 'viewer'
  joinedAt: string
}

export interface TeamInviteRecord {
  id: string
  teamId: string
  email: string
  role: 'owner' | 'admin' | 'operator' | 'viewer'
  invitedBy: string
  status: 'pending' | 'accepted' | 'revoked'
  expiresAt: string
  createdAt: string
}

export interface TeamSubscriptionRecord {
  teamId: string
  plan: string
  status: 'active' | 'trialing' | 'past_due' | 'canceled'
  currency: 'USD' | 'EUR' | 'GBP'
  stripeCustomerId?: string
  stripeSubscriptionId?: string
  seatsLimit: number
  buildMinutesUsed: number
  currentPeriodEnd?: string
  updatedAt: string
}

export interface DeployApprovalRecord {
  id: string
  teamId: string
  projectId: string
  environmentId: string
  requestedBy: string
  branch: string
  commitSha: string
  commitMessage: string
  status: 'pending' | 'approved' | 'rejected'
  decidedBy?: string
  decidedAt?: string
  createdAt: string
}

export function listTeams(): TeamRecord[] {
  const rows = getStateDb().query('SELECT * FROM teams ORDER BY created_at ASC').all() as any[]
  return rows.map(r => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}

/** The workspaces an account belongs to, oldest membership first. */
export function listTeamsForUser(userId: string): TeamRecord[] {
  const rows = getStateDb().query('SELECT teams.* FROM teams JOIN team_members ON team_members.team_id = teams.id WHERE team_members.user_id = ? ORDER BY team_members.joined_at ASC').all(userId) as any[]
  return rows.map(r => ({ id: r.id, slug: r.slug, name: r.name, createdBy: r.created_by, createdAt: r.created_at }))
}

export function getTeam(id: string): TeamRecord | null {
  const r = getStateDb().query('SELECT * FROM teams WHERE id = ?').get(id) as any
  return r ? { id: r.id, slug: r.slug, name: r.name, createdBy: r.created_by, createdAt: r.created_at } : null
}

export function normalizeTeamSlug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

export function createTeamRecord(input: { name: string, slug?: string, createdBy: string, ownerEmail: string }): TeamRecord {
  const db = getStateDb()
  const now = new Date().toISOString()
  const base = normalizeTeamSlug(input.slug || input.name) || `team-${Date.now().toString(36)}`
  // A slug the caller asked for is theirs to resolve (teamSlugExists answers
  // it first); one derived from a name that is taken gets the next free
  // number, the way two people called Alex each get a workspace.
  let slug = base
  if (!input.slug) {
    for (let n = 2; teamSlugExists(slug); n++)
      slug = `${base}-${n}`
  }
  const team: TeamRecord = {
    id: generateId('team'),
    slug,
    name: input.name.trim(),
    createdBy: input.createdBy,
    createdAt: now,
  }
  db.prepare('INSERT INTO teams (id, slug, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(team.id, team.slug, team.name, team.createdBy, team.createdAt)
  db.prepare('INSERT INTO team_members (id, team_id, user_id, email, role, joined_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(generateId('tm'), team.id, input.createdBy, input.ownerEmail.toLowerCase(), 'owner', now)
  db.prepare('INSERT OR IGNORE INTO team_subscriptions (team_id, plan, status, currency, seats_limit, build_minutes_used, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(team.id, 'hobby', 'active', 'USD', 1, 0, now)
  return team
}

export function listTeamMembers(teamId = 'team-default'): TeamMemberRecord[] {
  const rows = getStateDb().query('SELECT * FROM team_members WHERE team_id = ? ORDER BY joined_at ASC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    userId: r.user_id,
    email: r.email,
    role: r.role,
    joinedAt: r.joined_at,
  }))
}

/** Membership belongs to an account. An email address proves nothing, since signing up does not verify it. */
export function findTeamMember(teamId: string, userId: string): TeamMemberRecord | null {
  const r = getStateDb().query('SELECT * FROM team_members WHERE team_id = ? AND user_id = ? LIMIT 1').get(teamId, userId) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    userId: r.user_id,
    email: r.email,
    role: r.role,
    joinedAt: r.joined_at,
  }
}

export function upsertTeamMember(m: TeamMemberRecord): void {
  getStateDb().prepare(`
    INSERT INTO team_members (id, team_id, user_id, email, role, joined_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, email) DO UPDATE SET role = excluded.role, user_id = excluded.user_id
  `).run(m.id, m.teamId, m.userId, m.email.toLowerCase(), m.role, m.joinedAt)
}

export function updateTeamMemberRole(memberId: string, teamId: string, role: TeamMemberRecord['role']): { ok: true } | { ok: false, error: string } {
  const db = getStateDb()
  const target = db.query('SELECT * FROM team_members WHERE id = ? AND team_id = ?').get(memberId, teamId) as any
  if (!target)
    return { ok: false, error: 'Team member not found' }
  if (target.role === 'owner' && role !== 'owner') {
    const owners = (db.query('SELECT COUNT(*) as c FROM team_members WHERE team_id = ? AND role = ?').get(teamId, 'owner') as { c: number }).c
    if (owners <= 1)
      return { ok: false, error: 'Cannot demote the last workspace owner' }
  }
  db.prepare('UPDATE team_members SET role = ? WHERE id = ? AND team_id = ?').run(role, memberId, teamId)
  return { ok: true }
}

export function removeTeamMember(memberId: string, teamId: string): { ok: true } | { ok: false, error: string } {
  const db = getStateDb()
  const target = db.query('SELECT * FROM team_members WHERE id = ? AND team_id = ?').get(memberId, teamId) as any
  if (!target)
    return { ok: false, error: 'Team member not found' }
  if (target.role === 'owner') {
    const owners = (db.query('SELECT COUNT(*) as c FROM team_members WHERE team_id = ? AND role = ?').get(teamId, 'owner') as { c: number }).c
    if (owners <= 1)
      return { ok: false, error: 'Cannot remove the last workspace owner' }
  }
  db.prepare('DELETE FROM team_members WHERE id = ? AND team_id = ?').run(memberId, teamId)
  return { ok: true }
}

export function createTeamInvite(input: { teamId: string, email: string, role: TeamMemberRecord['role'], tokenHash: string, invitedBy: string, expiresAt: string }): TeamInviteRecord {
  const rec: TeamInviteRecord = {
    id: generateId('inv'),
    teamId: input.teamId,
    email: input.email.toLowerCase().trim(),
    role: input.role,
    invitedBy: input.invitedBy,
    status: 'pending',
    expiresAt: input.expiresAt,
    createdAt: new Date().toISOString(),
  }
  getStateDb().prepare('INSERT INTO team_invites (id, team_id, email, role, token_hash, invited_by, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(rec.id, rec.teamId, rec.email, rec.role, input.tokenHash, rec.invitedBy, rec.status, rec.expiresAt, rec.createdAt)
  return rec
}

export function listTeamInvites(teamId = 'team-default'): TeamInviteRecord[] {
  const rows = getStateDb().query('SELECT * FROM team_invites WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    email: r.email,
    role: r.role,
    invitedBy: r.invited_by,
    status: r.status,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }))
}

export function revokeTeamInvite(id: string, teamId = 'team-default'): boolean {
  const res = getStateDb().prepare('UPDATE team_invites SET status = ? WHERE id = ? AND team_id = ?').run('revoked', id, teamId)
  return res.changes > 0
}

export function getTeamSubscription(teamId = 'team-default'): TeamSubscriptionRecord {
  const r = getStateDb().query('SELECT * FROM team_subscriptions WHERE team_id = ?').get(teamId) as any
  if (!r) {
    return {
      teamId,
      plan: 'hobby',
      status: 'active',
      currency: 'USD',
      seatsLimit: 1,
      buildMinutesUsed: 0,
      updatedAt: new Date().toISOString(),
    }
  }
  return {
    teamId: r.team_id,
    plan: r.plan,
    status: r.status,
    currency: r.currency,
    stripeCustomerId: r.stripe_customer_id || undefined,
    stripeSubscriptionId: r.stripe_subscription_id || undefined,
    seatsLimit: r.seats_limit,
    buildMinutesUsed: r.build_minutes_used,
    currentPeriodEnd: r.current_period_end || undefined,
    updatedAt: r.updated_at,
  }
}

/** The workspace a Stripe customer pays for. */
export function findTeamByStripeCustomer(customerId: string): string | null {
  if (!customerId)
    return null
  const row = getStateDb().query('SELECT team_id FROM team_subscriptions WHERE stripe_customer_id = ?').get(customerId) as { team_id: string } | null
  return row?.team_id ?? null
}

export function upsertTeamSubscription(sub: Partial<TeamSubscriptionRecord> & { teamId: string }): TeamSubscriptionRecord {
  const cur = getTeamSubscription(sub.teamId)
  const next: TeamSubscriptionRecord = {
    ...cur,
    ...sub,
    updatedAt: new Date().toISOString(),
  }
  getStateDb().prepare(`
    INSERT INTO team_subscriptions (team_id, plan, status, currency, stripe_customer_id, stripe_subscription_id, seats_limit, build_minutes_used, current_period_end, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id) DO UPDATE SET
      plan = excluded.plan,
      status = excluded.status,
      currency = excluded.currency,
      stripe_customer_id = COALESCE(excluded.stripe_customer_id, team_subscriptions.stripe_customer_id),
      stripe_subscription_id = COALESCE(excluded.stripe_subscription_id, team_subscriptions.stripe_subscription_id),
      seats_limit = excluded.seats_limit,
      build_minutes_used = excluded.build_minutes_used,
      current_period_end = COALESCE(excluded.current_period_end, team_subscriptions.current_period_end),
      updated_at = excluded.updated_at
  `).run(next.teamId, next.plan, next.status, next.currency, next.stripeCustomerId || null, next.stripeSubscriptionId || null, next.seatsLimit, next.buildMinutesUsed, next.currentPeriodEnd || null, next.updatedAt)
  return next
}

export function incrementTeamBuildMinutes(teamId: string, minutes: number): void {
  const cur = getTeamSubscription(teamId)
  upsertTeamSubscription({ teamId, buildMinutesUsed: cur.buildMinutesUsed + Math.max(0, Math.ceil(minutes)) })
}

export function getDeployApproval(id: string, teamId: string): DeployApprovalRecord | null {
  return listDeployApprovals(teamId).find(approval => approval.id === id) ?? null
}

export function insertDeployApproval(a: DeployApprovalRecord): void {
  getStateDb().prepare('INSERT INTO deploy_approvals (id, team_id, project_id, environment_id, requested_by, branch, commit_sha, commit_message, status, decided_by, decided_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(a.id, a.teamId, a.projectId, a.environmentId, a.requestedBy, a.branch, a.commitSha, a.commitMessage, a.status, a.decidedBy || null, a.decidedAt || null, a.createdAt)
}

export function listDeployApprovals(teamId = 'team-default'): DeployApprovalRecord[] {
  const rows = getStateDb().query('SELECT * FROM deploy_approvals WHERE team_id = ? ORDER BY created_at DESC LIMIT 50').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    environmentId: r.environment_id,
    requestedBy: r.requested_by,
    branch: r.branch,
    commitSha: r.commit_sha,
    commitMessage: r.commit_message,
    status: r.status,
    decidedBy: r.decided_by || undefined,
    decidedAt: r.decided_at || undefined,
    createdAt: r.created_at,
  }))
}

export function decideDeployApproval(id: string, teamId: string, status: 'approved' | 'rejected', decidedBy: string): DeployApprovalRecord | null {
  const db = getStateDb()
  const now = new Date().toISOString()
  const res = db.prepare('UPDATE deploy_approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND team_id = ? AND status = ?')
    .run(status, decidedBy, now, id, teamId, 'pending')
  if (res.changes === 0)
    return null
  const r = db.query('SELECT * FROM deploy_approvals WHERE id = ?').get(id) as any
  return r
    ? {
        id: r.id,
        teamId: r.team_id,
        projectId: r.project_id,
        environmentId: r.environment_id,
        requestedBy: r.requested_by,
        branch: r.branch,
        commitSha: r.commit_sha,
        commitMessage: r.commit_message,
        status: r.status,
        decidedBy: r.decided_by || undefined,
        decidedAt: r.decided_at || undefined,
        createdAt: r.created_at,
      }
    : null
}

export interface JitAccessGrantRecord {
  id: string
  teamId: string
  actorEmail: string
  requestedRole: 'admin' | 'owner'
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'expired'
  approvedBy?: string
  expiresAt: string
  createdAt: string
}

/** An invitation that can still be accepted. Reading it does not use it up. */
export function findPendingInviteByTokenHash(tokenHash: string): TeamInviteRecord | null {
  const r = getStateDb().query('SELECT * FROM team_invites WHERE token_hash = ? AND status = ?').get(tokenHash, 'pending') as any
  if (!r || Date.parse(r.expires_at) < Date.now())
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    email: r.email,
    role: r.role,
    invitedBy: r.invited_by,
    status: 'pending',
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }
}

/** Uses an invitation up. False when someone else got there first. */
export function markInviteAccepted(id: string): boolean {
  return getStateDb().prepare('UPDATE team_invites SET status = ? WHERE id = ? AND status = ?').run('accepted', id, 'pending').changes > 0
}

export function insertJitAccessGrant(g: JitAccessGrantRecord): void {
  getStateDb().prepare('INSERT INTO jit_access_grants (id, team_id, actor_email, requested_role, reason, status, approved_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(g.id, g.teamId, g.actorEmail.toLowerCase(), g.requestedRole, g.reason, g.status, g.approvedBy || null, g.expiresAt, g.createdAt)
}

export function listJitAccessGrants(teamId = 'team-default'): JitAccessGrantRecord[] {
  const rows = getStateDb().query('SELECT * FROM jit_access_grants WHERE team_id = ? ORDER BY created_at DESC LIMIT 50').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    actorEmail: r.actor_email,
    requestedRole: r.requested_role,
    reason: r.reason,
    status: r.status,
    approvedBy: r.approved_by || undefined,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }))
}

export function getPendingJitGrant(id: string, teamId: string): JitAccessGrantRecord | null {
  const r = getStateDb().query('SELECT * FROM jit_access_grants WHERE id = ? AND team_id = ? AND status = ?').get(id, teamId, 'pending') as any
  return r
    ? { id: r.id, teamId: r.team_id, actorEmail: r.actor_email, requestedRole: r.requested_role, reason: r.reason, status: r.status, expiresAt: r.expires_at, createdAt: r.created_at }
    : null
}

export function decideJitAccessGrant(id: string, teamId: string, status: 'approved' | 'rejected', approvedBy: string): JitAccessGrantRecord | null {
  const db = getStateDb()
  const pending = getPendingJitGrant(id, teamId)
  if (!pending)
    return null
  // The time asked for starts when it is granted, not while it waited.
  const durationMs = Date.parse(pending.expiresAt) - Date.parse(pending.createdAt)
  const res = db.prepare('UPDATE jit_access_grants SET status = ?, approved_by = ?, expires_at = ? WHERE id = ? AND team_id = ? AND status = ?')
    .run(status, approvedBy, new Date(Date.now() + durationMs).toISOString(), id, teamId, 'pending')
  if (res.changes === 0)
    return null
  return listJitAccessGrants(teamId).find(g => g.id === id) ?? null
}

export function getActiveJitRole(teamId: string, actorEmail: string, nowIso = new Date().toISOString()): 'admin' | 'owner' | null {
  const r = getStateDb().query(`SELECT requested_role FROM jit_access_grants WHERE team_id = ? AND LOWER(actor_email) = LOWER(?) AND status = ? AND expires_at > ? ORDER BY requested_role = 'owner' DESC LIMIT 1`)
    .get(teamId, actorEmail, 'approved', nowIso) as { requested_role?: 'admin' | 'owner' } | null
  return r?.requested_role ?? null
}
