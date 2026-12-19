/**
 * Decoupled domain event listener hub for InfraHQ lifecycle events.
 * Bridges deployment, server, budget, and posture events to:
 *   1. Realtime pub/sub channels (WebSocket / SSE live updates)
 *   2. Outbound Slack/Discord/PagerDuty webhooks
 *   3. Signed HQ Suite federation (BugHQ, LogHQ, StatusHQ, StorageHQ, ProjectsHQ)
 */
import { publishRealtimeEvent } from '../Support/realtime-bus'

export type InfraDomainEventName =
  | 'deployment:started'
  | 'deployment:live'
  | 'deployment:failed'
  | 'deployment:rolled_back'
  | 'server:provisioned'
  | 'budget:threshold_crossed'
  | 'posture:critical_opened'
  | 'secret:exported'

type DomainListener = (payload: Record<string, unknown>) => Promise<void> | void

const domainListeners = new Map<InfraDomainEventName, Set<DomainListener>>()

export function onInfraEvent(event: InfraDomainEventName, fn: DomainListener): () => void {
  let set = domainListeners.get(event)
  if (!set) {
    set = new Set()
    domainListeners.set(event, set)
  }
  set.add(fn)
  return () => set?.delete(fn)
}

export async function emitInfraEvent(
  event: InfraDomainEventName,
  teamId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  publishRealtimeEvent(`private-team.${teamId}.events`, event, payload)

  const listeners = domainListeners.get(event)
  if (!listeners || listeners.size === 0)
    return

  await Promise.allSettled(
    Array.from(listeners, fn => Promise.resolve(fn({ ...payload, teamId, event }))),
  )
}

export default {
  listensTo: ['deployment:live', 'deployment:failed', 'budget:threshold_crossed'],
  async handle(payload: Record<string, unknown>) {
    const teamId = String(payload?.teamId || 'team-default')
    const event = String(payload?.event || 'deployment:live')
    publishRealtimeEvent(`private-team.${teamId}.events`, event, payload || {})
  },
}
