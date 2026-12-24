/**
 * Stacks Buddy CLI Commands for Drop-In Compat & Day-2 Ops (#967):
 *   - `buddy infra:compat vapor-deploy [path/to/vapor.yml]`
 *   - `buddy infra:compat cloud-sync`
 *   - `buddy infra:compat forge-import [token]`
 *   - `buddy infra:compat env-pull <projectId> [scope]`
 *   - `buddy infra:compat ssh <serverId> [publicKeyFile]`
 *   - `buddy infra:compat logs <projectId>`
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { defineCommand, log } from '@stacksjs/cli'
import { applyVaporManifestYaml } from '../Services/Compat/VaporCompatService'
import { importFromCompetitorProvider } from '../Services/Compat/VercelNetlifyCompatService'
import { exportProjectDotEnv } from '../Services/DeploymentEngineService'
import { issueSshCertificate } from '../Services/SshCertificateService'
import { getProject, listDeployments, listServers } from '../Support/state-store'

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
      if (!existsSync(manifestPath))
        return { ok: false, error: `There is no file at ${manifestPath}.` }
      return applyVaporManifestYaml(readFileSync(manifestPath, 'utf8'), LOCAL_CLI_CTX)
    }
    case 'forge-import': {
      return await importFromCompetitorProvider({
        provider: 'forge',
        apiToken: arg1 || undefined,
        dryRun: !arg1,
      }, LOCAL_CLI_CTX) as unknown as Record<string, unknown>
    }
    case 'env-pull': {
      const project = getProject(arg1, LOCAL_CLI_CTX.teamId)
      if (!project)
        return { ok: false, error: arg1 ? `There is no project "${arg1}".` : 'Say which project: buddy infra:compat env-pull <project> [scope]' }
      const content = exportProjectDotEnv(project.id, (arg2 as any) || 'production', LOCAL_CLI_CTX)
      return { projectId: project.id, scope: arg2 || 'production', dotenv: content }
    }
    case 'ssh': {
      const srv = listServers(LOCAL_CLI_CTX.teamId).find(s => s.id === arg1 || s.name === arg1)
      if (!srv)
        return { ok: false, error: `There is no server called ${arg1 || '(none given)'}.` }
      const keyFile = arg2 || join(homedir(), '.ssh', 'id_ed25519.pub')
      if (!keyFile.endsWith('.pub') || !existsSync(keyFile))
        return { ok: false, error: `There is no public key at ${keyFile}.` }
      const res = issueSshCertificate({ server: srv, teamId: LOCAL_CLI_CTX.teamId, actorEmail: LOCAL_CLI_CTX.actorEmail, publicKey: readFileSync(keyFile, 'utf8') })
      if (!res.ok)
        return { ok: false, error: res.error }
      const certFile = keyFile.replace(/\.pub$/, '-cert.pub')
      writeFileSync(certFile, `${res.certificate.certificate}\n`)
      return { serverId: srv.id, certFile, validBefore: res.certificate.validBefore, sshCommand: `ssh -i ${keyFile.replace(/\.pub$/, '')} ${srv.sshUser}@${srv.ipv4}`, trustCommand: res.certificate.trustCommand }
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
