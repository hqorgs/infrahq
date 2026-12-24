import { getDisplayCurrency, getPreferredTerminal, readCraftStorage, triggerHaptic, writeCraftStorage } from './desktop-sync'

export interface InfraWorkspaceProfile {
  id: string
  name: string
  url: string
  token?: string
  readKey?: string
  source: 'saved' | 'stacks' | 'local'
  localPath?: string
}

export interface NativeFleetResource {
  id: string
  externalId: string
  name: string
  provider: 'aws' | 'gcp' | 'hetzner' | 'cloudflare' | 'ssh'
  kind: string
  region: string
  city: string
  status: string
  cpuPct: number
  memPct: number
  monthlyCents: number
  ipv4?: string
  meshIp?: string
  instanceType?: string
  sshCommand?: string
}

export interface NativeDeploymentItem {
  id: string
  projectId: string
  branch: string
  commitSha: string
  commitMessage: string
  author: string
  status: string
  /** Recorded without a connected server: nothing was deployed. */
  simulated?: boolean
  immutableUrl: string
  previewUrl?: string
  canaryPct: number
  durationMs: number
  buildLogs: string[]
  createdAt: string
}

/** What a list says about a deployment. One that reached no server is never "live". */
export function shownStatus(deployment: Pick<NativeDeploymentItem, 'status' | 'simulated'>): string {
  return deployment.simulated ? 'simulated' : deployment.status
}

export interface NativeServerItem {
  id: string
  provider: string
  name: string
  region: string
  instanceType: string
  vcpus: number
  memoryGb: number
  ipv4: string
  proxyEngine: string
  hardened: boolean
  status: string
  monthlyCents: number
}

export interface NativeAlertItem {
  id: string
  title: string
  provider: string
  resourceName: string
  severity: string
  status: string
}

export interface NativePostureItem {
  id: string
  title: string
  provider: string
  severity: string
  remediation: string
  remediationCli?: string
  status?: string
  monthlySavingsCents?: number
}

export interface NativeApprovalItem {
  id: string
  projectId: string
  branch: string
  commitSha: string
  commitMessage: string
  requestedBy: string
  status: string
  createdAt: string
}

export interface NativeHqServiceItem {
  slug: string
  name: string
  role: string
  url: string
  connected: boolean
  deepLinkScheme?: string
}

export type PreferredEditor = 'cursor' | 'vscode' | 'zed' | 'antigravity'
export type FleetSortMode = 'recent' | 'cost' | 'cpu'
export type DeploySortMode = 'recent' | 'status' | 'duration'

export const DEFAULT_INFRAHQ_URL = 'https://infrahq.org'
const PROFILES_KEY = 'ihq.native.profiles.v1'
const EDITOR_KEY = 'ihq.native.preferred_editor'
const BIOMETRICS_KEY = 'ihq.native.biometrics_enabled'
const TELEMETRY_KEY = 'ihq.native.self_telemetry'

export function readEventText(ev: any): string {
  if (typeof ev === 'string')
    return ev
  if (ev && typeof ev.value === 'string')
    return ev.value
  if (ev && ev.target && typeof ev.target.value === 'string')
    return ev.target.value
  return ''
}

export function loadWorkspaceProfiles(): { profiles: InfraWorkspaceProfile[], activeId: string } {
  const raw = readCraftStorage(PROFILES_KEY)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { profiles?: InfraWorkspaceProfile[], activeId?: string }
      if (Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
        return {
          profiles: parsed.profiles,
          activeId: parsed.activeId || parsed.profiles[0]!.id,
        }
      }
    }
    catch {}
  }
  const defaultProfile: InfraWorkspaceProfile = {
    id: 'ws-default',
    name: 'InfraHQ Control Plane',
    url: DEFAULT_INFRAHQ_URL,
    source: 'local',
  }
  return { profiles: [defaultProfile], activeId: defaultProfile.id }
}

export function saveWorkspaceProfiles(profiles: InfraWorkspaceProfile[], activeId: string): void {
  writeCraftStorage(PROFILES_KEY, JSON.stringify({ profiles, activeId }))
}

export function activeProfile(): InfraWorkspaceProfile | null {
  const store = loadWorkspaceProfiles()
  return store.profiles.find(p => p.id === store.activeId) || store.profiles[0] || null
}

export function selectProfile(id: string): InfraWorkspaceProfile | null {
  const store = loadWorkspaceProfiles()
  const found = store.profiles.find(p => p.id === id)
  if (!found)
    return null
  saveWorkspaceProfiles(store.profiles, found.id)
  return found
}

export function removeProfile(id: string): InfraWorkspaceProfile | null {
  const store = loadWorkspaceProfiles()
  const remaining = store.profiles.filter(p => p.id !== id)
  const nextActive = remaining[0]?.id || ''
  saveWorkspaceProfiles(remaining, nextActive)
  return remaining[0] || null
}

export function upsertProfile(profile: InfraWorkspaceProfile): InfraWorkspaceProfile {
  const store = loadWorkspaceProfiles()
  const existingIdx = store.profiles.findIndex(p => p.id === profile.id || (p.url === profile.url && p.name === profile.name))
  const next = [...store.profiles]
  if (existingIdx >= 0)
    next[existingIdx] = profile
  else
    next.unshift(profile)
  saveWorkspaceProfiles(next, profile.id)
  return profile
}

export function maskInfraKey(key: string): string {
  const trimmed = (key || '').trim()
  if (!trimmed)
    return 'No API key'
  if (trimmed.length <= 10)
    return `${trimmed.slice(0, 3)}***`
  return `${trimmed.slice(0, 7)}...${trimmed.slice(-4)}`
}

export function getPreferredEditor(): PreferredEditor {
  const raw = readCraftStorage(EDITOR_KEY)
  if (raw === 'cursor' || raw === 'vscode' || raw === 'zed' || raw === 'antigravity')
    return raw
  return 'antigravity'
}

export function setPreferredEditor(ed: PreferredEditor): void {
  writeCraftStorage(EDITOR_KEY, ed)
}

export function getBiometricsEnabled(): boolean {
  const raw = readCraftStorage(BIOMETRICS_KEY)
  return raw !== 'false'
}

export function setBiometricsEnabled(enabled: boolean): void {
  writeCraftStorage(BIOMETRICS_KEY, enabled ? 'true' : 'false')
}

export function getSelfTelemetryEnabled(): boolean {
  const raw = readCraftStorage(TELEMETRY_KEY)
  return raw !== 'false'
}

export function setSelfTelemetryEnabled(enabled: boolean): void {
  writeCraftStorage(TELEMETRY_KEY, enabled ? 'true' : 'false')
}

export function normalizeBaseUrl(raw: string): string {
  const clean = (raw || DEFAULT_INFRAHQ_URL).trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(clean) ? clean : `https://${clean}`
}

export function buildProfileApiUrl(profile: Pick<InfraWorkspaceProfile, 'url'>, path: string): string {
  const base = normalizeBaseUrl(profile.url)
  const cleanPath = path.startsWith('/') ? path : `/${path}`
  return `${base}${cleanPath}`
}

export async function infraFetch(
  profile: Pick<InfraWorkspaceProfile, 'url' | 'token' | 'readKey'>,
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const url = buildProfileApiUrl(profile, path)
  const bearer = (profile.token || profile.readKey || '').trim()
  const headers = new Headers(init.headers || {})
  if (!headers.has('accept'))
    headers.set('accept', 'application/json')
  if (init.body && !headers.has('content-type'))
    headers.set('content-type', 'application/json')
  if (bearer && !headers.has('authorization'))
    headers.set('authorization', `Bearer ${bearer}`)
  return fetchImpl(url, { ...init, headers })
}

export interface NativeActionResult {
  ok: boolean
  /** What to tell the person who tapped. */
  message: string
  id?: string
}

type NativeProfile = Pick<InfraWorkspaceProfile, 'url' | 'token' | 'readKey'>

/** Sends a request and reads the answer. Never throws: a refusal and no answer both come back as an error to show. */
async function askInfra(profile: NativeProfile, path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<{ ok: boolean, error: string, body: any }> {
  try {
    const res = await infraFetch(profile, path, init, fetchImpl)
    const body = await res.json().catch(() => ({})) as any
    const ok = res.ok && body.ok !== false
    return { ok, error: ok ? '' : String(body.error || body.message || `InfraHQ answered with ${res.status}.`), body }
  }
  catch {
    return { ok: false, error: 'InfraHQ did not answer. Check your connection.', body: {} }
  }
}

/** The project a single tap can deploy: the only one there is. With more, a person has to choose. */
export async function findQuickDeployProject(profile: NativeProfile, fetchImpl: typeof fetch = fetch): Promise<{ id: string, name: string } | { error: string }> {
  const { ok, error, body } = await askInfra(profile, '/api/projects', {}, fetchImpl)
  if (!ok)
    return { error }
  const projects = (body.data || []) as Array<{ id: string, name: string }>
  if (projects.length !== 1)
    return { error: projects.length ? 'You have several projects. Choose one under Deploys in the dashboard.' : 'Add a project in the dashboard first.' }
  return { id: projects[0]!.id, name: projects[0]!.name }
}

const actionResult = (record: any, done: string): NativeActionResult => ({
  ok: true,
  id: record?.id,
  message: record?.simulated ? 'Recorded only: no connected server runs this project.' : done,
})

export async function quickDeploy(profile: NativeProfile, project: { id: string, name: string }, commitMessage: string, fetchImpl: typeof fetch = fetch): Promise<NativeActionResult> {
  const { ok, error, body } = await askInfra(profile, '/api/deployments', { method: 'POST', body: JSON.stringify({ projectId: project.id, commitMessage }) }, fetchImpl)
  return ok ? actionResult(body.deployment, `Deploying ${project.name}`) : { ok: false, message: error }
}

export async function rollBackTo(profile: NativeProfile, deployment: { id: string, commitSha: string }, reason: string, fetchImpl: typeof fetch = fetch): Promise<NativeActionResult> {
  const { ok, error, body } = await askInfra(profile, `/api/deployments/${encodeURIComponent(deployment.id)}/rollback`, { method: 'POST', body: JSON.stringify({ reason }) }, fetchImpl)
  return ok ? actionResult(body.rollback, `Going back to ${deployment.commitSha}`) : { ok: false, message: error }
}

export async function verifyAndSaveWorkspace(
  hostUrl: string,
  workspaceName: string,
  apiKey: string,
  readKey = '',
  fetchImpl: typeof fetch = fetch,
): Promise<{ profile: InfraWorkspaceProfile }> {
  const normalizedUrl = normalizeBaseUrl(hostUrl)
  const trimmedKey = apiKey.trim()
  const trimmedRead = readKey.trim()
  const candidate: InfraWorkspaceProfile = {
    id: `ws-${Date.now().toString(36)}`,
    name: workspaceName.trim() || new URL(normalizedUrl).hostname,
    url: normalizedUrl,
    token: trimmedKey || undefined,
    readKey: trimmedRead || undefined,
    source: 'saved',
  }
  const res = await infraFetch(candidate, '/api/overview', { method: 'GET' }, fetchImpl)
  if (!res.ok) {
    throw new Error(`Could not connect to ${normalizedUrl} (HTTP ${res.status})`)
  }
  upsertProfile(candidate)
  return { profile: candidate }
}

export async function startBrowserConnect(
  hostUrl: string,
  appLabel = 'InfraHQ Mobile',
  fetchImpl: typeof fetch = fetch,
): Promise<{ host: string, code: string, confirmCode: string, approveUrl: string }> {
  const host = normalizeBaseUrl(hostUrl)
  const res = await fetchImpl(`${host}/api/cli/connect`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ app: appLabel }),
  })
  if (!res.ok)
    throw new Error(`Browser connect handshake failed (HTTP ${res.status})`)
  const data = await res.json() as { code: string, confirmCode: string, approveUrl: string }
  return { host, code: data.code, confirmCode: data.confirmCode, approveUrl: data.approveUrl }
}

export async function pollBrowserConnect(
  session: { host: string, code: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: 'pending' | 'approved' | 'expired', profile?: InfraWorkspaceProfile }> {
  const res = await fetchImpl(`${normalizeBaseUrl(session.host)}/api/cli/connect/${encodeURIComponent(session.code)}`)
  if (res.status === 410)
    return { status: 'expired' }
  if (!res.ok)
    return { status: 'pending' }
  const data = await res.json() as { status: string, project?: string, key?: string, readKey?: string }
  if (data.status === 'approved') {
    const saved = upsertProfile({
      id: `ws-${Date.now().toString(36)}`,
      name: data.project || 'InfraHQ Workspace',
      url: normalizeBaseUrl(session.host),
      token: data.key || undefined,
      readKey: data.readKey || undefined,
      source: 'saved',
    })
    return { status: 'approved', profile: saved }
  }
  return { status: 'pending' }
}

export function formatMoney(usdCents: number): string {
  const c = getDisplayCurrency()
  const rate = c === 'EUR' ? 0.92 : c === 'GBP' ? 0.79 : 1
  const sym = c === 'EUR' ? '€' : c === 'GBP' ? '£' : '$'
  return `${sym}${Math.round((usdCents / 100) * rate).toLocaleString()}/mo`
}

export function formatMoneyShort(usdCents: number): string {
  const c = getDisplayCurrency()
  const rate = c === 'EUR' ? 0.92 : c === 'GBP' ? 0.79 : 1
  const sym = c === 'EUR' ? '€' : c === 'GBP' ? '£' : '$'
  return `${sym}${Math.round((usdCents / 100) * rate).toLocaleString()}`
}

export function formatCount(n: number): string {
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000)
    return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

export function formatRelativeTime(iso?: string): string {
  if (!iso)
    return 'just now'
  const deltaSec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  if (deltaSec < 60)
    return `${deltaSec}s ago`
  if (deltaSec < 3600)
    return `${Math.round(deltaSec / 60)}m ago`
  if (deltaSec < 86_400)
    return `${Math.round(deltaSec / 3600)}h ago`
  return `${Math.round(deltaSec / 86_400)}d ago`
}

export function buildFleetDigestMarkdown(input: {
  workspaceName: string
  postureScore: number
  resources: NativeFleetResource[]
  alerts: NativeAlertItem[]
}): string {
  const openAlerts = input.alerts.filter(a => a.status !== 'resolved')
  const lines = [
    `# InfraHQ Fleet Digest (${input.workspaceName})`,
    `- Posture Score: ${input.postureScore}/100`,
    `- Resources: ${input.resources.length} | Open Alerts: ${openAlerts.length}`,
    '',
    '## Active Alerts',
    ...(openAlerts.length ? openAlerts.map(a => `- [${a.severity.toUpperCase()}] ${a.title} (${a.provider.toUpperCase()} / ${a.resourceName})`) : ['- None']),
    '',
    '## Top Resources',
    ...input.resources.slice(0, 8).map(r => `- ${r.name} (${r.provider.toUpperCase()} ${r.region}) - CPU ${r.cpuPct}% - ${formatMoney(r.monthlyCents)}`),
  ]
  return lines.join('\n')
}

export function buildDeploysDigestMarkdown(workspaceName: string, deploys: NativeDeploymentItem[]): string {
  return [
    `# InfraHQ Deployments Digest (${workspaceName})`,
    ...deploys.slice(0, 10).map(d => `- [${shownStatus(d).toUpperCase()}] ${d.branch} @ ${d.commitSha} - ${d.commitMessage} (${d.durationMs}ms)`),
  ].join('\n')
}

export interface ParsedInfraDeepLink {
  tab: '/' | '/deployments' | '/ops' | '/spend' | '/settings'
  targetId?: string
  action?: string
}

export function parseInfraDeepLink(rawUrl: string): ParsedInfraDeepLink | null {
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== 'infrahq:')
      return null
    const host = u.hostname.toLowerCase()
    const seg = u.pathname.replace(/^\/+/, '').split('/')[0] || undefined
    const action = u.searchParams.get('action') || undefined
    if (host === 'deploy' || host === 'deployments')
      return { tab: '/deployments', targetId: seg, action }
    if (host === 'approve' || host === 'ops' || host === 'hq')
      return { tab: '/ops', targetId: seg, action }
    if (host === 'spend' || host === 'finops')
      return { tab: '/spend', targetId: seg, action }
    if (host === 'settings' || host === 'connect')
      return { tab: '/settings', targetId: seg, action }
    return { tab: '/', targetId: seg, action }
  }
  catch {
    return null
  }
}

export function connectCommandFor(r: Pick<NativeFleetResource, 'provider' | 'externalId' | 'id' | 'region' | 'name' | 'ipv4' | 'sshCommand'>): string {
  if (r.sshCommand)
    return r.sshCommand
  if (r.provider === 'aws')
    return `aws ssm start-session --target ${r.externalId || r.id} --region ${r.region}`
  if (r.provider === 'gcp')
    return `gcloud compute ssh ${r.name} --zone=${r.region}-a`
  return `ssh root@${r.ipv4 || r.name}`
}

export function getDesktopToken(): string {
  return readCraftStorage('ihq.desktop.token') || ''
}

export async function verifyBiometricAction(reason: string): Promise<boolean> {
  if (!getBiometricsEnabled())
    return true
  const craft = (globalThis as any).craft
  if (craft?.biometrics && typeof craft.biometrics.verify === 'function') {
    try {
      return Boolean(await craft.biometrics.verify(reason))
    }
    catch {
      return false
    }
  }
  return true
}

export async function updateMenuBarTrayBadge(openAlerts: number, degradedNodes: number): Promise<void> {
  const craft = (globalThis as any).craft
  const tone = degradedNodes > 0 ? 'danger' : openAlerts > 0 ? 'warning' : 'success'
  if (craft?.tray && typeof craft.tray.setBadge === 'function') {
    try {
      await craft.tray.setBadge({ count: openAlerts + degradedNodes, tone })
    }
    catch {}
  }
}

export async function reportNativeUsageEvent(
  profile: InfraWorkspaceProfile | null,
  event: string,
  meta: Record<string, unknown> = {},
): Promise<void> {
  if (!profile || !getSelfTelemetryEnabled())
    return
  try {
    await infraFetch(profile, '/api/self/telemetry', {
      method: 'POST',
      body: JSON.stringify({ event, source: 'native-mobile', meta }),
    })
  }
  catch {
    // non-blocking telemetry
  }
}

export async function registerNativePushDevice(baseUrl: string, token: string, platform: 'ios' | 'android' | 'macos', bearer?: string): Promise<boolean> {
  try {
    const res = await fetch(`${normalizeBaseUrl(baseUrl)}/api/devices/push-token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({ token, platform }),
    })
    return res.ok
  }
  catch {
    return false
  }
}

export async function launchSafeTerminal(r: NativeFleetResource): Promise<{ ok: boolean, error?: string, launched?: string }> {
  const target = r.provider === 'aws' ? (r.externalId || r.id) : r.provider === 'gcp' ? r.name : (r.ipv4 || r.name)
  const desktopToken = getDesktopToken()
  const res = await fetch('/api/desktop/open-ssh', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(desktopToken ? { 'x-infrahq-desktop-token': desktopToken } : {}),
    },
    body: JSON.stringify({
      provider: r.provider === 'cloudflare' ? 'ssh' : r.provider,
      target,
      region: r.region,
      user: 'root',
      terminal: getPreferredTerminal(),
    }),
  })
  return res.json() as Promise<{ ok: boolean, error?: string, launched?: string }>
}

export function buildAiRemediationPrompt(p: NativePostureItem): string {
  return [
    `Fix InfraHQ security finding ${p.id} (${p.severity.toUpperCase()} on ${p.provider.toUpperCase()}):`,
    p.title,
    `Recommended remediation: ${p.remediation}`,
    p.remediationCli ? `Reference CLI: ${p.remediationCli}` : '',
  ].filter(Boolean).join('\n')
}

export type MobileThemeMode = 'system' | 'warm-dark' | 'oled-black'

export interface QueuedOfflineMutation {
  id: string
  path: string
  method: 'POST' | 'PUT' | 'DELETE'
  body: Record<string, unknown>
  idempotencyKey: string
  queuedAt: string
}

const OFFLINE_QUEUE_KEY = 'ihq.mobile.offline_queue.v1'
const THEME_MODE_KEY = 'ihq.mobile.theme_mode'
const LOCK_TIMEOUT_KEY = 'ihq.mobile.lock_timeout_min'

export function getMobileThemeMode(): MobileThemeMode {
  const v = readCraftStorage(THEME_MODE_KEY)
  if (v === 'warm-dark' || v === 'oled-black')
    return v
  return 'system'
}

export function setMobileThemeMode(mode: MobileThemeMode): void {
  writeCraftStorage(THEME_MODE_KEY, mode)
}

export function getLockTimeoutMinutes(): number {
  const n = Number(readCraftStorage(LOCK_TIMEOUT_KEY) || '5')
  return Number.isFinite(n) && n >= 0 ? n : 5
}

export function setLockTimeoutMinutes(minutes: number): void {
  writeCraftStorage(LOCK_TIMEOUT_KEY, String(Math.max(0, Math.round(minutes))))
}

export function listOfflineMutations(): QueuedOfflineMutation[] {
  const raw = readCraftStorage(OFFLINE_QUEUE_KEY)
  if (!raw)
    return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  }
  catch {
    return []
  }
}

export function enqueueOfflineMutation(input: {
  path: string
  method?: 'POST' | 'PUT' | 'DELETE'
  body: Record<string, unknown>
}): QueuedOfflineMutation {
  const item: QueuedOfflineMutation = {
    id: `mut-${Date.now().toString(36)}`,
    path: input.path,
    method: input.method || 'POST',
    body: input.body,
    idempotencyKey: `idem-mobile-${Date.now().toString(36)}-${Math.floor(performance.now() * 1000)}`,
    queuedAt: new Date().toISOString(),
  }
  const next = [...listOfflineMutations(), item].slice(-50)
  writeCraftStorage(OFFLINE_QUEUE_KEY, JSON.stringify(next))
  return item
}

export async function flushOfflineMutations(
  profile: InfraWorkspaceProfile,
  fetchImpl: typeof fetch = fetch,
): Promise<{ flushed: number, remaining: number }> {
  const queue = listOfflineMutations()
  if (!queue.length)
    return { flushed: 0, remaining: 0 }
  const remaining: QueuedOfflineMutation[] = []
  let flushed = 0
  for (const item of queue) {
    try {
      const res = await infraFetch(profile, item.path, {
        method: item.method,
        headers: { 'idempotency-key': item.idempotencyKey },
        body: JSON.stringify(item.body),
      }, fetchImpl)
      if (res.ok)
        flushed++
      else
        remaining.push(item)
    }
    catch {
      remaining.push(item)
    }
  }
  writeCraftStorage(OFFLINE_QUEUE_KEY, JSON.stringify(remaining))
  return { flushed, remaining: remaining.length }
}

export async function updateMobileTabBadges(pendingApprovals: number, criticalAlerts: number): Promise<void> {
  const craft = (globalThis as any).craft
  if (craft?.tabs && typeof craft.tabs.setBadge === 'function') {
    try {
      await craft.tabs.setBadge('/deployments', pendingApprovals > 0 ? String(pendingApprovals) : '')
      await craft.tabs.setBadge('/ops', criticalAlerts > 0 ? String(criticalAlerts) : '')
    }
    catch {}
  }
}

export { triggerHaptic }
