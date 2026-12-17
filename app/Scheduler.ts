import { getFleetSnapshot } from './Services/InfraInventoryService'

/**
 * InfraHQ scheduled background tasks.
 * Polls AWS, Google Cloud, and Hetzner read-only APIs via @stacksjs/ts-cloud
 * and refreshes fleet telemetry, posture drift checks, and daily spend snapshots.
 */
export default {
  jobs: [
    {
      name: 'infrahq:poll-fleet-inventory',
      schedule: '*/5 * * * *',
      description: 'Poll AWS, Google Cloud, and Hetzner resources and CPU/RAM telemetry',
      handler: async () => {
        await getFleetSnapshot()
      },
    },
    {
      name: 'infrahq:posture-drift-audit',
      schedule: '0 * * * *',
      description: 'Run cross-cloud security posture and idle resource waste checks',
      handler: async () => {
        await getFleetSnapshot()
      },
    },
  ],
}
