/**
 * Cron arithmetic: when a schedule next fires.
 *
 * Supports the five-field form with lists, ranges and steps, which is what
 * Forge accepts. The search walks days first and only then hours and
 * minutes, so even a once-a-year schedule costs a few hundred checks.
 */

interface Cron {
  minutes: boolean[]
  hours: boolean[]
  days: boolean[]
  months: boolean[]
  weekdays: boolean[]
  dayRestricted: boolean
  weekdayRestricted: boolean
}

function field(source: string, min: number, max: number): boolean[] | null {
  const allowed: boolean[] = Array.from({ length: max + 1 }, () => false)
  for (const part of source.split(',')) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part)
    if (!match)
      return null
    const step = match[2] ? Number(match[2]) : 1
    if (step < 1)
      return null
    let from = min
    let to = max
    if (match[1] !== '*') {
      const [low, high] = match[1]!.split('-').map(Number)
      from = low!
      to = high ?? (match[2] ? max : low!)
    }
    if (from < min || to > max || from > to)
      return null
    for (let value = from; value <= to; value += step)
      allowed[value] = true
  }
  return allowed
}

const parsed = new Map<string, Cron | null>()

function parse(expression: string): Cron | null {
  let cron = parsed.get(expression)
  if (cron !== undefined)
    return cron
  cron = null
  const parts = expression.trim().split(/\s+/)
  if (parts.length === 5) {
    const minutes = field(parts[0]!, 0, 59)
    const hours = field(parts[1]!, 0, 23)
    const days = field(parts[2]!, 1, 31)
    const months = field(parts[3]!, 1, 12)
    const weekdays = field(parts[4]!.replace(/7/g, '0'), 0, 6)
    if (minutes && hours && days && months && weekdays)
      cron = { minutes, hours, days, months, weekdays, dayRestricted: parts[2] !== '*', weekdayRestricted: parts[4] !== '*' }
  }
  if (parsed.size > 500)
    parsed.clear()
  parsed.set(expression, cron)
  return cron
}

export function isCron(expression: string): boolean {
  return parse(expression) !== null
}

/** The next time a cron expression fires after `from`, in UTC, or null if it is not one. */
export function nextRun(expression: string | null | undefined, from = new Date()): string | null {
  const cron = expression ? parse(expression) : null
  if (!cron)
    return null

  const start = new Date(from.getTime())
  start.setUTCSeconds(0, 0)
  start.setUTCMinutes(start.getUTCMinutes() + 1)

  const day = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()))
  // Four years covers every date a five-field expression can name, leap days included.
  for (let offset = 0; offset < 1462; offset++, day.setUTCDate(day.getUTCDate() + 1)) {
    if (!cron.months[day.getUTCMonth() + 1])
      continue
    const onDay = cron.days[day.getUTCDate()]!
    const onWeekday = cron.weekdays[day.getUTCDay()]!
    // Standard cron: when both day fields are restricted, either may match.
    const matches = cron.dayRestricted && cron.weekdayRestricted ? onDay || onWeekday : onDay && onWeekday
    if (!matches)
      continue
    const firstHour = offset === 0 ? start.getUTCHours() : 0
    for (let hour = firstHour; hour < 24; hour++) {
      if (!cron.hours[hour])
        continue
      const firstMinute = offset === 0 && hour === start.getUTCHours() ? start.getUTCMinutes() : 0
      for (let minute = firstMinute; minute < 60; minute++) {
        if (cron.minutes[minute]) {
          day.setUTCHours(hour, minute)
          return `${day.toISOString().slice(0, 19)}Z`
        }
      }
    }
  }
  return null
}
