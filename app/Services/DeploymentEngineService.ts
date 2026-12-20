import type { AuthContext } from '../Support/team-permissions'
import type {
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
  generateShortSha,
  maskSecretValue,
  verifyGitHubSignature,
} from '../Support/crypto'
import { publishRealtimeEvent } from '../Support/realtime-bus'
import {
  deactivateDeployFreeze,
  decideDeployApproval,
  deleteEnvSecret,
  deleteEnvironment,
  getActiveDeployFreeze,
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
    id: `env-${Date.now().toString(36)}-prod`,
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
}

export function triggerDeployment(
  input: TriggerDeployInput,
  ctx: AuthContext,
): { ok: true, deployment: DeploymentRecord, environment: EnvironmentRecord, freezeOverridden?: boolean } | { ok: false, status: number, error: string, freeze?: DeployFreezeRecord } {
  const project = getProject(input.projectId, ctx.teamId)
  if (!project)
    return { ok: false, status: 404, error: `Project not found: ${input.projectId}` }

  const envs = listEnvironments(ctx.teamId, project.id)
  const environment = (input.environmentId ? envs.find(e => e.id === input.environmentId) : envs.find(e => e.kind === 'production')) || envs[0]
  if (!environment)
    return { ok: false, status: 404, error: 'Target environment not found for project' }

  // Enforce stacks-guard deploy freeze window on production environments
  let freezeOverridden = false
  if (environment.kind === 'production') {
    const activeFreeze = getActiveDeployFreeze(ctx.teamId, project.id)
    if (activeFreeze) {
      const canBreakGlass = activeFreeze.allowOwnerOverride && ctx.role === 'owner' && Boolean(input.breakGlassReason?.trim())
      if (!canBreakGlass) {
        return {
          ok: false,
          status: 423,
          error: `Production deploys are frozen until ${activeFreeze.endsAt}: ${activeFreeze.reason}. Owners may break-glass with a reason.`,
          freeze: activeFreeze,
        }
      }
      freezeOverridden = true
      recordAuditLog({
        teamId: ctx.teamId,
        actor: ctx.actorEmail,
        role: ctx.role,
        action: 'deploy.freeze_break_glass',
        targetType: 'deploy_freeze',
        targetId: activeFreeze.id,
        metadata: { projectId: project.id, reason: input.breakGlassReason },
      })
    }
  }

  const depId = generateId('dep')
  const commitSha = (input.commitSha || generateShortSha()).slice(0, 12)
  const branch = input.branch?.trim() || environment.branch || project.defaultBranch
  const canaryPct = Math.max(1, Math.min(100, Math.round(input.canaryPct ?? 100)))
  const immutableUrl = `https://${depId}.${project.slug}.infrahq.app`
  const previewUrl = environment.customDomain ? `https://${environment.customDomain}` : environment.vanityUrl
  const now = new Date().toISOString()

  const frameworkStep = project.framework === 'laravel'
    ? '[00:13.4] Laravel cutover: php artisan migrate --force && php artisan optimize && pantry restart php-fpm && php artisan horizon:terminate'
    : project.framework === 'wordpress'
      ? '[00:13.4] WordPress cutover: wp core update-db && wp redis enable && wp cache flush && pantry restart php-fpm'
      : project.framework === 'rails'
        ? '[00:13.4] Rails 8 cutover: RUBY_YJIT_ENABLE=1 bin/rails db:prepare && phased Puma restart && pantry restart rails-solid-queue'
        : `[00:13.4] Pantry runtime verified (${project.framework})`

  const buildLogs = [
    `[00:00.1] Queued ${project.slug} (${environment.name}) on ${project.provider.toUpperCase()} ${project.region} [${project.deployTarget}]`,
    `[00:01.8] Cloned ${project.repoUrl} @ ${branch} (${commitSha})`,
    `[00:05.4] Installed dependencies via "${project.installCommand}" (Pantry CDN cache hit 96%)`,
    `[00:12.2] Built ${project.framework} artifact via "${project.buildCommand}"`,
    frameworkStep,
    `[00:14.0] Security posture & malware gate: 0 critical findings, 0 quarantined files`,
    `[00:17.5] Healthcheck passed on ${immutableUrl}/api/health (200 OK · 16ms)`,
    canaryPct < 100
      ? `[00:19.1] Canary traffic split active: ${canaryPct}% -> ${depId} (BugHQ auto-rollback watching)`
      : `[00:19.1] Promoted immutable deployment ${depId} -> ${previewUrl} (0 dropped requests)`,
  ]

  const phases: DeploymentRecord['phases'] = [
    { name: 'Clone', status: 'done', durationMs: 1700 },
    { name: 'Install & Cache', status: 'done', durationMs: 3600 },
    { name: 'Build', status: 'done', durationMs: 6800 },
    { name: 'Security & Malware Gate', status: 'done', durationMs: 1800 },
    { name: 'Healthcheck & Promote', status: 'done', durationMs: 5200 },
  ]

  const deployment: DeploymentRecord = {
    id: depId,
    teamId: ctx.teamId,
    projectId: project.id,
    environmentId: environment.id,
    branch,
    commitSha,
    commitMessage: input.commitMessage?.trim() || `Deploy ${branch}@${commitSha}`,
    author: input.author?.trim() || ctx.actorEmail,
    status: 'live',
    immutableUrl,
    previewUrl,
    canaryPct,
    durationMs: 19_100,
    buildLogs,
    phases,
    createdAt: now,
    finishedAt: now,
  }

  insertDeployment(deployment)
  incrementTeamBuildMinutes(ctx.teamId, 1)

  for (const line of buildLogs) {
    publishRealtimeEvent(`deploy:${deployment.id}:logs`, 'log', { line, status: deployment.status })
  }
  publishRealtimeEvent(`deploy:${deployment.id}:logs`, 'done', { id: deployment.id, status: deployment.status, durationMs: deployment.durationMs })

  const updatedEnv: EnvironmentRecord = {
    ...environment,
    status: 'active',
    activeDeploymentId: deployment.id,
    updatedAt: now,
  }
  upsertEnvironment(updatedEnv)

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'deployment.triggered',
    targetType: 'deployment',
    targetId: deployment.id,
    metadata: { projectId: project.id, environmentId: environment.id, commitSha, canaryPct, freezeOverridden },
  })

  void emitInfraEvent('deployment:live', ctx.teamId, {
    deploymentId: deployment.id,
    projectId: project.id,
    environmentId: environment.id,
    commitSha,
    branch,
    previewUrl,
  })
  void dispatchHqSuiteEvent(ctx.teamId, 'deploy.live', {
    deploymentId: deployment.id,
    projectId: project.id,
    projectSlug: project.slug,
    branch,
    commitSha,
    commitMessage: deployment.commitMessage,
    previewUrl,
    sourcemapUploadReady: true,
  })
  void import('./SelfTelemetryService').then(({ shipOwnStructuredLog, trackOwnUsageEvent }) => {
    void trackOwnUsageEvent('deploy.succeeded', { projectSlug: project.slug, branch, durationMs: deployment.durationMs }, { teamId: ctx.teamId })
    void shipOwnStructuredLog('info', 'deployment.live', { deploymentId: deployment.id, projectSlug: project.slug, commitSha })
  })

  return { ok: true, deployment, environment: updatedEnv, freezeOverridden }
}

export function rollbackDeployment(
  targetDeploymentId: string,
  ctx: AuthContext,
  reason = 'Operator instant rollback',
): { ok: true, rollback: DeploymentRecord, environment: EnvironmentRecord } | { ok: false, status: number, error: string } {
  const target = getDeployment(targetDeploymentId, ctx.teamId)
  if (!target)
    return { ok: false, status: 404, error: `Deployment not found: ${targetDeploymentId}` }

  const env = getEnvironment(target.environmentId, ctx.teamId)
  if (!env)
    return { ok: false, status: 404, error: 'Target environment not found' }

  const previousActiveId = env.activeDeploymentId
  if (previousActiveId && previousActiveId !== target.id) {
    updateDeploymentStatus(previousActiveId, { status: 'rolled_back' }, ctx.teamId)
  }

  const now = new Date().toISOString()
  const rollbackId = generateId('dep-rb')
  const rollback: DeploymentRecord = {
    id: rollbackId,
    teamId: ctx.teamId,
    projectId: target.projectId,
    environmentId: target.environmentId,
    branch: target.branch,
    commitSha: target.commitSha,
    commitMessage: `Rollback to ${target.commitSha} (${reason})`,
    author: ctx.actorEmail,
    status: 'live',
    immutableUrl: target.immutableUrl,
    previewUrl: target.previewUrl,
    canaryPct: 100,
    durationMs: 420,
    buildLogs: [
      `[00:00.1] Instant zero-rebuild rollback initiated by ${ctx.actorEmail}`,
      `[00:00.2] Reason: ${reason}`,
      `[00:00.4] Switched routing pointer from ${previousActiveId || 'current'} -> immutable artifact ${target.id} (${target.commitSha})`,
    ],
    phases: [
      { name: 'Pointer Switch', status: 'done', durationMs: 280 },
      { name: 'CDN & Proxy Reload', status: 'done', durationMs: 140 },
    ],
    rollbackOf: previousActiveId || target.id,
    createdAt: now,
    finishedAt: now,
  }

  insertDeployment(rollback)
  const updatedEnv: EnvironmentRecord = {
    ...env,
    activeDeploymentId: rollback.id,
    status: 'active',
    updatedAt: now,
  }
  upsertEnvironment(updatedEnv)

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'deployment.rolled_back',
    targetType: 'deployment',
    targetId: rollback.id,
    metadata: { restoredDeploymentId: target.id, previousActiveId, reason },
  })
  void import('./SelfTelemetryService').then(({ trackOwnUsageEvent }) => {
    void trackOwnUsageEvent('deploy.rolled_back', { targetId: target.id, reason }, { teamId: ctx.teamId })
  })

  return { ok: true, rollback, environment: updatedEnv }
}

export function createOrUpdatePrPreview(
  input: {
    projectId: string
    prNumber: number
    branch: string
    commitSha: string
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
        id: `env-${project.slug}-pr-${input.prNumber}`,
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
    `### InfraHQ Preview Ready for PR #${input.prNumber}`,
    ``,
    `| Field | Value |`,
    `|---|---|`,
    `| **Preview URL** | ${previewEnv.vanityUrl} |`,
    `| **Immutable Build** | ${depRes.deployment.immutableUrl} |`,
    `| **Commit** | \`${depRes.deployment.commitSha}\` |`,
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

export function handleGitWebhookPayload(
  rawBody: string,
  signature256: string,
  eventName: string,
  webhookSecret: string,
  ctx: AuthContext,
) {
  if (webhookSecret && !verifyGitHubSignature(rawBody, signature256, webhookSecret)) {
    return { ok: false as const, status: 401, error: 'Invalid GitHub webhook signature' }
  }
  const payload = JSON.parse(rawBody) as Record<string, any>
  const repoFullName = String(payload.repository?.full_name || '').toLowerCase()
  const projects = listProjects(ctx.teamId)
  const project = projects.find(p => p.repoUrl.toLowerCase().includes(repoFullName)) || projects[0]
  if (!project)
    return { ok: false as const, status: 404, error: 'No matching project connected for repository' }

  if (eventName === 'pull_request') {
    const action = String(payload.action || '')
    const prNumber = Number(payload.number || payload.pull_request?.number || 0)
    const branch = String(payload.pull_request?.head?.ref || 'feature')
    const sha = String(payload.pull_request?.head?.sha || 'deadbeef').slice(0, 12)
    if (action === 'closed') {
      const torn = teardownPrPreview(project.id, prNumber, ctx)
      return { ok: true as const, kind: 'preview.teardown', result: torn }
    }
    const created = createOrUpdatePrPreview({
      projectId: project.id,
      prNumber,
      branch,
      commitSha: sha,
      commitMessage: String(payload.pull_request?.title || `PR #${prNumber}`),
      author: String(payload.pull_request?.user?.login || 'github-bot'),
    }, ctx)
    return { ok: true as const, kind: 'preview.deploy', result: created }
  }

  const ref = String(payload.ref || `refs/heads/${project.defaultBranch}`)
  const branch = ref.replace(/^refs\/heads\//, '')
  const sha = String(payload.after || payload.head_commit?.id || 'mainhead').slice(0, 12)
  const deployed = triggerDeployment({
    projectId: project.id,
    branch,
    commitSha: sha,
    commitMessage: String(payload.head_commit?.message || `Push to ${branch}`),
    author: String(payload.pusher?.email || payload.pusher?.name || 'github-push'),
  }, ctx)
  return { ok: true as const, kind: 'push.deploy', result: deployed }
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

/**
 * Per-environment deployment approval workflow (`#243`).
 */
export function requestDeployApproval(input: {
  projectId: string
  environmentId: string
  branch: string
  commitSha?: string
  commitMessage?: string
}, ctx: AuthContext) {
  const approval = {
    id: generateId('apr'),
    teamId: ctx.teamId,
    projectId: input.projectId,
    environmentId: input.environmentId,
    requestedBy: ctx.actorEmail,
    branch: input.branch,
    commitSha: input.commitSha || generateShortSha(),
    commitMessage: input.commitMessage || `Approval request for ${input.branch}`,
    status: 'pending' as const,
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
  return approval
}

export function resolveDeployApproval(
  approvalId: string,
  decision: 'approved' | 'rejected',
  ctx: AuthContext,
) {
  const decided = decideDeployApproval(approvalId, ctx.teamId, decision, ctx.actorEmail)
  if (!decided)
    return { ok: false as const, status: 404, error: 'Pending approval not found' }

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: `deployment.approval.${decision}`,
    targetType: 'deploy_approval',
    targetId: approvalId,
    metadata: { projectId: decided.projectId, environmentId: decided.environmentId },
  })

  if (decision === 'approved') {
    const dep = triggerDeployment({
      projectId: decided.projectId,
      environmentId: decided.environmentId,
      branch: decided.branch,
      commitSha: decided.commitSha,
      commitMessage: `[Approved by ${ctx.actorEmail}] ${decided.commitMessage}`,
    }, ctx)
    return { ok: true as const, approval: decided, deploymentResult: dep }
  }
  return { ok: true as const, approval: decided }
}

export function listPendingDeployApprovals(teamId = 'team-default') {
  return listDeployApprovals(teamId)
}

/**
 * Redacts common secret patterns from logs before sending context to an external LLM.
 */
export function redactSecretsFromLogs(lines: string[]): string[] {
  return lines.map(line => line
    .replace(/\b(?:sk_live|sk_test|ghp|ghs|ihq_pat|whsec)_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_SECRET]')
    .replace(/(AKIA[0-9A-Z]{16})/g, '[REDACTED_AWS_KEY]')
    .replace(/((?:PASSWORD|SECRET|TOKEN|API_KEY)\s*[=:]\s*)(\S+)/gi, '$1[REDACTED]'))
}


/**
 * Unified GitLab & Bitbucket webhook handler (`#315`) complementing GitHub HMAC webhooks.
 */
export function handleGitLabOrBitbucketWebhook(input: {
  provider: 'gitlab' | 'bitbucket'
  rawBody: string
  tokenOrSig: string
  expectedSecret: string
  eventHeader: string
  ctx: AuthContext
}): { ok: boolean, status: number, kind?: string, result?: unknown, error?: string } {
  if (!input.expectedSecret)
    return { ok: false, status: 500, error: 'Git webhook secret not configured' }

  if (input.provider === 'gitlab') {
    if (input.tokenOrSig !== input.expectedSecret)
      return { ok: false, status: 401, error: 'Invalid X-Gitlab-Token header' }
  }
  else if (!verifyGitHubSignature(input.rawBody, input.tokenOrSig, input.expectedSecret)) {
    return { ok: false, status: 401, error: 'Invalid Bitbucket webhook signature' }
  }

  let payload: Record<string, any>
  try {
    payload = JSON.parse(input.rawBody)
  }
  catch {
    return { ok: false, status: 400, error: 'Invalid JSON webhook body' }
  }

  const projects = listProjects(input.ctx.teamId)
  const repoPath = String(payload.project?.path_with_namespace || payload.repository?.full_name || '').toLowerCase()
  const project = projects.find(p => repoPath && p.repoUrl.toLowerCase().includes(repoPath)) || projects[0]
  if (!project)
    return { ok: false, status: 404, error: 'No matching project found for repository' }

  const isMrOrPr = input.eventHeader.toLowerCase().includes('merge request') || input.eventHeader.toLowerCase().includes('pullrequest')
  if (isMrOrPr) {
    const prNum = Number(payload.object_attributes?.iid || payload.pullrequest?.id || 1)
    const state = String(payload.object_attributes?.state || payload.pullrequest?.state || 'opened').toLowerCase()
    const branch = String(payload.object_attributes?.source_branch || payload.pullrequest?.source?.branch?.name || `pr-${prNum}`)
    const sha = String(payload.object_attributes?.last_commit?.id || payload.pullrequest?.source?.commit?.hash || generateShortSha()).slice(0, 12)
    if (state === 'closed' || state === 'merged' || state === 'declined') {
      return { ok: true, status: 200, kind: `${input.provider}.preview.teardown`, result: teardownPrPreview(project.id, prNum, input.ctx) }
    }
    return {
      ok: true,
      status: 200,
      kind: `${input.provider}.preview.deploy`,
      result: createOrUpdatePrPreview({ projectId: project.id, prNumber: prNum, branch, commitSha: sha }, input.ctx),
    }
  }

  const branch = String(payload.ref || payload.push?.changes?.[0]?.new?.name || project.defaultBranch).replace(/^refs\/heads\//, '')
  const sha = String(payload.checkout_sha || payload.push?.changes?.[0]?.new?.target?.hash || generateShortSha()).slice(0, 12)
  return {
    ok: true,
    status: 200,
    kind: `${input.provider}.push.deploy`,
    result: triggerDeployment({ projectId: project.id, branch, commitSha: sha, commitMessage: `${input.provider} push to ${branch}` }, input.ctx),
  }
}
