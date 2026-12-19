import { defineCommand, log } from '@stacksjs/cli'
import { rollbackDeployment, triggerDeployment } from '../Services/DeploymentEngineService'

export default defineCommand({
  name: 'infra:deploy',
  description: 'Trigger an immutable deployment or instant zero-rebuild rollback from the CLI',
  options: {
    '--project <id>': { description: 'Project ID or slug', default: 'proj-infrahq-web' },
    '--branch <name>': { description: 'Git branch to deploy', default: 'main' },
    '--canary <pct>': { description: 'Canary traffic split percentage (1-100)', default: '100' },
    '--rollback <depId>': { description: 'Optional deployment ID to instantly roll back to', default: '' },
    '--reason <text>': { description: 'Commit message, rollback reason, or break-glass reason', default: '' },
  },
  handle(options) {
    const ctx = {
      authenticated: true,
      userId: 'cli-operator',
      actorEmail: process.env.USER ? `${process.env.USER}@cli.infrahq.org` : 'cli@infrahq.org',
      teamId: process.env.INFRAHQ_TEAM_ID || 'team-default',
      role: 'owner' as const,
      authMethod: 'local-dev' as const,
      scopes: ['*'],
    }
    if (options.rollback) {
      const rb = rollbackDeployment(String(options.rollback), ctx, String(options.reason || 'CLI instant rollback'))
      if (!rb.ok) {
        log.error(rb.error)
        return
      }
      log.info(`Rolled back cleanly -> ${rb.rollback.id} (${rb.rollback.immutableUrl}) in ${rb.rollback.durationMs}ms`)
      return
    }
    const res = triggerDeployment({
      projectId: String(options.project || 'proj-infrahq-web'),
      branch: String(options.branch || 'main'),
      canaryPct: Number(options.canary || 100),
      commitMessage: options.reason ? String(options.reason) : 'Triggered via buddy infra:deploy',
    }, ctx)
    if (!res.ok) {
      log.error(res.error)
      return
    }
    for (const line of res.deployment.buildLogs)
      log.info(line)
    log.info(`Live: ${res.deployment.previewUrl || res.deployment.immutableUrl}`)
  },
})
