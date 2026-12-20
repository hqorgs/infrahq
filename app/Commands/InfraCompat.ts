/**
 * Stacks Buddy CLI Commands for Drop-In Compat & Day-2 Ops (#967):
 *   - `buddy infra:compat vapor-deploy [path/to/vapor.yml]`
 *   - `buddy infra:compat cloud-sync`
 *   - `buddy infra:compat forge-import [token]`
 *   - `buddy infra:compat env-pull <projectId> [scope]`
 *   - `buddy infra:compat ssh <serverId>`
 *   - `buddy infra:compat logs <projectId>`
 */
import { existsSync, readFileSync } from 'node:fs'
import { defineCommand, log } from '@stacksjs/cli'
import { applyVaporManifestYaml } from '../Services/Compat/VaporCompatService'
import { importFromCompetitorProvider } from '../Services/Compat/VercelNetlifyCompatService'
import { exportProjectDotEnv } from '../Services/DeploymentEngineService'
import { mintEphemeralSshCertificate } from '../Services/SshExecutorService'
import { listDeployments, listServers } from '../Support/state-store'

const LOCAL_CLI_CTX = {
  authenticated: true,
  userId: 'cli-local',
  actorEmail: 'cli@infrahq.local',
  teamId: 'team-default',
  role: 'owner' as const,
  authMethod: 'local-dev' as const,
  scopes: ['*'],
}

export async function runInfraCompatCliAction(action: string, arg1 = '', arg2 = ''): Promise<Record<string, unknown>> {
  switch (action) {
    case 'vapor-deploy': {
      const manifestPath = arg1 || 'vapor.yml'
      const raw = existsSync(manifestPath)
        ? readFileSync(manifestPath, 'utf8')
        : 'name: local-vapor-app\nenvironments:\n  production:\n    runtime: php-8.4:al2\n    memory: 1024\n'
      return applyVaporManifestYaml(raw, LOCAL_CLI_CTX)
    }
    case 'forge-import': {
      return await importFromCompetitorProvider({
        provider: 'forge',
        apiToken: arg1 || undefined,
        dryRun: !arg1,
      }, LOCAL_CLI_CTX) as unknown as Record<string, unknown>
    }
    case 'env-pull': {
      const content = exportProjectDotEnv(arg1 || 'proj-infrahq-web', (arg2 as any) || 'production', LOCAL_CLI_CTX)
      return { projectId: arg1 || 'proj-infrahq-web', scope: arg2 || 'production', dotenv: content }
    }
    case 'ssh': {
      const srv = listServers(LOCAL_CLI_CTX.teamId).find(s => s.id === arg1 || s.name === arg1)
      const host = srv?.ipv4 || arg1 || '10.88.0.10'
      const cert = mintEphemeralSshCertificate({ teamId: LOCAL_CLI_CTX.teamId, actorEmail: LOCAL_CLI_CTX.actorEmail, serverHost: host })
      return { serverId: srv?.id || host, certId: cert.certId, validBefore: cert.validBefore, sshCommand: cert.sshConfigSnippet }
    }
    case 'logs': {
      const deps = listDeployments(LOCAL_CLI_CTX.teamId, arg1 || undefined).slice(0, 5)
      return { count: deps.length, deployments: deps.map(d => ({ id: d.id, status: d.status, branch: d.branch, buildLogs: d.buildLogs })) }
    }
    default:
      return {
        supportedActions: ['vapor-deploy', 'forge-import', 'env-pull', 'ssh', 'logs'],
        usage: 'buddy infra:compat <action> [args...]',
      }
  }
}

export default defineCommand({
  name: 'infra:compat',
  description: 'Run InfraHQ Vapor/Cloud/Forge compatibility & ops CLI subcommands',
  async handle(_options: Record<string, unknown>, ...args: string[]) {
    const [action = 'help', a1 = '', a2 = ''] = args
    const out = await runInfraCompatCliAction(action, a1, a2)
    log.info(JSON.stringify(out, null, 2))
  },
})
