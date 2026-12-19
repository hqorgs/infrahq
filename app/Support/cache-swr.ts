/**
 * Single-flight Stale-While-Revalidate (SWR) cache layer for cloud API
 * inventory snapshots, Cost Explorer responses, and provider metrics.
 * Prevents thundering herds and avoids redundant AWS Cost Explorer per-call fees.
 */
interface CacheEntry<T> {
  value: T
  freshUntil: number
  staleUntil: number
}

const store = new Map<string, CacheEntry<unknown>>()
const inflight = new Map<string, Promise<unknown>>()

export interface SwrOptions {
  ttlMs: number
  staleTtlMs?: number
  forceRefresh?: boolean
}

export async function cachedSwr<T>(
  key: string,
  loader: () => Promise<T>,
  options: SwrOptions,
): Promise<{ value: T, cacheState: 'hit' | 'stale' | 'miss' }> {
  const now = Date.now()
  const staleWindow = options.staleTtlMs ?? options.ttlMs * 4
  const existing = store.get(key) as CacheEntry<T> | undefined

  if (!options.forceRefresh && existing && now < existing.freshUntil) {
    return { value: existing.value, cacheState: 'hit' }
  }

  const runLoad = (): Promise<T> => {
    const active = inflight.get(key) as Promise<T> | undefined
    if (active)
      return active

    const p = loader()
      .then((val) => {
        const ts = Date.now()
        store.set(key, {
          value: val,
          freshUntil: ts + options.ttlMs,
          staleUntil: ts + options.ttlMs + staleWindow,
        })
        return val
      })
      .finally(() => {
        inflight.delete(key)
      })

    inflight.set(key, p)
    return p
  }

  if (!options.forceRefresh && existing && now < existing.staleUntil) {
    // Serve stale immediately and refresh in background (single-flight)
    void runLoad().catch(() => {})
    return { value: existing.value, cacheState: 'stale' }
  }

  const fresh = await runLoad()
  return { value: fresh, cacheState: 'miss' }
}

export function invalidateCachePrefix(prefix: string): number {
  let removed = 0
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) {
      store.delete(key)
      removed++
    }
  }
  return removed
}

export function clearSwrCache(): void {
  store.clear()
  inflight.clear()
}
