/**
 * The status page a project can show to anyone.
 *
 * A project has none until someone turns it on, because the page names its
 * environments and releases. It says what InfraHQ knows and no more: whether
 * each environment is switched on and how its last deployment ended. There is
 * no uptime figure, because nothing measures one.
 */
import type { AuthContext } from '../Support/team-permissions'
import { getProject, listDeployments, listEnvironments, listProjectsOfEveryTeam, recordAuditLog, setProjectStatusPage } from '../Support/state-store'

type ComponentStatus = 'operational' | 'degraded' | 'paused'

export interface PublicStatus {
  slug: string
  name: string
  overallStatus: 'operational' | 'degraded'
  updatedAt: string
  components: Array<{ name: string, url: string, status: ComponentStatus }>
  recentReleases: Array<{ commitSha: string, branch: string, status: string, simulated: boolean, createdAt: string }>
}

export function publicStatusPage(slug: string): PublicStatus | null {
  const project = listProjectsOfEveryTeam().find(p => p.statusPage && p.slug === slug)
  if (!project)
    return null
  // Previews are where unreleased work is, so they stay private.
  const environments = listEnvironments(project.teamId, project.id).filter(e => e.kind !== 'preview')
  const shown = new Set(environments.map(e => e.id))
  const deployments = listDeployments(project.teamId, project.id, 100).filter(d => shown.has(d.environmentId))
  const components = environments.map((env) => {
    const last = deployments.find(d => d.environmentId === env.id)
    const status: ComponentStatus = env.status !== 'active' ? 'paused' : last?.status === 'failed' ? 'degraded' : 'operational'
    return { name: env.name, url: env.customDomain ? `https://${env.customDomain}` : env.vanityUrl, status }
  })
  return {
    slug: project.slug,
    name: project.name,
    overallStatus: components.some(c => c.status === 'degraded') ? 'degraded' : 'operational',
    updatedAt: new Date().toISOString(),
    components,
    recentReleases: deployments.slice(0, 5).map(d => ({ commitSha: d.commitSha, branch: d.branch, status: d.status, simulated: Boolean(d.simulated), createdAt: d.createdAt })),
  }
}

export function setPublicStatusPage(projectId: string, enabled: boolean, ctx: AuthContext): { ok: true, path: string | null } | { ok: false, status: number, error: string } {
  const project = getProject(projectId, ctx.teamId)
  if (!project)
    return { ok: false, status: 404, error: 'Project not found' }
  if (enabled && listProjectsOfEveryTeam().some(p => p.statusPage && p.slug === project.slug && p.id !== project.id))
    return { ok: false, status: 409, error: `The address /status/${project.slug} is already taken by another project.` }
  setProjectStatusPage(project.id, enabled, ctx.teamId)
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action: enabled ? 'project.status_page_opened' : 'project.status_page_closed', targetType: 'project', targetId: project.id, metadata: {} })
  return { ok: true, path: enabled ? `/status/${project.slug}` : null }
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => HTML_ESCAPES[char]!)
}

export function renderStatusPage(data: PublicStatus): string {
  const rows = data.components
    .map(c => `<p><strong>${escapeHtml(c.name)}</strong> <span class="muted">${escapeHtml(c.url)}</span> <span class="${c.status}">${c.status}</span></p>`)
    .join('')
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(data.name)} status</title>`,
    '<style>body{font-family:system-ui,sans-serif;background:#0f0e0d;color:#f5f2ed;max-width:760px;margin:48px auto;padding:0 20px}h1{margin:0 0 8px}.card{background:#1b1814;border:1px solid #2e2822;border-radius:12px;padding:18px;margin-bottom:16px}.operational{color:#34d399}.degraded{color:#f87171}.muted,.paused{color:#a8a29e}</style></head><body>',
    `<main><div class="card"><h1>${escapeHtml(data.name)}</h1><p class="${data.overallStatus}">${data.overallStatus}</p><p class="muted">Updated ${data.updatedAt}</p></div>`,
    `<div class="card"><h2>Environments</h2>${rows || '<p class="muted">None yet.</p>'}</div></main>`,
    '</body></html>',
  ].join('')
}
