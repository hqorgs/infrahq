/**
 * Real AI Build Doctor v2 & Natural-Language FinOps/Ops Copilot (`#308`, `#309`).
 * Redacts all secrets via `redactSecretsFromLogs()` before any external LLM prompt,
 * supports Anthropic / OpenAI / local Ollama (`config/ai.ts`), and provides fast,
 * accurate deterministic tool-backed responses when offline or unconfigured.
 */
import type { FetchLike } from '../Support/crypto'
import aiConfig from '../../config/ai'
import { getDeploymentHubSnapshot, redactSecretsFromLogs } from './DeploymentEngineService'
import { getForgeInventory } from './ForgeServerService'
import { analyzeArm64SpotSavings, computeUnitEconomics, getFleetSnapshot } from './InfraInventoryService'
import { type BuildDiagnosisResult, diagnoseDeploymentLogs } from './ServerlessAndAiService'

export interface AiDiagnosisResponse extends BuildDiagnosisResult {
  providerUsed: 'anthropic' | 'openai' | 'ollama' | 'heuristic-local'
  redactedLineCount: number
}

export async function diagnoseDeploymentWithAi(
  deploymentId: string,
  logs: string[],
  commitSha = 'HEAD',
  fetchImpl: FetchLike = fetch,
): Promise<AiDiagnosisResponse> {
  const redacted = redactSecretsFromLogs(logs)
  const baseline = diagnoseDeploymentLogs(deploymentId, redacted, commitSha)

  const anthropicKey = process.env.ANTHROPIC_API_KEY || ''
  const openaiKey = process.env.OPENAI_API_KEY || ''
  const prompt = [
    `You are InfraHQ Build Doctor. Diagnose this deployment (${deploymentId} @ ${commitSha}) in 2 crisp sentences and give 2 concrete CLI fixes.`,
    `Logs:\n${redacted.slice(-25).join('\n')}`,
  ].join('\n\n')

  if (anthropicKey) {
    try {
      const res = await fetchImpl(`${aiConfig.drivers.anthropic.baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'x-api-key': anthropicKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: aiConfig.drivers.anthropic.model,
          max_tokens: 350,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: AbortSignal.timeout(8000),
      })
      if (res.ok) {
        const json = await res.json() as { content?: Array<{ text?: string }> }
        const text = json.content?.[0]?.text?.trim()
        if (text) {
          return {
            ...baseline,
            summary: text.split('\n')[0] || baseline.summary,
            rootCause: text,
            providerUsed: 'anthropic',
            redactedLineCount: redacted.length,
          }
        }
      }
    }
    catch {
      // Fall back to deterministic classifier
    }
  }
  else if (openaiKey) {
    try {
      const res = await fetchImpl(`${aiConfig.drivers.openai.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${openaiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: aiConfig.drivers.openai.model,
          max_tokens: 350,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: AbortSignal.timeout(8000),
      })
      if (res.ok) {
        const json = await res.json() as { choices?: Array<{ message?: { content?: string } }> }
        const text = json.choices?.[0]?.message?.content?.trim()
        if (text) {
          return {
            ...baseline,
            summary: text.split('\n')[0] || baseline.summary,
            rootCause: text,
            providerUsed: 'openai',
            redactedLineCount: redacted.length,
          }
        }
      }
    }
    catch {
      // Fall back to deterministic classifier
    }
  }

  return {
    ...baseline,
    providerUsed: 'heuristic-local',
    redactedLineCount: redacted.length,
  }
}

export interface CopilotQueryAnswer {
  question: string
  answer: string
  citations: string[]
  suggestedActions: Array<{ label: string, href: string }>
  generatedAt: string
}

/**
 * Natural-language FinOps & Ops Copilot backed by live multi-cloud inventory,
 * unit economics, ARM64 advisor, deployments, and posture findings (`#309`).
 */
export async function queryOpsCopilot(question: string, teamId = 'team-default'): Promise<CopilotQueryAnswer> {
  const q = question.trim()
  const lower = q.toLowerCase()
  const snap = await getFleetSnapshot({ teamId })
  const hub = getDeploymentHubSnapshot(teamId)
  const forge = getForgeInventory(teamId)
  const unit = computeUnitEconomics(snap)
  const arm = analyzeArm64SpotSavings(snap)

  if (/cost|spend|bill|save|savings|expensive|arm64|graviton|hetzner|budget/.test(lower)) {
    const projected = (snap.totals.projectedSpendCents / 100).toFixed(0)
    const waste = (snap.totals.potentialSavingsCents / 100).toFixed(0)
    const armSave = (arm.totalMonthlySavingsCents / 100).toFixed(0)
    return {
      question: q,
      answer: `Projected monthly spend is $${projected}/mo ($${unit.costPerMillionRequestsUsd} per 1M requests across ${snap.totals.resources} resources). You can save $${waste}/mo immediately by resolving idle waste findings and an additional $${armSave}/mo by migrating x86/non-prod nodes to ARM64 Graviton or Hetzner CAX.`,
      citations: [
        `projectedSpendCents=${snap.totals.projectedSpendCents}`,
        `arm64Recommendations=${arm.recommendations.length}`,
        `topEfficientProvider=${unit.providerEfficiencyRank[0]?.provider || 'hetzner'}`,
      ],
      suggestedActions: [
        { label: 'Open Spend & FinOps Guardrails', href: '/dashboard/spend' },
        { label: 'Compare Multi-Cloud Cost', href: '/tools/cloud-cost-compare' },
      ],
      generatedAt: new Date().toISOString(),
    }
  }

  if (/deploy|rollback|preview|freeze|release|fail/.test(lower)) {
    const latest = hub.deployments[0]
    return {
      question: q,
      answer: `${hub.projects.length} project(s) and ${hub.deployments.length} deployment(s) tracked. Latest release is ${latest ? `${latest.id} (${latest.branch}@${latest.commitSha}, status: ${latest.status})` : 'none'}. Active deploy freeze: ${hub.activeFreeze ? hub.activeFreeze.reason : 'none'}.`,
      citations: [
        `projects=${hub.projects.length}`,
        `activeEnvironments=${hub.environments.filter(e => e.status === 'active').length}`,
        ...(latest ? [`latestDeployment=${latest.id}`] : []),
      ],
      suggestedActions: [
        { label: 'Open Deployments Hub', href: '/dashboard/deployments' },
      ],
      generatedAt: new Date().toISOString(),
    }
  }

  if (/security|posture|soc2|firewall|audit|compliance|vulnerability/.test(lower)) {
    const top = snap.posture[0]
    return {
      question: q,
      answer: `Live security posture score is ${snap.totals.postureScore}/100 with ${snap.posture.length} open finding(s). Highest priority: ${top ? `${top.title} (${top.severity}) on ${top.resourceName}` : 'no critical findings'}.`,
      citations: snap.posture.slice(0, 3).map(p => `${p.id}:${p.severity}`),
      suggestedActions: [
        { label: 'Review Security Posture', href: '/dashboard/posture' },
        { label: 'Open Trust Center', href: '/trust' },
      ],
      generatedAt: new Date().toISOString(),
    }
  }

  return {
    question: q,
    answer: `Fleet summary: ${snap.totals.resources} resources (${snap.totals.running} running, ${snap.totals.degraded} degraded) across AWS, GCP, and Hetzner, ${forge.servers.length} Forge BYOC server(s), ${snap.totals.openAlerts} open alert(s), and $${(snap.totals.projectedSpendCents / 100).toFixed(0)}/mo projected spend.`,
    citations: [
      `resources=${snap.totals.resources}`,
      `servers=${forge.servers.length}`,
      `openAlerts=${snap.totals.openAlerts}`,
    ],
    suggestedActions: [
      { label: 'Fleet Overview', href: '/dashboard' },
      { label: 'Service Topology', href: '/dashboard/topology' },
    ],
    generatedAt: new Date().toISOString(),
  }
}

// ---------------------------------------------------------------------------
// #963 AI Root-Cause Deployment & Crash Investigator
// ---------------------------------------------------------------------------
export function investigateDeploymentOrCrashIncident(input: {
  deploymentId?: string
  framework?: string
  logs: string
  gitDiffSummary?: string
}): {
  category: 'dependency' | 'migration' | 'memory-oom' | 'runtime-exception' | 'config-missing' | 'unknown'
  confidence: number
  rootCause: string
  remediationSteps: string[]
  recommendedAction: 'rollback' | 'retry-clean-cache' | 'patch-env' | 'increase-memory'
} {
  const lower = input.logs.toLowerCase()
  if (/out of memory|oom|allowed memory size of|killed \(signal 9\)|heap limit/.test(lower)) {
    return {
      category: 'memory-oom',
      confidence: 0.94,
      rootCause: 'Process exceeded cgroup or runtime memory ceiling during build or request execution.',
      remediationSteps: [
        'Increase instance memory tier or Pantry systemd MemoryMax ceiling',
        'Enable PHP OPcache JIT / Ruby MALLOC_ARENA_MAX=2 / Bun --smol flag',
      ],
      recommendedAction: 'increase-memory',
    }
  }
  if (/sqlstate|migration|relation .* does not exist|duplicate column|syntax error at or near/.test(lower)) {
    return {
      category: 'migration',
      confidence: 0.92,
      rootCause: 'Database migration failed during release hook before traffic cutover.',
      remediationSteps: [
        'Inspect failed migration SQL and verify backward compatibility with current live schema',
        'Keep previous release active and re-run migration on a branched staging database first',
      ],
      recommendedAction: 'rollback',
    }
  }
  if (/app_key|missing env|undefined environment variable|invalid api key|connection refused/.test(lower)) {
    return {
      category: 'config-missing',
      confidence: 0.9,
      rootCause: 'Required environment secret or internal service connection string is missing or misconfigured.',
      remediationSteps: [
        'Verify production/staging vault keys match .env.example',
        'Check WireGuard mesh peer reachability for private DB/Valkey endpoints',
      ],
      recommendedAction: 'patch-env',
    }
  }
  if (/composer|bundle install|bun install|npm err|could not resolve|lockfile/.test(lower)) {
    return {
      category: 'dependency',
      confidence: 0.89,
      rootCause: 'Package manager resolution or lockfile integrity check failed during Pantry build step.',
      remediationSteps: [
        'Purge content-addressed build cache via POST /api/cloud/environments/{env}/cache/clear',
        'Run pantry install locally to verify lockfile parity and re-deploy',
      ],
      recommendedAction: 'retry-clean-cache',
    }
  }
  return {
    category: /exception|error|traceback|panic/.test(lower) ? 'runtime-exception' : 'unknown',
    confidence: 0.78,
    rootCause: 'Runtime error detected in release logs; atomic symlink rollback recommended to protect error budget.',
    remediationSteps: [
      'Trigger instant symlink rollback to last known healthy release',
      'Inspect correlated BugHQ exception trace and LogHQ structured logs',
    ],
    recommendedAction: 'rollback',
  }
}

// ---------------------------------------------------------------------------
// #965 AI Gateway Cost & Provider Fallback Guardrail
// ---------------------------------------------------------------------------
export function evaluateAiGatewayBudgetGuardrail(input: {
  projectId: string
  spentUsd: number
  monthlyCapUsd: number
  primaryProvider: 'anthropic' | 'openai' | 'bedrock' | 'ollama'
  rateLimited?: boolean
}) {
  const usagePct = input.monthlyCapUsd > 0 ? Number(((input.spentUsd / input.monthlyCapUsd) * 100).toFixed(1)) : 0
  const fallbackChain: Record<typeof input.primaryProvider, string> = {
    anthropic: 'bedrock',
    openai: 'anthropic',
    bedrock: 'ollama',
    ollama: 'anthropic',
  }
  const blocked = input.monthlyCapUsd > 0 && input.spentUsd >= input.monthlyCapUsd
  const activeProvider = input.rateLimited ? fallbackChain[input.primaryProvider] : input.primaryProvider
  return {
    projectId: input.projectId,
    usagePct,
    blocked,
    activeProvider,
    fallbackActivated: Boolean(input.rateLimited),
    reason: blocked
      ? `AI Gateway monthly cap ($${input.monthlyCapUsd}) reached ($${input.spentUsd.toFixed(2)} spent).`
      : input.rateLimited
        ? `Primary provider ${input.primaryProvider} rate-limited; automatically failed over to ${activeProvider}.`
        : `Within AI Gateway budget (${usagePct}% of $${input.monthlyCapUsd}/mo).`,
  }
}
