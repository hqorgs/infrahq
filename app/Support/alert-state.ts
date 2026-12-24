import { getOverrideValue, setOverride } from './state-store'

const NAMESPACE = 'active_alerts'

/**
 * Which of the alerts that hold now were not holding at the last check. The
 * checks repeat every few minutes, and a team should hear about a problem when
 * it starts and not on every check until it is solved.
 */
export function newAlerts(teamId: string, kind: string, holding: string[]): Set<string> {
  let before: string[] = []
  try {
    before = JSON.parse(getOverrideValue(NAMESPACE, kind, teamId) ?? '[]') as string[]
  }
  catch {}
  const now = [...new Set(holding)].sort()
  if (now.join('\n') !== before.join('\n'))
    setOverride(NAMESPACE, kind, JSON.stringify(now), teamId)
  const known = new Set(before)
  return new Set(now.filter(id => !known.has(id)))
}
