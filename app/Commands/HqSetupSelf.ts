/**
 * Stacks CLI Command: `buddy hq:setup-self` (`#565`)
 * Bootstraps InfraHQ's own self-dogfooding bindings across all core HQ
 * services (BugHQ, LogHQ, AnalyticsHQ, StatusHQ, CommsHQ, SearchHQ,
 * StorageHQ, HQ.support) in one click / one command.
 */
import { defineCommand, log } from '@stacksjs/cli'
import { provisionFullHqStack } from '../Services/HqProvisioningService'
import { getSelfObservabilityMatrix } from '../Services/SelfTelemetryService'

export async function runHqSetupSelf(orgToken?: string) {
  const res = await provisionFullHqStack(
    {
      projectSlug: 'infrahq',
      domain: (process.env.APP_DOMAIN || 'infrahq.org').replace(/^https?:\/\//, ''),
      orgToken: orgToken || process.env.HQORGS_TOKEN,
    },
    {
      authenticated: true,
      userId: 'cli-owner',
      teamId: 'team-default',
      actorEmail: 'cli@infrahq.org',
      role: 'owner',
      scopes: ['*'],
      authMethod: 'local-dev',
    },
  )
  const matrix = getSelfObservabilityMatrix('team-default')
  return { ok: res.ok, error: res.error, summary: res.summary, matrix }
}

export default defineCommand({
  name: 'hq:setup-self',
  description: 'Bootstrap InfraHQ self-dogfooding bindings across BugHQ, LogHQ, AnalyticsHQ, StatusHQ, CommsHQ, SearchHQ, StorageHQ, and HQ.support',
  async handle() {
    const out = await runHqSetupSelf()
    log.info(JSON.stringify(out, null, 2))
    if (!out.ok)
      process.exitCode = 1
  },
})

if (import.meta.main) {
  const out = await runHqSetupSelf()
  console.log(JSON.stringify(out, null, 2))
}
