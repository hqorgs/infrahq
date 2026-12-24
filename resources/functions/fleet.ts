/** Says in words where the numbers on a screen come from. */
export function fleetSourceLabel(source: string | undefined): string {
  switch (source) {
    case 'live': return 'Live'
    case 'stale': return 'Last known'
    case 'unavailable': return 'Clouds not answering'
    case 'baseline': return 'Sample data'
    default: return 'No clouds connected'
  }
}
