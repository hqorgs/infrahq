import { defineCommand, log } from '@stacksjs/cli'
import { discoverLocalCloudProfiles, discoverLocalStacksProjects } from '../Desktop/local-discovery'
import { getSelfObservabilityMatrix } from '../Services/SelfTelemetryService'
import { verifyGeneratedModelMigrations } from '../Support/model-schema-runner'
import { verifyAuditLogChain } from '../Support/state-store'

export default defineCommand({
  name: 'infra:doctor',
  description: 'Verify local cloud profiles, model migrations, self-dogfooding HQ bindings, encryption key health, and SHA-256 audit chain integrity',
  handle() {
    const teamId = process.env.INFRAHQ_TEAM_ID || 'team-default'
    const clouds = discoverLocalCloudProfiles()
    const projects = discoverLocalStacksProjects()
    const chain = verifyAuditLogChain(teamId)
    const migrations = verifyGeneratedModelMigrations()
    const selfObs = getSelfObservabilityMatrix(teamId)
    const appKeyLen = (process.env.APP_KEY || '').trim().length
    log.info(JSON.stringify({
      ok: chain.valid && migrations.ok,
      appKeyConfigured: appKeyLen >= 16,
      discoveredCloudProfiles: clouds.length,
      discoveredLocalStacksProjects: projects.length,
      auditHashChain: chain,
      modelMigrations: migrations,
      selfDogfooding: {
        configuredCount: selfObs.configuredCount,
        totalCoreServices: selfObs.totalCoreServices,
        remediationHint: selfObs.configuredCount < selfObs.totalCoreServices ? 'Run `buddy hq:setup-self` to connect all HQ self-monitoring services in 1 click' : 'All core HQ self-monitoring services active',
      },
    }, null, 2))
  },
})
