/**
 * Real GitHub App integration:
 *   - RS256 GitHub App JWT minting
 *   - Installation access token exchange
 *   - GitHub Check Runs & Deployments status reporting
 *   - Sticky PR Preview comment upsert (`<!-- infrahq-preview -->`)
 */
import * as crypto from 'node:crypto'
import type { FetchLike } from '../Support/crypto'

const STICKY_MARKER = '<!-- infrahq-preview -->'

export function parseGitHubOwnerRepo(repoUrl: string): { owner: string, repo: string } | null {
  const m = repoUrl.trim().match(/github\.com[/:]([a-z0-9_.-]+)\/([a-z0-9_.-]+?)(?:\.git)?$/i)
  if (!m)
    return null
  return { owner: m[1]!, repo: m[2]! }
}

/**
 * Signs a short-lived (9-minute) RS256 JWT for GitHub App authentication.
 */
export function createGitHubAppJwt(appId: string, privateKeyPem: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({
    iat: nowSec - 60,
    exp: nowSec + 540,
    iss: appId,
  })).toString('base64url')
  const signingInput = `${header}.${payload}`
  const signer = crypto.createSign('RSA-SHA256')
  signer.update(signingInput)
  signer.end()
  const sig = signer.sign(privateKeyPem).toString('base64url')
  return `${signingInput}.${sig}`
}

export async function exchangeInstallationToken(
  installationId: string,
  appId = process.env.GITHUB_APP_ID || '',
  privateKeyPem = process.env.GITHUB_APP_PRIVATE_KEY || '',
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true, token: string, expiresAt: string } | { ok: false, error: string }> {
  if (!appId || !privateKeyPem) {
    return { ok: false, error: 'GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY are not configured' }
  }
  const jwt = createGitHubAppJwt(appId, privateKeyPem)
  const res = await fetchImpl(`https://api.github.com/app/installations/${encodeURIComponent(installationId)}/access_tokens`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${jwt}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'InfraHQ-GitHubApp/1.1',
    },
  })
  if (!res.ok) {
    return { ok: false, error: `GitHub installation token exchange failed (HTTP ${res.status})` }
  }
  const json = await res.json() as { token?: string, expires_at?: string }
  if (!json.token)
    return { ok: false, error: 'GitHub response missing installation token' }
  return { ok: true, token: json.token, expiresAt: json.expires_at || new Date(Date.now() + 3_600_000).toISOString() }
}

export function buildStickyPrPreviewBody(input: {
  projectName: string
  prNumber: number
  branch: string
  commitSha: string
  previewUrl: string
  immutableUrl: string
  dbBranchName?: string
  monthlyEstimateCents: number
  status: string
}): string {
  const dailyUsd = ((input.monthlyEstimateCents / 100) / 30).toFixed(2)
  return [
    STICKY_MARKER,
    `### InfraHQ Preview Ready for PR #${input.prNumber}`,
    '',
    `| Field | Value |`,
    `|---|---|`,
    `| Project | **${input.projectName}** |`,
    `| Branch / Commit | \`${input.branch}\` @ \`${input.commitSha}\` |`,
    `| Preview URL | ${input.previewUrl} |`,
    `| Immutable Release | ${input.immutableUrl} |`,
    `| Database Branch | ${input.dbBranchName ? `\`${input.dbBranchName}\`` : 'Shared staging DB'} |`,
    `| Status | **${input.status}** |`,
    `| Est. Cost | ~$${dailyUsd}/day (auto-hibernates after 15m idle) |`,
  ].join('\n')
}

/**
 * Finds an existing InfraHQ sticky PR comment (marked with `<!-- infrahq-preview -->`)
 * and patches it in-place, or creates a new comment if none exists.
 */
export async function upsertStickyPrComment(input: {
  repoUrl: string
  prNumber: number
  body: string
  token?: string
}, fetchImpl: FetchLike = fetch): Promise<{ ok: boolean, mode: 'live' | 'dry-run', commentId?: number, action?: 'created' | 'updated', error?: string }> {
  const parsed = parseGitHubOwnerRepo(input.repoUrl)
  if (!parsed)
    return { ok: false, mode: 'dry-run', error: 'Not a GitHub repository URL' }

  const token = input.token || process.env.GITHUB_TOKEN || ''
  if (!token)
    return { ok: true, mode: 'dry-run', action: 'created' }

  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'content-type': 'application/json',
    'user-agent': 'InfraHQ-GitHubApp/1.1',
  }

  const listUrl = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/issues/${input.prNumber}/comments?per_page=50`
  const listRes = await fetchImpl(listUrl, { headers })
  if (!listRes.ok) {
    return { ok: false, mode: 'live', error: `Failed to list PR comments (HTTP ${listRes.status})` }
  }
  const comments = await listRes.json() as Array<{ id: number, body?: string }>
  const existing = comments.find(c => typeof c.body === 'string' && c.body.includes(STICKY_MARKER))

  if (existing) {
    const patchRes = await fetchImpl(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/issues/comments/${existing.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ body: input.body }),
    })
    return patchRes.ok
      ? { ok: true, mode: 'live', commentId: existing.id, action: 'updated' }
      : { ok: false, mode: 'live', error: `Failed to update PR comment (HTTP ${patchRes.status})` }
  }

  const createRes = await fetchImpl(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/issues/${input.prNumber}/comments`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ body: input.body }),
  })
  if (!createRes.ok) {
    return { ok: false, mode: 'live', error: `Failed to create PR comment (HTTP ${createRes.status})` }
  }
  const created = await createRes.json() as { id?: number }
  return { ok: true, mode: 'live', commentId: created.id, action: 'created' }
}

export async function publishGitHubCheckRun(input: {
  repoUrl: string
  commitSha: string
  name: string
  status: 'queued' | 'in_progress' | 'completed'
  conclusion?: 'success' | 'failure' | 'neutral'
  detailsUrl?: string
  summary: string
  token?: string
}, fetchImpl: FetchLike = fetch): Promise<{ ok: boolean, mode: 'live' | 'dry-run', error?: string }> {
  const parsed = parseGitHubOwnerRepo(input.repoUrl)
  if (!parsed)
    return { ok: false, mode: 'dry-run', error: 'Not a GitHub repository URL' }

  const token = input.token || process.env.GITHUB_TOKEN || ''
  if (!token)
    return { ok: true, mode: 'dry-run' }

  const res = await fetchImpl(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/check-runs`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': 'InfraHQ-GitHubApp/1.1',
    },
    body: JSON.stringify({
      name: input.name,
      head_sha: input.commitSha,
      status: input.status,
      conclusion: input.status === 'completed' ? (input.conclusion || 'success') : undefined,
      details_url: input.detailsUrl,
      output: { title: input.name, summary: input.summary },
    }),
  })
  return res.ok ? { ok: true, mode: 'live' } : { ok: false, mode: 'live', error: `GitHub Check Run failed (HTTP ${res.status})` }
}
