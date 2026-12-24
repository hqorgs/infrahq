/** What the extension asks InfraHQ for. Kept free of the editor, so that it can be tested alone. */
export interface Project { id: string, slug: string, name: string }
export interface Deployment { id: string, projectId: string, status: string, branch: string, createdAt: string }
export interface Server { name: string, ip_address: string | null }

export class InfraClient {
  private readonly base: string

  constructor(url: string, private readonly token: string) {
    const parsed = new URL(url)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local))
      throw new Error('The InfraHQ address has to start with https://, since the token is sent to it.')
    this.base = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
  }

  private async request<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.base}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'authorization': `Bearer ${this.token}`, 'accept': 'application/json', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      // A redirect would carry the token to wherever it leads.
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    const answer = await response.json().catch(() => null) as { error?: string, message?: string } | null
    if (!response.ok || !answer)
      throw new Error(answer?.error || answer?.message || `InfraHQ answered with status ${response.status}.`)
    return answer as T
  }

  async project(slug: string): Promise<Project> {
    const { data } = await this.request<{ data: Project[] }>('/projects')
    const project = data.find(p => p.slug === slug || p.id === slug)
    if (!project)
      throw new Error(`There is no project "${slug}" in this workspace.`)
    return project
  }

  async lastDeployment(projectId: string): Promise<Deployment | null> {
    const { data } = await this.request<{ data: Deployment[] }>(`/deployments?projectId=${encodeURIComponent(projectId)}`)
    return data.filter(d => d.projectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
  }

  async deploy(projectId: string, branch?: string): Promise<Deployment> {
    return (await this.request<{ deployment: Deployment }>('/deployments', { projectId, branch })).deployment
  }

  async servers(): Promise<Server[]> {
    return (await this.request<{ servers: Server[] }>('/forge/v1/servers')).servers
  }
}

/** The command for the terminal. The address comes from a server, so nothing but an address may pass. */
export function sshCommand(address: string | null, user = 'forge'): string {
  if (!address || !/^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:]{3,39})$/i.test(address))
    throw new Error('This server has no address yet.')
  return `ssh ${user}@${address}`
}

export function statusText(deployment: Deployment | null): string {
  if (!deployment)
    return '$(cloud) InfraHQ: no deployments'
  const icon = deployment.status === 'live' ? 'check' : ['failed', 'cancelled'].includes(deployment.status) ? 'error' : 'sync'
  return `$(${icon}) InfraHQ: ${deployment.status.replaceAll('_', ' ')}`
}
