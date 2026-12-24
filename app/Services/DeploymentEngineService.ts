import type { AuthContext } from '../Support/team-permissions'
import type { DeployTrigger } from './Compat/Forge/linked-deploys'
import type { SiteCtx } from './Compat/Forge/context'
import type {
  DeployApprovalRecord,
  DeployFreezeRecord,
  DeploymentRecord,
  EdgeRuleRecord,
  EnvironmentRecord,
  EnvSecretRecord,
  FormSubmissionRecord,
  ProjectRecord,
  ProviderType,
} from '../Support/state-store'
import {
  decryptString,
  encryptString,
  generateId,
  generateOpaqueToken,
  maskSecretValue,
} from '../Support/crypto'
import { publishRealtimeEvent } from '../Support/realtime-bus'
import {
  deactivateDeployFreeze,
  decideDeployApproval,
  deleteEnvSecret,
  deleteEnvironment,
  getActiveDeployFreeze,
  getDeployApproval,
  getDeployment,
  getEnvironment,
  getProject,
  getProjectByIdAnyTeam,
  incrementTeamBuildMinutes,
  insertDeployApproval,
  insertDeployFreeze,
  insertDeployment,
  insertEdgeRule,
  insertFormSubmission,
  insertProject,
  listDeployApprovals,
  listDeployFreezes,
  listDeployments,
  listEdgeRules,
  listEnvironments,
  listEnvSecrets,
  listEnvSecretVersions,
  listFormSubmissions,
  listProjects,
  recordAuditLog,
  rollbackEnvSecretToVersion,
  updateDeploymentStatus,
  upsertEnvironment,
  upsertEnvSecret,
} from '../Support/state-store'
import { emitInfraEvent } from '../Listeners/InfraEventListener'
import { branchOf, busyServer, deployedCommit, deployToSites, linkedSites } from './Compat/Forge/linked-deploys'
import { dispatchHqSuiteEvent } from './HqFederationClient'
import { provisionManagedDatabase } from './ForgeServerService'

export interface CreateProjectInput {
  name: string
  slug?: string
  repoUrl: string
  gitProvider?: ProjectRecord['gitProvider']
  defaultBranch?: string
  framework?: ProjectRecord['framework']
  rootDir?: string
  installCommand?: string
  buildCommand?: string
  outputDir?: string
  deployTarget?: ProjectRecord['deployTarget']
  provider?: ProviderType
  region?: string
  customDomain?: string
  hqAddons?: string[]
}

export function detectFrameworkDefaults(framework: ProjectRecord['framework']) {
  const presets: Record<ProjectRecord['framework'], { install: string, build: string, output: string }> = {
    stacks: { install: 'pantry install && bun install --frozen-lockfile', build: 'bun run build', output: 'dist' },
    laravel: { install: 'pantry install && composer install --no-dev --prefer-dist --optimize-autoloader --no-interaction && bun install --frozen-lockfile', build: 'bun run build && php artisan optimize', output: 'public/build' },
    wordpress: { install: 'pantry install && (test -f composer.json && composer install --no-dev --optimize-autoloader --no-interaction || true)', build: 'wp core verify-checksums || true', output: 'web' },
    rails: { install: 'pantry install && bundle config set --local deployment true && bundle install --jobs 4 --retry 3', build: 'RUBY_YJIT_ENABLE=1 RAILS_ENV=production SECRET_KEY_BASE_DUMMY=1 bundle exec bootsnap precompile --gemfile app/ lib/ && RAILS_ENV=production SECRET_KEY_BASE_DUMMY=1 bin/rails assets:precompile', output: 'public/assets' },
    nextjs: { install: 'pantry install && bun install --frozen-lockfile', build: 'bun run build', output: '.next' },
    nuxt: { install: 'pantry install && bun install --frozen-lockfile', build: 'bun run build', output: '.output' },
    astro: { install: 'pantry install && bun install --frozen-lockfile', build: 'bun run build', output: 'dist' },
    bun: { install: 'pantry install && bun install --frozen-lockfile', build: 'bun build ./src/index.ts --outdir ./dist --target bun', output: 'dist' },
    docker: { install: 'docker build .', build: 'docker build -t app:latest .', output: '.' },
    static: { install: 'pantry install && bun install', build: 'bun run build', output: 'dist' },
  }
  return presets[framework] || presets.stacks
}

export function createProject(
  input: CreateProjectInput,
  ctx: AuthContext,
): { project: ProjectRecord, productionEnv: EnvironmentRecord } {
  const framework = input.framework || 'stacks'
  const defaults = detectFrameworkDefaults(framework)
  const slug = (input.slug || input.name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || `app-${Date.now().toString(36)}`

  const project: ProjectRecord = {
    id: generateId('proj'),
    teamId: ctx.teamId,
    slug,
    name: input.name.trim(),
    repoUrl: input.repoUrl.trim(),
    gitProvider: input.gitProvider || 'github',
    defaultBranch: input.defaultBranch?.trim() || 'main',
    framework,
    rootDir: input.rootDir?.trim() || '.',
    installCommand: input.installCommand?.trim() || defaults.install,
    buildCommand: input.buildCommand?.trim() || defaults.build,
    outputDir: input.outputDir?.trim() || defaults.output,
    deployTarget: input.deployTarget || 'vps',
    provider: input.provider || 'hetzner',
    region: input.region?.trim() || (input.provider === 'aws' ? 'us-east-1' : input.provider === 'gcp' ? 'us-central1' : 'fsn1'),
    deployHookToken: generateOpaqueToken('hook'),
    hqAddons: input.hqAddons?.length ? input.hqAddons : ['bughq', 'loghq', 'statushq'],
    createdAt: new Date().toISOString(),
  }

  insertProject(project)

  const productionEnv: EnvironmentRecord = {
    id: generateId('env'),
    teamId: ctx.teamId,
    projectId: project.id,
    name: 'production',
    kind: 'production',
    branch: project.defaultBranch,
    vanityUrl: `https://${project.slug}.infrahq.app`,
    customDomain: input.customDomain?.trim() || undefined,
    status: 'active',
    protectionMode: 'none',
    scaleMin: project.deployTarget === 'serverless' ? 0 : 1,
    scaleMax: project.deployTarget === 'serverless' ? 20 : 4,
    hibernationIdleMinutes: project.deployTarget === 'serverless' ? 5 : 0,
    monthlyEstimateCents: project.provider === 'hetzner' ? 1400 : 4800,
    updatedAt: new Date().toISOString(),
  }

  upsertEnvironment(productionEnv)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'project.created',
    targetType: 'project',
    targetId: project.id,
    metadata: { slug: project.slug, framework: project.framework, target: project.deployTarget, provider: project.provider },
  })

  return { project, productionEnv }
}

export interface TriggerDeployInput {
  projectId: string
  environmentId?: string
  branch?: string
  commitSha?: string
  commitMessage?: string
  author?: string
  canaryPct?: number
  breakGlassReason?: string
  /** Deploy only this site of the project. */
  siteId?: string
  trigger?: DeployTrigger
  /** The approval this deployment was let through by. */
  approvalId?: string
}

export interface DeployRefusal {
  ok: false
  status: number
  error: string
  freeze?: DeployFreezeRecord
  /** The request now waiting for someone else's approval. */
  approval?: DeployApprovalRecord
}

export type DeployResult = { ok: true, deployment: DeploymentRecord, environment: EnvironmentRecord, freezeOverridden?: boolean } | DeployRefusal

const COMMIT = /^[0-9a-f]{7,40}$/i

/** What a deployment runs, step by step. Said as a plan where nothing runs it. */
function plannedSteps(project: ProjectRecord, branch: string, commitSha: string): string[] {
  const cutover: Partial<Record<ProjectRecord['framework'], string>> = {
    laravel: 'php artisan migrate --force && php artisan optimize && pantry restart php-fpm && php artisan horizon:terminate',
    wordpress: 'wp core update-db && wp redis enable && wp cache flush && pantry restart php-fpm',
    rails: 'RUBY_YJIT_ENABLE=1 bin/rails db:prepare && pantry restart rails-solid-queue',
  }
  return [
    `Would check out ${project.repoUrl || 'the repository'} at ${branch}${commitSha ? ` (${commitSha})` : ''}`,
    `Would install with "${project.installCommand}"`,
    `Would build with "${project.buildCommand}"`,
    ...(cutover[project.framework] ? [`Would cut over with "${cutover[project.framework]}"`] : ['Would start the app on its Pantry runtime']),
  ]
}

function publishLines(deployment: DeploymentRecord, lines: string[]): void {
  for (const line of lines)
    publishRealtimeEvent(`deploy:${deployment.id}:logs`, 'log', { line, status: deployment.status })
}

/** Point the environment at a deployment that is now serving, and tell everyone who follows releases. */
function announceLive(deployment: DeploymentRecord, project: ProjectRecord): EnvironmentRecord | null {
  const environment = getEnvironment(deployment.environmentId, deployment.teamId)
  if (!environment)
    return null
  const current: EnvironmentRecord = { ...environment, status: 'active', activeDeploymentId: deployment.id, updatedAt: new Date().toISOString() }
  upsertEnvironment(current)
  // Nothing was released, so nobody outside is told that something was.
  if (deployment.simulated)
    return current

  const release = {
    deploymentId: deployment.id,
    projectId: project.id,
    branch: deployment.branch,
    commitSha: deployment.commitSha,
    previewUrl: deployment.previewUrl,
  }
  void emitInfraEvent('deployment:live', deployment.teamId, { ...release, environmentId: environment.id })
  void dispatchHqSuiteEvent(deployment.teamId, 'deploy.live', {
    ...release,
    projectSlug: project.slug,
    commitMessage: deployment.commitMessage,
    sourcemapUploadReady: true,
  })
  void import('./SelfTelemetryService').then(({ shipOwnStructuredLog, trackOwnUsageEvent }) => {
    void trackOwnUsageEvent('deploy.succeeded', { projectSlug: project.slug, branch: deployment.branch, durationMs: deployment.durationMs }, { teamId: deployment.teamId })
    void shipOwnStructuredLog('info', 'deployment.live', { deploymentId: deployment.id, projectSlug: project.slug, commitSha: deployment.commitSha })
  })
  return current
}

/** Run a recorded deployment on its servers, and settle it when they have all answered. */
function runOnServers(
  deployment: DeploymentRecord,
  project: ProjectRecord,
  sites: SiteCtx[],
  ctx: AuthContext,
  options: { trigger: DeployTrigger, commit?: string, settled?: (deployment: DeploymentRecord) => void },
): void {
  const { id, teamId } = deployment
  const started = Date.now()
  let shown = 0
  const show = (lines: string[], complete: boolean) => {
    // The last line may still be half printed.
    const ready = complete ? lines.length : Math.max(shown, lines.length - 1)
    publishLines(deployment, lines.slice(shown, ready))
    shown = ready
  }
  deployToSites(deployment, sites, { org: { teamId }, ctx }, {
    trigger: options.trigger,
    commit: options.commit,
    progress: (lines) => {
      updateDeploymentStatus(id, { buildLogs: lines }, teamId)
      show(lines, false)
    },
    done: (outcome) => {
      const durationMs = Date.now() - started
      updateDeploymentStatus(id, {
        status: outcome.status,
        buildLogs: outcome.lines,
        durationMs,
        finishedAt: new Date().toISOString(),
        phases: [{ name: 'Deploy script', status: outcome.status === 'live' ? 'done' : 'failed', durationMs }],
        ...(outcome.commit ? { commitSha: outcome.commit.sha.slice(0, 12), ...(outcome.commit.message ? { commitMessage: outcome.commit.message } : {}) } : {}),
      }, teamId)
      incrementTeamBuildMinutes(teamId, durationMs / 60_000)
      const settled = getDeployment(id, teamId)
      if (!settled)
        return
      show(outcome.lines, true)
      publishRealtimeEvent(`deploy:${id}:logs`, 'done', { id, status: settled.status, durationMs })
      if (settled.status === 'live') {
        options.settled?.(settled)
        announceLive(settled, project)
      }
      else if (settled.status === 'failed') {
        void emitInfraEvent('deployment:failed', teamId, { deploymentId: id, projectId: project.id, environmentId: settled.environmentId, branch: settled.branch, commitSha: settled.commitSha })
      }
    },
  })
}

/** Why a deployment may not start now, if it may not. */
function deployRefusal(project: ProjectRecord, environment: EnvironmentRecord, input: TriggerDeployInput, ctx: AuthContext): DeployRefusal | { ok: true, freezeOverridden: boolean } {
  let freezeOverridden = false
  const freeze = environment.kind === 'production' ? getActiveDeployFreeze(ctx.teamId, project.id) : null
  if (freeze) {
    if (!freeze.allowOwnerOverride || ctx.role !== 'owner' || !input.breakGlassReason?.trim()) {
      return {
        ok: false,
        status: 423,
        error: `Production deploys are frozen until ${freeze.endsAt}: ${freeze.reason}. Owners may break-glass with a reason.`,
        freeze,
      }
    }
    freezeOverridden = true
    recordAuditLog({
      teamId: ctx.teamId,
      actor: ctx.actorEmail,
      role: ctx.role,
      action: 'deploy.freeze_break_glass',
      targetType: 'deploy_freeze',
      targetId: freeze.id,
      metadata: { projectId: project.id, reason: input.breakGlassReason },
    })
  }

  if (environment.requireApproval) {
    const approval = input.approvalId ? getDeployApproval(input.approvalId, ctx.teamId) : null
    if (approval?.status !== 'approved' || approval.environmentId !== environment.id) {
      const asked = requestDeployApproval({
        projectId: project.id,
        environmentId: environment.id,
        branch: input.branch?.trim() || environment.branch,
        commitSha: input.commitSha,
        commitMessage: input.commitMessage,
      }, ctx)
      if (!asked.ok)
        return asked
      return { ok: false, status: 409, error: `Deploys to ${environment.name} need someone else's approval. The request is waiting for it.`, approval: asked.approval }
    }
  }
  return { ok: true, freezeOverridden }
}

/**
 * Deploy a project's environment.
 *
 * Production runs on the connected servers the project has sites on, and is
 * `building` until they have answered. Where no connected server runs the
 * project the deployment is recorded as `simulated`: what would have run is in
 * its log, and nothing claims to have been built or published.
 */
export function triggerDeployment(input: TriggerDeployInput, ctx: AuthContext): DeployResult {
  const project = getProject(input.projectId, ctx.teamId)
  if (!project)
    return { ok: false, status: 404, error: `Project not found: ${input.projectId}` }

  const envs = listEnvironments(ctx.teamId, project.id)
  const environment = input.environmentId
    ? envs.find(e => e.id === input.environmentId)
    : envs.find(e => e.kind === 'production') ?? envs[0]
  if (!environment)
    return { ok: false, status: 404, error: input.environmentId ? `${project.name} has no environment ${input.environmentId}` : 'Target environment not found for project' }

  const branch = input.branch?.trim() || environment.branch || project.defaultBranch
  const canaryPct = Math.max(1, Math.min(100, Math.round(input.canaryPct ?? 100)))

  // Only production has machines of its own. A preview or a staging branch
  // must never be put on the servers that serve the live site.
  const linked = environment.kind === 'production' ? linkedSites(ctx.teamId, project.id) : []
  const reachable = input.siteId ? linked.filter(site => site.native.id === input.siteId) : linked
  const sites = reachable.filter(site => (branchOf(site) ?? branch) === branch)
  if (reachable.length > 0 && sites.length === 0)
    return { ok: false, status: 409, error: `The servers of ${project.name} have ${branchOf(reachable[0]!)} checked out, not ${branch}. Change the site's branch first.` }
  if (sites.length > 0 && canaryPct < 100)
    return { ok: false, status: 422, error: 'Connected servers cannot split traffic yet. Deploy without a canary percentage.' }
  const busy = busyServer(sites)
  if (busy)
    return { ok: false, status: 429, error: `${busy.native.name} has too much work waiting. Try again once it has caught up.` }

  const allowed = deployRefusal(project, environment, input, ctx)
  if (!allowed.ok)
    return allowed

  const depId = generateId('dep')
  const simulated = sites.length === 0
  const commitSha = (input.commitSha ?? '').trim().slice(0, 12)
  const previewUrl = environment.customDomain ? `https://${environment.customDomain}` : environment.vanityUrl
  const now = new Date().toISOString()
  const deployment: DeploymentRecord = {
    id: depId,
    teamId: ctx.teamId,
    projectId: project.id,
    environmentId: environment.id,
    branch,
    commitSha,
    commitMessage: input.commitMessage?.trim() || `Deploy ${branch}${commitSha ? `@${commitSha}` : ''}`,
    author: input.author?.trim() || ctx.actorEmail,
    status: simulated ? 'live' : 'building',
    simulated,
    immutableUrl: `https://${depId}.${project.slug}.infrahq.app`,
    previewUrl,
    canaryPct,
    durationMs: 0,
    buildLogs: simulated
      ? [
          `Simulated: no connected server runs ${project.name} (${environment.name}). Nothing was built or published.`,
          ...plannedSteps(project, branch, commitSha),
          'Connect a server and add a site for this project to deploy for real.',
        ]
      : sites.map(site => `Queued on ${site.server.native.name}.`),
    phases: simulated
      ? ['Clone', 'Install', 'Build', 'Publish'].map(name => ({ name, status: 'skipped' as const, durationMs: 0 }))
      : [{ name: 'Deploy script', status: 'running', durationMs: 0 }],
    createdAt: now,
    finishedAt: simulated ? now : undefined,
  }
  insertDeployment(deployment)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'deployment.triggered',
    targetType: 'deployment',
    targetId: deployment.id,
    metadata: { projectId: project.id, environmentId: environment.id, commitSha, canaryPct, simulated, approvalId: input.approvalId, freezeOverridden: allowed.freezeOverridden },
  })

  if (!simulated) {
    runOnServers(deployment, project, sites, ctx, { trigger: input.trigger ?? 'manual' })
    return { ok: true, deployment, environment, freezeOverridden: allowed.freezeOverridden }
  }
  publishLines(deployment, deployment.buildLogs)
  publishRealtimeEvent(`deploy:${deployment.id}:logs`, 'done', { id: deployment.id, status: deployment.status, durationMs: 0 })
  return { ok: true, deployment, environment: announceLive(deployment, project) ?? environment, freezeOverridden: allowed.freezeOverridden }
}

/**
 * Put an environment back on an earlier deployment.
 *
 * On connected servers that checks out the earlier commit and runs the site's
 * deploy script on it; database changes the newer release made stay. A
 * deployment that never ran anywhere can only be rolled back to in the record.
 */
export function rollbackDeployment(
  targetDeploymentId: string,
  ctx: AuthContext,
  reason = 'Operator rollback',
): { ok: true, rollback: DeploymentRecord, environment: EnvironmentRecord } | { ok: false, status: number, error: string } {
  const target = getDeployment(targetDeploymentId, ctx.teamId)
  if (!target)
    return { ok: false, status: 404, error: `Deployment not found: ${targetDeploymentId}` }
  if (target.status !== 'live' && target.status !== 'rolled_back')
    return { ok: false, status: 409, error: `That deployment is ${target.status.replace('_', ' ')}. Only one that went live can be rolled back to.` }

  const env = getEnvironment(target.environmentId, ctx.teamId)
  const project = getProject(target.projectId, ctx.teamId)
  if (!env || !project)
    return { ok: false, status: 404, error: 'Target environment not found' }

  const linked = env.kind === 'production' ? linkedSites(ctx.teamId, project.id).filter(site => branchOf(site) === target.branch) : []
  const commit = linked.length > 0 ? deployedCommit(ctx.teamId, target.id) : null
  if (linked.length > 0 && (target.simulated || !commit || !COMMIT.test(commit)))
    return { ok: false, status: 409, error: 'That deployment never reported a commit from the server, so there is nothing to go back to.' }
  const busy = busyServer(linked)
  if (busy)
    return { ok: false, status: 429, error: `${busy.native.name} has too much work waiting. Try again once it has caught up.` }
  if (linked.length === 0 && !target.simulated)
    return { ok: false, status: 409, error: 'No connected server runs this project any more, so it cannot be rolled back.' }

  const previousActiveId = env.activeDeploymentId
  const now = new Date().toISOString()
  const simulated = linked.length === 0
  const rollback: DeploymentRecord = {
    id: generateId('dep-rb'),
    teamId: ctx.teamId,
    projectId: target.projectId,
    environmentId: target.environmentId,
    branch: target.branch,
    commitSha: target.commitSha,
    commitMessage: `Rollback to ${target.commitSha || target.id} (${reason})`,
    author: ctx.actorEmail,
    status: simulated ? 'live' : 'building',
    simulated,
    immutableUrl: target.immutableUrl,
    previewUrl: target.previewUrl,
    canaryPct: 100,
    durationMs: 0,
    buildLogs: simulated
      ? [
          `Simulated: no connected server runs ${project.name}. Only the record now points at ${target.id}.`,
          `Requested by ${ctx.actorEmail}: ${reason}`,
        ]
      : linked.map(site => `Queued on ${site.server.native.name}.`),
    phases: [{ name: 'Rollback', status: simulated ? 'skipped' : 'running', durationMs: 0 }],
    rollbackOf: previousActiveId || target.id,
    createdAt: now,
    finishedAt: simulated ? now : undefined,
  }
  insertDeployment(rollback)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'deployment.rolled_back',
    targetType: 'deployment',
    targetId: rollback.id,
    metadata: { restoredDeploymentId: target.id, previousActiveId, reason, simulated },
  })
  // Only once the older release serves again is the newer one no longer live.
  const retire = () => {
    if (previousActiveId && previousActiveId !== target.id)
      updateDeploymentStatus(previousActiveId, { status: 'rolled_back' }, ctx.teamId)
    void import('./SelfTelemetryService').then(({ trackOwnUsageEvent }) => {
      void trackOwnUsageEvent('deploy.rolled_back', { targetId: target.id, reason }, { teamId: ctx.teamId })
    })
  }
  if (!simulated) {
    runOnServers(rollback, project, linked, ctx, { trigger: 'manual', commit: commit!, settled: retire })
    return { ok: true, rollback, environment: env }
  }
  retire()
  return { ok: true, rollback, environment: announceLive(rollback, project) ?? env }
}

export function createOrUpdatePrPreview(
  input: {
    projectId: string
    prNumber: number
    branch: string
    commitSha?: string
    commitMessage?: string
    author?: string
    forkDatabaseId?: string
  },
  ctx: AuthContext,
): { ok: true, environment: EnvironmentRecord, deployment: DeploymentRecord, prCommentMarkdown: string } | { ok: false, status: number, error: string } {
  const project = getProject(input.projectId, ctx.teamId)
  if (!project)
    return { ok: false, status: 404, error: `Project not found: ${input.projectId}` }

  const envName = `pr-${input.prNumber}`
  const existing = listEnvironments(ctx.teamId, project.id).find(e => e.name === envName)
  let dbBranchName = existing?.dbBranchName

  if (!dbBranchName && input.forkDatabaseId) {
    const branchDb = provisionManagedDatabase({
      name: `${project.slug}-pr-${input.prNumber}`,
      provider: project.provider,
      engine: 'postgres',
      region: project.region,
      parentDbId: input.forkDatabaseId,
      branchName: `pg_branch_pr_${input.prNumber}`,
    }, ctx)
    dbBranchName = branchDb.branchName
  }

  const vanityUrl = `https://pr-${input.prNumber}-${project.slug}.infrahq.app`
  const previewEnv: EnvironmentRecord = existing
    ? { ...existing, branch: input.branch, dbBranchName, status: 'active', updatedAt: new Date().toISOString() }
    : {
        id: generateId('env'),
        teamId: ctx.teamId,
        projectId: project.id,
        name: envName,
        kind: 'preview',
        branch: input.branch,
        prNumber: input.prNumber,
        vanityUrl,
        status: 'active',
        protectionMode: 'team-sso',
        scaleMin: 0,
        scaleMax: 1,
        hibernationIdleMinutes: 15,
        dbBranchName,
        monthlyEstimateCents: 400,
        updatedAt: new Date().toISOString(),
      }

  upsertEnvironment(previewEnv)
  const depRes = triggerDeployment({
    projectId: project.id,
    environmentId: previewEnv.id,
    branch: input.branch,
    commitSha: input.commitSha,
    commitMessage: input.commitMessage || `Preview PR #${input.prNumber}`,
    author: input.author,
  }, ctx)

  if (!depRes.ok)
    return { ok: false, status: depRes.status, error: depRes.error }

  const prCommentMarkdown = [
    `### InfraHQ Preview ${depRes.deployment.simulated ? 'Recorded' : 'Ready'} for PR #${input.prNumber}`,
    ``,
    ...(depRes.deployment.simulated ? ['No connected server runs previews of this project, so nothing was built and the addresses below do not answer yet.', ''] : []),
    `| Field | Value |`,
    `|---|---|`,
    `| **Preview URL** | ${previewEnv.vanityUrl} |`,
    `| **Immutable Build** | ${depRes.deployment.immutableUrl} |`,
    `| **Commit** | \`${depRes.deployment.commitSha || 'unknown'}\` |`,
    `| **Protection** | \`${previewEnv.protectionMode}\` |`,
    `| **Auto-Hibernate** | After ${previewEnv.hibernationIdleMinutes}m idle ($0 compute when sleeping) |`,
    `| **DB Branch** | \`${dbBranchName || 'none'}\` |`,
    `| **Estimated Cost** | ~$0.13/day on ${project.provider.toUpperCase()} (${project.region}) |`,
  ].join('\n')

  return {
    ok: true,
    environment: depRes.environment,
    deployment: depRes.deployment,
    prCommentMarkdown,
  }
}

export function teardownPrPreview(
  projectId: string,
  prNumber: number,
  ctx: AuthContext,
): { ok: true, destroyedEnvId: string } | { ok: false, error: string } {
  const envs = listEnvironments(ctx.teamId, projectId)
  const target = envs.find(e => e.kind === 'preview' && (e.prNumber === prNumber || e.name === `pr-${prNumber}`))
  if (!target)
    return { ok: false, error: `Preview environment for PR #${prNumber} not found` }

  deleteEnvironment(target.id, ctx.teamId)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'preview.destroyed',
    targetType: 'environment',
    targetId: target.id,
    metadata: { projectId, prNumber, dbBranchName: target.dbBranchName },
  })
  return { ok: true, destroyedEnvId: target.id }
}

// --- Environment Scaling, Hibernation & Maintenance ---

export function updateEnvironmentRuntime(
  environmentId: string,
  patch: {
    status?: EnvironmentRecord['status']
    scaleMin?: number
    scaleMax?: number
    hibernationIdleMinutes?: number
    protectionMode?: EnvironmentRecord['protectionMode']
    requireApproval?: boolean
    customDomain?: string
    maintenanceBypassSecret?: string
  },
  ctx: AuthContext,
): { ok: true, environment: EnvironmentRecord } | { ok: false, error: string } {
  const env = getEnvironment(environmentId, ctx.teamId)
  if (!env)
    return { ok: false, error: 'Environment not found' }

  const next: EnvironmentRecord = {
    ...env,
    status: patch.status ?? env.status,
    scaleMin: patch.scaleMin !== undefined ? Math.max(0, Math.min(100, Math.round(patch.scaleMin))) : env.scaleMin,
    scaleMax: patch.scaleMax !== undefined ? Math.max(1, Math.min(200, Math.round(patch.scaleMax))) : env.scaleMax,
    hibernationIdleMinutes: patch.hibernationIdleMinutes !== undefined ? Math.max(0, Math.min(1440, Math.round(patch.hibernationIdleMinutes))) : env.hibernationIdleMinutes,
    protectionMode: patch.protectionMode ?? env.protectionMode,
    requireApproval: patch.requireApproval ?? env.requireApproval,
    customDomain: patch.customDomain !== undefined ? (patch.customDomain.trim() || undefined) : env.customDomain,
    maintenanceBypassSecret: patch.status === 'maintenance'
      ? (patch.maintenanceBypassSecret || env.maintenanceBypassSecret || generateOpaqueToken('bypass'))
      : patch.maintenanceBypassSecret ?? env.maintenanceBypassSecret,
    updatedAt: new Date().toISOString(),
  }
  upsertEnvironment(next)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'environment.updated',
    targetType: 'environment',
    targetId: env.id,
    metadata: patch,
  })
  return { ok: true, environment: next }
}

// --- Encrypted Environment Variables Matrix & Parity Checker ---

export function setProjectSecret(
  projectId: string,
  scope: EnvSecretRecord['scope'],
  key: string,
  plainValue: string,
  ctx: AuthContext,
): { ok: true, secret: Omit<EnvSecretRecord, 'valueEncrypted'> } | { ok: false, error: string } {
  const cleanKey = key.trim().toUpperCase()
  if (!/^[A-Z][A-Z0-9_]{1,127}$/.test(cleanKey)) {
    return { ok: false, error: 'Secret key must match ^[A-Z][A-Z0-9_]{1,127}$' }
  }
  const record: EnvSecretRecord = {
    id: `sec-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`,
    teamId: ctx.teamId,
    projectId,
    scope,
    key: cleanKey,
    valueEncrypted: encryptString(plainValue),
    maskedValue: maskSecretValue(plainValue),
    version: 1,
    updatedBy: ctx.actorEmail,
    updatedAt: new Date().toISOString(),
  }
  upsertEnvSecret(record)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'secret.upserted',
    targetType: 'secret',
    targetId: `${projectId}:${scope}:${cleanKey}`,
    metadata: { scope, key: cleanKey },
  })
  const { valueEncrypted: _hidden, ...publicRow } = record
  return { ok: true, secret: publicRow }
}

export function removeProjectSecret(projectId: string, scope: EnvSecretRecord['scope'], key: string, ctx: AuthContext): boolean {
  const removed = deleteEnvSecret(projectId, scope, key.trim().toUpperCase(), ctx.teamId)
  if (removed) {
    recordAuditLog({
      teamId: ctx.teamId,
      actor: ctx.actorEmail,
      role: ctx.role,
      action: 'secret.deleted',
      targetType: 'secret',
      targetId: `${projectId}:${scope}:${key}`,
      metadata: { scope, key },
    })
  }
  return removed
}

export function diffProjectSecretsParity(projectId: string, teamId = 'team-default'): {
  allKeys: string[]
  missingInProduction: string[]
  missingInStaging: string[]
  missingInPreview: string[]
} {
  const all = listEnvSecrets(projectId, teamId)
  const shared = new Set(all.filter(s => s.scope === 'shared').map(s => s.key))
  const prod = new Set([...shared, ...all.filter(s => s.scope === 'production').map(s => s.key)])
  const staging = new Set([...shared, ...all.filter(s => s.scope === 'staging').map(s => s.key)])
  const preview = new Set([...shared, ...all.filter(s => s.scope === 'preview').map(s => s.key)])
  const allKeys = [...new Set(all.map(s => s.key))].sort()

  return {
    allKeys,
    missingInProduction: allKeys.filter(k => !prod.has(k)),
    missingInStaging: allKeys.filter(k => !staging.has(k)),
    missingInPreview: allKeys.filter(k => !preview.has(k)),
  }
}

export function exportProjectDotEnv(projectId: string, scope: Exclude<EnvSecretRecord['scope'], 'shared'>, ctx: AuthContext): string {
  const rows = listEnvSecrets(projectId, ctx.teamId)
  const merged = new Map<string, string>()
  for (const s of rows.filter(r => r.scope === 'shared')) {
    merged.set(s.key, decryptString(s.valueEncrypted))
  }
  for (const s of rows.filter(r => r.scope === scope)) {
    merged.set(s.key, decryptString(s.valueEncrypted))
  }
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'secret.env_pulled',
    targetType: 'project',
    targetId: projectId,
    metadata: { scope, keyCount: merged.size },
  })
  return `${[...merged.entries()].map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n')}\n`
}

// --- Edge Rules (_redirects / _headers / zig-waf), Forms & Deploy Freezes ---

export function createEdgeRule(
  projectId: string,
  input: { kind: EdgeRuleRecord['kind'], sourcePattern: string, target: string, statusCode?: number, config?: Record<string, unknown> },
  ctx: AuthContext,
): EdgeRuleRecord {
  const rule: EdgeRuleRecord = {
    id: generateId('edge'),
    teamId: ctx.teamId,
    projectId,
    kind: input.kind,
    sourcePattern: input.sourcePattern.trim(),
    target: input.target.trim(),
    statusCode: input.statusCode,
    config: input.config || {},
    enabled: true,
    createdAt: new Date().toISOString(),
  }
  insertEdgeRule(rule)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'edge_rule.created',
    targetType: 'edge_rule',
    targetId: rule.id,
    metadata: { projectId, kind: rule.kind, sourcePattern: rule.sourcePattern },
  })
  return rule
}

export function captureFormSubmission(
  projectId: string,
  formName: string,
  payload: Record<string, unknown>,
  explicitTeamId?: string,
): { accepted: boolean, status: number, submission?: FormSubmissionRecord, reason?: string } {
  const project = getProjectByIdAnyTeam(projectId)
  if (!project) {
    return { accepted: false, status: 404, reason: `Project not found: ${projectId}` }
  }
  const serialized = JSON.stringify(payload)
  if (Buffer.byteLength(serialized, 'utf8') > 65_536) {
    return { accepted: false, status: 413, reason: 'Form payload exceeds 64 KB limit' }
  }
  // Built-in honeypot spam filter (Netlify Forms parity)
  const honeypot = String(payload._gotcha || payload.bot_field || '').trim()
  if (honeypot.length > 0) {
    return { accepted: false, status: 400, reason: 'Honeypot triggered' }
  }
  const textBlob = serialized.toLowerCase()
  const spamScore = /(viagra|crypto-airdrop|buy-followers|casino-bonus)/.test(textBlob) ? 0.95 : 0.05
  const sub: FormSubmissionRecord = {
    id: generateId('frm'),
    teamId: explicitTeamId || project.teamId,
    projectId: project.id,
    formName: formName.trim().slice(0, 64) || 'contact',
    payload,
    spamScore,
    createdAt: new Date().toISOString(),
  }
  insertFormSubmission(sub)
  return { accepted: true, status: 201, submission: sub }
}

export function createDeployFreeze(
  input: { projectId?: string, reason: string, startsAt?: string, endsAt: string, allowOwnerOverride?: boolean },
  ctx: AuthContext,
): DeployFreezeRecord {
  const freeze: DeployFreezeRecord = {
    id: generateId('frz'),
    teamId: ctx.teamId,
    projectId: input.projectId,
    reason: input.reason.trim(),
    startsAt: input.startsAt || new Date().toISOString(),
    endsAt: input.endsAt,
    allowOwnerOverride: input.allowOwnerOverride !== false,
    active: true,
    createdBy: ctx.actorEmail,
    createdAt: new Date().toISOString(),
  }
  insertDeployFreeze(freeze)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'deploy_freeze.created',
    targetType: 'deploy_freeze',
    targetId: freeze.id,
    metadata: { projectId: freeze.projectId, reason: freeze.reason, endsAt: freeze.endsAt },
  })
  return freeze
}

export function endDeployFreeze(id: string, ctx: AuthContext): boolean {
  const ok = deactivateDeployFreeze(id, ctx.teamId)
  if (ok) {
    recordAuditLog({
      teamId: ctx.teamId,
      actor: ctx.actorEmail,
      role: ctx.role,
      action: 'deploy_freeze.ended',
      targetType: 'deploy_freeze',
      targetId: id,
      metadata: {},
    })
  }
  return ok
}

export function getDeploymentHubSnapshot(teamId = 'team-default') {
  const projects = listProjects(teamId)
  const environments = listEnvironments(teamId)
  const deployments = listDeployments(teamId, undefined, 50)
  const freezes = listDeployFreezes(teamId)
  const activeFreeze = getActiveDeployFreeze(teamId)
  return {
    projects,
    environments,
    deployments,
    freezes,
    activeFreeze,
    edgeRulesCount: projects.reduce((sum, p) => sum + listEdgeRules(p.id, teamId).length, 0),
    formSubmissionsCount: projects.reduce((sum, p) => sum + listFormSubmissions(p.id, teamId).length, 0),
  }
}


// --- Bulk .env Import, Secret Rollback, Edge Rule Compiler/Tester, Approval Gates & AI Build Doctor v2 ---

export function bulkImportDotEnvSecrets(
  projectId: string,
  scope: EnvSecretRecord['scope'],
  rawDotEnv: string,
  ctx: AuthContext,
): { imported: string[], skipped: string[] } {
  const imported: string[] = []
  const skipped: string[] = []
  const now = new Date().toISOString()

  for (const rawLine of rawDotEnv.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#'))
      continue
    const idx = line.indexOf('=')
    if (idx <= 0) {
      skipped.push(line.slice(0, 32))
      continue
    }
    const key = line.slice(0, idx).replace(/^export\s+/, '').trim().toUpperCase()
    if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(key)) {
      skipped.push(key || line.slice(0, 24))
      continue
    }
    let val = line.slice(idx + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith('\'') && val.endsWith('\''))) {
      val = val.slice(1, -1)
    }
    upsertEnvSecret({
      id: generateId('sec'),
      teamId: ctx.teamId,
      projectId,
      scope,
      key,
      valueEncrypted: encryptString(val),
      maskedValue: maskSecretValue(val),
      version: 1,
      updatedBy: ctx.actorEmail,
      updatedAt: now,
    })
    imported.push(key)
  }

  if (imported.length) {
    recordAuditLog({
      teamId: ctx.teamId,
      actor: ctx.actorEmail,
      role: ctx.role,
      action: 'secret.bulk_imported',
      targetType: 'project',
      targetId: projectId,
      metadata: { scope, count: imported.length, keys: imported },
    })
  }
  return { imported, skipped }
}

export function getSecretHistory(projectId: string, scope: string, key: string, teamId = 'team-default') {
  return listEnvSecretVersions(projectId, scope, key, teamId)
}

export function rollbackSecretVersion(
  projectId: string,
  scope: EnvSecretRecord['scope'],
  key: string,
  targetVersion: number,
  ctx: AuthContext,
): boolean {
  const ok = rollbackEnvSecretToVersion(projectId, scope, key, targetVersion, ctx.actorEmail, ctx.teamId)
  if (ok) {
    recordAuditLog({
      teamId: ctx.teamId,
      actor: ctx.actorEmail,
      role: ctx.role,
      action: 'secret.rolled_back',
      targetType: 'env_secret',
      targetId: `${projectId}:${scope}:${key}`,
      metadata: { targetVersion },
    })
  }
  return ok
}

/**
 * Compiles a project's edge rules into runnable proxy/CDN config (`rpx`, `cloudflare`, or `cloudfront`).
 */
export function compileEdgeRulesForTarget(
  projectId: string,
  teamId: string,
  target: 'rpx' | 'cloudflare' | 'cloudfront',
): { target: string, ruleCount: number, compiled: string } {
  const rules = listEdgeRules(projectId, teamId).filter(r => r.enabled)
  if (target === 'rpx') {
    const lines = [
      `# Compiled rpx edge rules for ${projectId}`,
      ...rules.map((r) => {
        if (r.kind === 'redirect')
          return `redirect ${r.sourcePattern} -> ${r.target} status=${r.statusCode ?? 301}`
        if (r.kind === 'rewrite')
          return `rewrite ${r.sourcePattern} -> ${r.target}`
        if (r.kind === 'header')
          return `header ${r.sourcePattern} set ${r.target}`
        return `waf ${r.sourcePattern} action=${r.target}`
      }),
    ]
    return { target, ruleCount: rules.length, compiled: lines.join('\n') }
  }

  if (target === 'cloudflare') {
    return {
      target,
      ruleCount: rules.length,
      compiled: JSON.stringify({
        phase: 'http_request_dynamic_redirect',
        rules: rules.map(r => ({
          id: r.id,
          expression: `(http.request.uri.path matches "^${r.sourcePattern.replace(/\*/g, '.*')}")`,
          action: r.kind === 'redirect' ? 'redirect' : r.kind === 'waf' ? 'block' : 'rewrite',
          target: r.target,
          statusCode: r.statusCode ?? 301,
        })),
      }, null, 2),
    }
  }

  const cfLines = [
    `function handler(event) {`,
    `  var req = event.request;`,
    ...rules.filter(r => r.kind === 'redirect').map(r =>
      `  if (req.uri === ${JSON.stringify(r.sourcePattern)}) return { statusCode: ${r.statusCode ?? 301}, headers: { location: { value: ${JSON.stringify(r.target)} } } };`,
    ),
    `  return req;`,
    `}`,
  ]
  return { target, ruleCount: rules.length, compiled: cfLines.join('\n') }
}

export function testEdgeRuleMatch(projectId: string, teamId: string, pathname: string): {
  matched: boolean
  rule?: EdgeRuleRecord
  resultPath: string
  statusCode?: number
} {
  const clean = pathname.startsWith('/') ? pathname : `/${pathname}`
  const rules = listEdgeRules(projectId, teamId).filter(r => r.enabled)
  for (const r of rules) {
    const pattern = new RegExp(`^${r.sourcePattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '(.*)')}$`)
    if (pattern.test(clean)) {
      return {
        matched: true,
        rule: r,
        resultPath: r.target,
        statusCode: r.kind === 'redirect' ? (r.statusCode ?? 301) : 200,
      }
    }
  }
  return { matched: false, resultPath: clean, statusCode: 200 }
}

/** Ask for a deployment to be let through. The same request is not queued twice. */
export function requestDeployApproval(input: {
  projectId: string
  environmentId: string
  branch: string
  commitSha?: string
  commitMessage?: string
}, ctx: AuthContext): { ok: true, approval: DeployApprovalRecord } | { ok: false, status: number, error: string } {
  const project = getProject(input.projectId, ctx.teamId)
  const environment = getEnvironment(input.environmentId, ctx.teamId)
  if (!project || environment?.projectId !== project.id)
    return { ok: false, status: 404, error: 'Project or environment not found' }

  const commitSha = input.commitSha ?? ''
  const waiting = listDeployApprovals(ctx.teamId).find(a => a.status === 'pending' && a.environmentId === environment.id && a.branch === input.branch && a.commitSha === commitSha && a.requestedBy === ctx.actorEmail)
  if (waiting)
    return { ok: true, approval: waiting }

  const approval: DeployApprovalRecord = {
    id: generateId('apr'),
    teamId: ctx.teamId,
    projectId: project.id,
    environmentId: environment.id,
    requestedBy: ctx.actorEmail,
    branch: input.branch,
    commitSha,
    commitMessage: input.commitMessage || `Approval request for ${input.branch}`,
    status: 'pending',
    createdAt: new Date().toISOString(),
  }
  insertDeployApproval(approval)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'deployment.approval.requested',
    targetType: 'deploy_approval',
    targetId: approval.id,
    metadata: { projectId: approval.projectId, environmentId: approval.environmentId, branch: approval.branch },
  })
  return { ok: true, approval }
}

/** Decide a waiting request. That takes a second person: nobody approves their own, and a token is nobody. */
export function resolveDeployApproval(
  approvalId: string,
  decision: 'approved' | 'rejected',
  ctx: AuthContext,
): { ok: true, approval: DeployApprovalRecord, deploymentResult?: DeployResult } | { ok: false, status: number, error: string } {
  const waiting = getDeployApproval(approvalId, ctx.teamId)
  if (waiting?.status !== 'pending')
    return { ok: false, status: 404, error: 'Pending approval not found' }
  if (decision === 'approved') {
    if (ctx.authMethod === 'api-token')
      return { ok: false, status: 403, error: 'Only a signed-in person can approve a deployment.' }
    if (waiting.requestedBy.toLowerCase() === ctx.actorEmail.toLowerCase())
      return { ok: false, status: 403, error: 'Someone other than the person who asked has to approve this deployment.' }
  }

  const decided = decideDeployApproval(approvalId, ctx.teamId, decision, ctx.actorEmail)
  if (!decided)
    return { ok: false, status: 404, error: 'Pending approval not found' }

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: `deployment.approval.${decision}`,
    targetType: 'deploy_approval',
    targetId: approvalId,
    metadata: { projectId: decided.projectId, environmentId: decided.environmentId },
  })
  if (decision === 'rejected')
    return { ok: true, approval: decided }

  return {
    ok: true,
    approval: decided,
    deploymentResult: triggerDeployment({
      projectId: decided.projectId,
      environmentId: decided.environmentId,
      branch: decided.branch,
      commitSha: decided.commitSha,
      commitMessage: `[Approved by ${ctx.actorEmail}] ${decided.commitMessage}`,
      author: decided.requestedBy,
      approvalId: decided.id,
    }, ctx),
  }
}

export function listPendingDeployApprovals(teamId = 'team-default') {
  return listDeployApprovals(teamId)
}

/**
 * Redacts common secret patterns from logs before sending context to an external LLM.
 */
export function redactSecretsFromLogs(lines: string[]): string[] {
  let inKey = false
  return lines.map((line) => {
    // A private key spans lines, so its middle is only recognizable by where it is.
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line))
      inKey = !line.includes('-----END')
    else if (inKey) {
      inKey = !line.includes('-----END')
      return '[REDACTED_PRIVATE_KEY]'
    }
    return line
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----.*/, '[REDACTED_PRIVATE_KEY]')
      .replace(/\b(?:sk_live|sk_test|rk_live|rk_test|ghp|gho|ghu|ghs|ghr|github_pat|glpat|ihq_\w+?|whsec|hook|npm|hf)[_-][\w-]{8,}/g, '[REDACTED_SECRET]')
      .replace(/\b(?:sk-[\w-]{16,}|xox[abeprs]-[\w-]{8,}|AIza[\w-]{30,})/g, '[REDACTED_SECRET]')
      .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '[REDACTED_JWT]')
      .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]')
      .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+@/gi, '$1[REDACTED]@')
      .replace(/(\bBearer\s+)[\w.~+/=-]{8,}/gi, '$1[REDACTED]')
      .replace(/([\w-]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY)[\w-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1[REDACTED]')
  })
}
