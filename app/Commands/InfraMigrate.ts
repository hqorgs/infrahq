/**
 * Stacks CLI Command: `infrahq migrate --from forge|vapor|vercel|netlify|railway|coolify` (`#473`)
 */
import { defineCommand, log } from '@stacksjs/cli'
import { planCompetitorMigration } from '../Services/EnterpriseAndEcosystemService'

export function runCompetitorMigrationCli(source: 'forge' | 'vapor' | 'vercel' | 'netlify' | 'railway' | 'coolify', currentMonthlyUsd = 240, projectCount = 3) {
  return planCompetitorMigration({ source, currentMonthlyUsd, projectCount })
}

export default defineCommand({
  name: 'infra:migrate',
  description: 'Generate a migration blueprint and annual savings plan from Forge, Vapor, Vercel, Netlify, Railway, or Coolify',
  handle() {
    const srcArg = (process.argv.find(a => a.startsWith('--from='))?.split('=')[1] || 'vercel') as any
    log.info(JSON.stringify(runCompetitorMigrationCli(srcArg), null, 2))
  },
})

if (import.meta.main) {
  const srcArg = (process.argv.find(a => a.startsWith('--from='))?.split('=')[1] || 'vercel') as any
  console.log(JSON.stringify(runCompetitorMigrationCli(srcArg), null, 2))
}
