/**
 * Realtime pub/sub broker for live deployment build logs (SSE ReadableStream),
 * WebSocket team fleet channels, and server provisioning status updates.
 */
export interface RealtimeChannelMessage {
  id: string
  channel: string
  event: string
  data: Record<string, unknown>
  timestamp: string
}

type Subscriber = (msg: RealtimeChannelMessage) => void

const channels = new Map<string, Set<Subscriber>>()
const ringHistory = new Map<string, RealtimeChannelMessage[]>()
const MAX_HISTORY_PER_CHANNEL = 200
let seq = 0

export function publishRealtimeEvent(
  channel: string,
  event: string,
  data: Record<string, unknown>,
): RealtimeChannelMessage {
  seq++
  const msg: RealtimeChannelMessage = {
    id: `${Date.now().toString(36)}-${seq}`,
    channel,
    event,
    data,
    timestamp: new Date().toISOString(),
  }

  const hist = ringHistory.get(channel) ?? []
  hist.push(msg)
  if (hist.length > MAX_HISTORY_PER_CHANNEL)
    hist.splice(0, hist.length - MAX_HISTORY_PER_CHANNEL)
  ringHistory.set(channel, hist)

  const subs = channels.get(channel)
  if (subs) {
    for (const fn of subs) {
      try {
        fn(msg)
      }
      catch {
        // Isolate subscriber errors
      }
    }
  }
  return msg
}

export function subscribeRealtimeChannel(
  channel: string,
  listener: Subscriber,
): () => void {
  let subs = channels.get(channel)
  if (!subs) {
    subs = new Set()
    channels.set(channel, subs)
  }
  subs.add(listener)
  return () => {
    subs?.delete(listener)
    if (subs && subs.size === 0)
      channels.delete(channel)
  }
}

export function getRealtimeChannelHistory(channel: string, afterId?: string): RealtimeChannelMessage[] {
  const hist = ringHistory.get(channel) ?? []
  if (!afterId)
    return [...hist]
  const idx = hist.findIndex(m => m.id === afterId)
  return idx === -1 ? [...hist] : hist.slice(idx + 1)
}

export function activeRealtimeChannelStats(): { channels: number, subscribers: number } {
  let subscribers = 0
  for (const s of channels.values())
    subscribers += s.size
  return { channels: channels.size, subscribers }
}
