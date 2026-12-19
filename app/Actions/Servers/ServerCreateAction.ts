/**
 * Stacks Action (`#404`): Provision a hardened BYOC server via ForgeServerService.
 */
import type { ProviderType } from '../../Support/state-store'
import type { AuthContext } from '../../Support/team-permissions'
import { provisionServer } from '../../Services/ForgeServerService'

export function handleServerCreate(input: {
  provider: ProviderType
  name: string
  region: string
  instanceType?: string
  runtimeStack?: string[]
  proxyEngine?: 'rpx' | 'caddy' | 'nginx'
  ctx: AuthContext
}) {
  return provisionServer({
    provider: input.provider,
    name: input.name,
    region: input.region,
    instanceType: input.instanceType || 'cax21',
    runtimeStack: input.runtimeStack || ['bun', 'rpx', 'postgres'],
    proxyEngine: input.proxyEngine || 'rpx',
  }, input.ctx)
}

export default { handle: handleServerCreate }
