import { hashApiToken } from '../../Support/crypto'
import { findApiTokenByHash } from '../../Support/state-store'

/** Whether a token someone already holds is live and belongs to this team. */
export function isLiveTeamToken(token: string, teamId: string): boolean {
  const record = findApiTokenByHash(hashApiToken(token))
  return Boolean(record
    && record.teamId === teamId
    && !record.revokedAt
    && !(record.expiresAt && Date.parse(record.expiresAt) < Date.now()))
}
