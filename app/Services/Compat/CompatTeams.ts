/** Which teams a compatibility API caller may see. */
import type { TeamRecord } from '../../Support/state-store'
import type { AuthContext } from '../../Support/team-permissions'
import { findTeamMember, listTeams } from '../../Support/state-store'

/**
 * The team the request is signed in to, plus those the person is a member of.
 *
 * An API token belongs to one team. Its `actorEmail` is only the label someone
 * typed for it, so it must never be matched against members' addresses.
 */
export function teamsVisibleTo(ctx: AuthContext): TeamRecord[] {
  return listTeams().filter(team => team.id === ctx.teamId
    || (ctx.authMethod !== 'api-token' && findTeamMember(team.id, ctx.userId, ctx.actorEmail) !== null))
}

export function canSeeTeam(teamId: string, ctx: AuthContext): boolean {
  return teamId === ctx.teamId || teamsVisibleTo(ctx).some(team => team.id === teamId)
}
