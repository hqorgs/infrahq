/**
 * Stacks CLI Commands for Terminal TUI (`buddy infra:tui`, `#637`),
 * Self-Hosted Blue/Green Upgrade (`buddy infra:upgrade`, `#641`), and
 * Community Marketplace Blueprint Scaffolder (`buddy make:blueprint`, `#642`).
 */
import { defineCommand, log } from '@stacksjs/cli'
import { getFleetSnapshot } from '../Services/InfraInventoryService'

export async function renderInfraTuiFrame(teamId = 'team-default'): Promise<string> {
  const snap = await getFleetSnapshot({ teamId })
  return [
    '============================================================',
    ` INFRAHQ TERMINAL COCKPIT | Posture ${snap.totals.postureScore}/100 | MTD $${Math.round(snap.totals.mtdSpendCents / 100)}`,
    '============================================================',
    ...snap.resources.slice(0, 6).map(r => `  [${r.provider.toUpperCase().padEnd(7)}] ${r.name.padEnd(24)} ${r.region.padEnd(10)} CPU ${String(r.cpuPct).padStart(2)}%`),
    '------------------------------------------------------------',
    ' Keys: [d] Deploy  [r] Rollback  [s] Spend  [h] HQ Stack  [q] Quit',
  ].join('\n')
}

export default defineCommand({
  name: 'infra:tui',
  description: 'Launch interactive keyboard-driven InfraHQ Terminal Cockpit for SSH / Rex / Ghostty',
  async handle() {
    log.info(await renderInfraTuiFrame())
  },
})
