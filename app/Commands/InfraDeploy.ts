import { defineCommand, log } from '@stacksjs/cli'
import process from 'node:process'
import { remoteSettled } from '../Services/Compat/Forge/remote'
import { rollbackDeployment, triggerDeployment } from '../Services/DeploymentEngineService'
import { type DeploymentRecord, getDeployment, listProjects } from '../Support/state-store'

/** Waits for the servers, prints the log and says how it ended. */
async function report(started: DeploymentRecord, teamId: string): Promise<void> {
  // Leaving earlier would cut off the work on the servers.
  await remoteSettled()
  const deployment = getDeployment(started.id, teamId) ?? started
  for (const line of deployment.buildLogs)
    log.info(line)
  if (deployment.simulated) {
    log.warn('Recorded only: no connected server runs this project, so nothing was deployed.')
  }
  else if (deployment.status === 'live') {
    log.success(`Live: ${deployment.previewUrl || deployment.immutableUrl}`)
  }
  else {
    log.error(`The deployment ended as ${deployment.status.replace('_', ' ')}.`)
    process.exitCode = 1
  }
}

export default defineCommand({
  name: 'infra:deploy',
  description: 'Deploy a project, or go back to an earlier deployment',
  options: {
    '--project <id>': { description: 'Project ID or slug (not needed when there is only one)', default: '' },
    '--branch <name>': { description: 'Git branch to deploy', default: 'main' },
    '--canary <pct>': { description: 'Canary traffic split percentage (1-100)', default: '100' },
    '--rollback <depId>': { description: 'Optional deployment ID to instantly roll back to', default: '' },
    '--reason <text>': { description: 'Commit message, rollback reason, or break-glass reason', default: '' },
  },
  async handle(options) {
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
      const rb = rollbackDeployment(String(options.rollback), ctx, String(options.reason || 'Rolled back from the command line'))
      if (!rb.ok) {
        log.error(rb.error)
        process.exitCode = 1
        return
      }
      await report(rb.rollback, ctx.teamId)
      return
    }
    const projects = listProjects(ctx.teamId)
    const project = options.project
      ? projects.find(p => p.id === options.project || p.slug === options.project)
      : projects.length === 1 ? projects[0] : undefined
    if (!project) {
      const names = projects.map(p => p.slug).join(', ')
      log.error(options.project ? `There is no project "${options.project}".` : 'Say which project to deploy with --project.')
      if (names)
        log.info(`Projects: ${names}`)
      process.exitCode = 1
      return
    }
    const res = triggerDeployment({
      projectId: project.id,
      branch: String(options.branch || 'main'),
      canaryPct: Number(options.canary || 100),
      commitMessage: options.reason ? String(options.reason) : 'Triggered via buddy infra:deploy',
    }, ctx)
    if (!res.ok) {
      log.error(res.error)
      process.exitCode = 1
      return
    }
    await report(res.deployment, ctx.teamId)
  },
})
