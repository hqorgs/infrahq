import { defineCommand, log } from '@stacksjs/cli'
import { getFleetSnapshot } from '../Services/InfraInventoryService'
import { buildSoc2EvidenceBundle } from '../Services/ServerlessAndAiService'
import { getOverrideMap } from '../Support/state-store'

export default defineCommand({
  name: 'infra:compliance',
  description: 'Generate a SOC 2 / HIPAA readiness evidence bundle JSON for the active InfraHQ workspace',
  options: {
    '--team <team>': { description: 'Workspace team ID', default: 'team-default' },
  },
  async handle(options) {
    const snap = await getFleetSnapshot({ teamId: options.team })
    const overrides = getOverrideMap('posture', options.team)
    const findings = snap.posture.map(p => ({ ...p, status: overrides.get(p.id) ?? 'open' }))
    const active = findings.filter(f => f.status === 'open')
    const score = Math.max(0, 100 - active.filter(f => f.severity === 'critical').length * 14 - active.filter(f => f.severity === 'high').length * 8 - active.length * 2)
    log.info(JSON.stringify(buildSoc2EvidenceBundle(score, findings, options.team), null, 2))
  },
})
