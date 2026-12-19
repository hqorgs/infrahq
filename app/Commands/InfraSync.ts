import { defineCommand, log } from '@stacksjs/cli'
import { runFleetPollCycle } from '../Scheduler'

export default defineCommand({
  name: 'infra:sync',
  description: 'Poll connected AWS, GCP, and Hetzner accounts, record metrics, evaluate alerts, and enforce FinOps caps',
  options: {
    '--team <team>': { description: 'Workspace team ID to sync', default: 'team-default' },
  },
  async handle(options) {
    const res = await runFleetPollCycle(options.team)
    log.info(`[InfraHQ] Synced ${res.sampledCount} metric samples (source=${res.source}, alerts=${res.triggeredAlerts.length}, breaker=${res.breaker.triggered})`)
  },
})
