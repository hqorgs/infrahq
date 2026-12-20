/**
 * Transactional SQLite-backed key-value collection store for compatibility layers (#881).
 *
 * Uses `kv_overrides` wrapped in `withStateTransaction()` (`BEGIN IMMEDIATE`) so
 * Vapor, Laravel Cloud, Laravel Forge, Vercel, and Netlify compat resources survive
 * server restarts and remain atomic under concurrent CLI/SDK requests.
 */
import { deleteOverride, getOverrideMap, getOverrideValue, setOverride, withStateTransaction } from '../../Support/state-store'

export class PersistentCompatStore<T> {
  constructor(private readonly namespace: string) {}

  has(key: string, teamId = 'global'): boolean {
    const safeKey = String(key || 'default')
    return getOverrideValue(this.namespace, safeKey, teamId) !== null
  }

  get(key: string, teamId = 'global'): T | undefined {
    const safeKey = String(key || 'default')
    const raw = getOverrideValue(this.namespace, safeKey, teamId)
    if (raw === null)
      return undefined
    try {
      return JSON.parse(raw) as T
    }
    catch {
      return undefined
    }
  }

  set(key: string, value: T, teamId = 'global'): T {
    const safeKey = String(key || 'default')
    withStateTransaction(() => {
      setOverride(this.namespace, safeKey, JSON.stringify(value), teamId)
    })
    return value
  }

  update(key: string, updater: (current: T | undefined) => T, teamId = 'global'): T {
    const safeKey = String(key || 'default')
    return withStateTransaction(() => {
      const current = this.get(safeKey, teamId)
      const next = updater(current)
      setOverride(this.namespace, safeKey, JSON.stringify(next), teamId)
      return next
    })
  }

  delete(key: string, teamId = 'global'): boolean {
    const safeKey = String(key || 'default')
    return withStateTransaction(() => deleteOverride(this.namespace, safeKey, teamId))
  }

  values(teamId = 'global'): T[] {
    const map = getOverrideMap(this.namespace, teamId)
    const out: T[] = []
    for (const raw of map.values()) {
      try {
        out.push(JSON.parse(raw) as T)
      }
      catch {}
    }
    return out
  }

  entries(teamId = 'global'): Array<[string, T]> {
    const map = getOverrideMap(this.namespace, teamId)
    const out: Array<[string, T]> = []
    for (const [k, raw] of map.entries()) {
      try {
        out.push([k, JSON.parse(raw) as T])
      }
      catch {}
    }
    return out
  }

  clear(teamId = 'global'): void {
    withStateTransaction(() => {
      const map = getOverrideMap(this.namespace, teamId)
      for (const k of map.keys()) {
        deleteOverride(this.namespace, k, teamId)
      }
    })
  }
}
