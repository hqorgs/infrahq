/**
 * Native Stacks team RBAC helpers backed by config/infrahq.ts `teamPermissions`.
 */
import infrahqConfig from '../../config/infrahq'

export type InfraPermission = keyof typeof infrahqConfig.teamPermissions
export type InfraRole = 'owner' | 'admin' | 'operator' | 'viewer'

export function rolesFor(permission: InfraPermission): readonly string[] {
  return infrahqConfig.teamPermissions[permission]
}

export function roleCan(role: string | null | undefined, permission: InfraPermission): boolean {
  return typeof role === 'string' && rolesFor(permission).includes(role)
}

/** Native Stacks route middleware enforcing team membership + role permission. */
export function teamCan(permission: InfraPermission): `team:${string}` {
  return `team:${rolesFor(permission).join(',')}`
}
