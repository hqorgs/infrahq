/**
 * Craft native desktop bridge for InfraHQ (matches bughq/resources/native/desktop-sync.ts).
 */

export interface NativeMenuItem {
  id?: string
  label?: string
  shortcut?: string
  icon?: string
  separator?: boolean
  disabled?: boolean
  checked?: boolean
}

export interface NativeMenuDefinition {
  label: string
  items: NativeMenuItem[]
}

export interface DesktopUpdateStatus {
  currentVersion: string
  state: 'unavailable' | 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'installing' | 'installed' | 'error'
  selfUpdating: boolean
  reason?: string
  version?: string
  lastCheckedAt?: string
}

const REFRESH_KEY = 'ihq.native.refreshIntervalSec.v1'
const TERMINAL_KEY = 'ihq.native.preferredTerminal.v1'
const CURRENCY_KEY = 'ihq.native.currency.v1'

function craftHandle(): any {
  return (globalThis as Record<string, any>).craft ?? null
}

function nativeBridge(): Record<string, any> | null {
  return (globalThis as Record<string, any>).__stxNativeBridge ?? null
}

export function readCraftStorage(key: string): string | null {
  try {
    const craft = craftHandle()
    if (typeof craft?.storage?.getSync === 'function') {
      const val = craft.storage.getSync(key)
      if (typeof val === 'string' && val.length > 0)
        return val
      if (val && typeof val === 'object')
        return JSON.stringify(val)
    }
    if (typeof localStorage !== 'undefined')
      return localStorage.getItem(key)
  }
  catch {}
  return null
}

export function writeCraftStorage(key: string, value: string): void {
  try {
    const craft = craftHandle()
    if (typeof craft?.storage?.setSync === 'function')
      craft.storage.setSync(key, value)
    if (typeof localStorage !== 'undefined')
      localStorage.setItem(key, value)
  }
  catch {}
}

export function getAppVersionLabel(): string {
  const bridge = nativeBridge()
  const ver = String(bridge?.appVersion ?? '').trim()
  const build = String(bridge?.appBuild ?? '').trim()
  return ver && build ? `${ver} (${build})` : (ver || '1.0.0-rc.4')
}

export function getInitialWindowParam(key: string): string {
  try {
    const params = (globalThis as Record<string, any>).__stxNativeParams
    if (params && typeof params === 'object' && params[key] != null)
      return String(params[key])
  }
  catch {}
  return ''
}

export function getRefreshIntervalSec(): number {
  const raw = readCraftStorage(REFRESH_KEY)
  const parsed = raw == null ? 60 : Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 60
}

export function setRefreshIntervalSec(sec: number): void {
  writeCraftStorage(REFRESH_KEY, String(Math.max(0, Math.round(sec))))
}

export function getPreferredTerminal(): 'terminal' | 'iterm' | 'ghostty' | 'warp' | 'rex' {
  const raw = readCraftStorage(TERMINAL_KEY)
  if (raw === 'iterm' || raw === 'ghostty' || raw === 'warp' || raw === 'rex')
    return raw
  return 'terminal'
}

export function setPreferredTerminal(term: 'terminal' | 'iterm' | 'ghostty' | 'warp' | 'rex'): void {
  writeCraftStorage(TERMINAL_KEY, term)
  notifyOtherWindows({ type: 'ihq:sync', reason: 'terminal', terminal: term })
}

export function getDisplayCurrency(): 'USD' | 'EUR' | 'GBP' {
  const raw = readCraftStorage(CURRENCY_KEY)
  if (raw === 'EUR' || raw === 'GBP')
    return raw
  return 'USD'
}

export function setDisplayCurrency(currency: 'USD' | 'EUR' | 'GBP'): void {
  writeCraftStorage(CURRENCY_KEY, currency)
  notifyOtherWindows({ type: 'ihq:sync', reason: 'currency', currency })
}

export function notifyOtherWindows(payload: Record<string, unknown>): void {
  try {
    const post = craftHandle()?.desktop?.post
    if (typeof post === 'function')
      void post(payload)
  }
  catch {}
}

export function openNativeSettingsWindow(pane?: string): boolean {
  try {
    const desktop = craftHandle()?.desktop
    if (typeof desktop?.openWindow === 'function') {
      void desktop.openWindow({
        name: 'settings',
        route: 'Settings',
        title: 'InfraHQ Settings',
        titlebarStyle: 'transparent',
        trafficLights: [18, 18],
        width: 900,
        height: 540,
        minWidth: 800,
        minHeight: 460,
        ...(pane ? { params: { pane } } : {}),
      })
      if (pane)
        notifyOtherWindows({ type: 'ihq:settings-pane', pane })
      return true
    }
  }
  catch {}
  return false
}

export function setNativeAppMenus(menus: NativeMenuDefinition[]): void {
  try {
    const fn = craftHandle()?.desktop?.setMenus
    if (typeof fn === 'function')
      void fn(menus)
  }
  catch {}
}

export function onDesktopCommand(handler: (id: string) => void): () => void {
  try {
    const register = craftHandle()?.desktop?.onCommand
    if (typeof register === 'function') {
      const stop = register(handler)
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}

export function onDesktopMessage(handler: (message: Record<string, any>, from: string) => void): () => void {
  try {
    const register = craftHandle()?.desktop?.onMessage
    if (typeof register === 'function') {
      const stop = register((msg: unknown, from: string) => {
        if (msg && typeof msg === 'object')
          handler(msg as Record<string, any>, from || '')
      })
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}

export function openExternalUrl(url: string): void {
  if (!url)
    return
  try {
    const open = craftHandle()?.desktop?.openExternal || craftHandle()?.openExternal
    if (typeof open === 'function') {
      void open(url)
      return
    }
    if (typeof window !== 'undefined')
      window.open(url, '_blank', 'noopener')
  }
  catch {}
}

export async function copyToClipboard(text: string): Promise<boolean> {
  const value = String(text ?? '')
  if (!value)
    return false
  try {
    const clip = craftHandle()?.clipboard
    if (typeof clip?.write === 'function') {
      await clip.write(value)
      return true
    }
    if (typeof clip?.writeText === 'function') {
      await clip.writeText(value)
      return true
    }
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(value)
      return true
    }
  }
  catch {}
  return false
}

export function triggerHaptic(style: 'selection' | 'success' | 'error' = 'selection'): void {
  try {
    const haptics = craftHandle()?.haptics
    if (typeof haptics?.impact === 'function')
      void haptics.impact(style)
  }
  catch {}
}

export async function getLaunchAtLogin(): Promise<boolean> {
  try {
    const fn = craftHandle()?.desktop?.getLaunchAtLogin
    if (typeof fn === 'function') {
      const res = await fn()
      return Boolean(res === true || res?.enabled === true)
    }
  }
  catch {}
  return false
}

export async function setLaunchAtLogin(enabled: boolean): Promise<boolean> {
  try {
    const fn = craftHandle()?.desktop?.setLaunchAtLogin
    if (typeof fn === 'function') {
      const res = await fn(enabled)
      return Boolean(res === true || res?.enabled === true)
    }
  }
  catch {}
  return false
}

export async function getDesktopUpdateStatus(): Promise<DesktopUpdateStatus> {
  const currentVersion = getAppVersionLabel()
  try {
    const updater = craftHandle()?.updater
    if (typeof updater?.status === 'function') {
      const st = await updater.status()
      if (st && typeof st.state === 'string')
        return st as DesktopUpdateStatus
    }
  }
  catch {}
  return {
    currentVersion,
    state: 'current',
    selfUpdating: false,
    reason: 'Updates are delivered via Pantry, TestFlight, or GitHub Releases.',
  }
}

/**
 * 1-Click Native Terminal Launcher for Rex, Ghostty, iTerm2, Warp & Terminal.app (#929).
 */
export function buildNativeTerminalLaunchCommand(
  sshCommand: string,
  terminal: 'terminal' | 'iterm' | 'ghostty' | 'warp' | 'rex' = getPreferredTerminal(),
): string {
  const clean = sshCommand.replace(/["`$]/g, '').trim()
  if (terminal === 'rex')
    return `rex tab new --cmd "${clean}"`
  if (terminal === 'ghostty')
    return `open -na Ghostty --args -e ${clean}`
  if (terminal === 'iterm')
    return `osascript -e 'tell application "iTerm" to create window with default profile command "${clean}"'`
  if (terminal === 'warp')
    return `open "warp://action/new_tab?cmd=${encodeURIComponent(clean)}"`
  return `osascript -e 'tell application "Terminal" to do script "${clean}"'`
}

/**
 * Cross-HQ `infrahq://` deep-link router (#933).
 */
export function parseInfraHqDeepLink(rawUrl: string): { route: string, entityId?: string, tab?: string } {
  const clean = rawUrl.trim()
  try {
    const parsed = new URL(clean)
    if (parsed.protocol !== 'infrahq:')
      return { route: '/dashboard' }
    const host = parsed.hostname.toLowerCase()
    const seg = parsed.pathname.replace(/^\/+|\/+$/g, '')
    if (host === 'server' && seg)
      return { route: `/dashboard?inspect=${encodeURIComponent(seg)}`, entityId: seg, tab: 'fleet' }
    if (host === 'deploy' && seg)
      return { route: `/dashboard/deployments?id=${encodeURIComponent(seg)}`, entityId: seg, tab: 'deployments' }
    if (host === 'spend')
      return { route: '/dashboard/spend', tab: 'spend' }
    if (host === 'compat')
      return { route: '/docs/api', tab: seg || 'cloud' }
    if (host === 'settings')
      return { route: '/dashboard/settings', tab: 'settings' }
  }
  catch {}
  return { route: '/dashboard' }
}

const memoryKeychainFallback = new Map<string, string>()

/**
 * Native macOS Keychain secret wrapper via Craft bridge with safe fallback (#934).
 */
export async function writeKeychainSecret(account: string, secret: string): Promise<boolean> {
  try {
    const kc = craftHandle()?.keychain
    if (typeof kc?.setPassword === 'function') {
      await kc.setPassword('org.infrahq.desktop', account, secret)
      return true
    }
  }
  catch {}
  memoryKeychainFallback.set(account, secret)
  writeCraftStorage(`ihq.kc.${account}`, secret)
  return true
}

export async function readKeychainSecret(account: string): Promise<string | null> {
  try {
    const kc = craftHandle()?.keychain
    if (typeof kc?.getPassword === 'function') {
      const val = await kc.getPassword('org.infrahq.desktop', account)
      if (typeof val === 'string')
        return val
    }
  }
  catch {}
  return readCraftStorage(`ihq.kc.${account}`) ?? memoryKeychainFallback.get(account) ?? null
}

/**
 * Compact iOS/macOS WidgetKit JSON timeline payload (#937).
 */
export function buildNativeWidgetTimeline(input: {
  runningCount: number
  totalCount: number
  projectedSpendCents: number
  postureScore: number
  activeDeployStatus?: string
}) {
  const payload = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    fleetLabel: `${input.runningCount}/${input.totalCount} Running`,
    projectedMonthlyUsd: Number((input.projectedSpendCents / 100).toFixed(2)),
    postureScore: input.postureScore,
    activeDeployStatus: input.activeDeployStatus || 'idle',
  }
  writeCraftStorage('ihq.widget.timeline.v1', JSON.stringify(payload))
  return payload
}

export function desktopScheme(): 'light' | 'dark' {
  try {
    const raw = craftHandle()?.desktop?.appearance?.()
    if (raw === 'light' || raw === 'dark')
      return raw
  }
  catch {}
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function')
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  catch {}
  return 'light'
}

export function onDesktopScheme(handler: (scheme: 'light' | 'dark') => void): () => void {
  try {
    const register = craftHandle()?.desktop?.onAppearanceChange
    if (typeof register === 'function') {
      const stop = register((next: unknown) => {
        if (next === 'light' || next === 'dark')
          handler(next)
      })
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}

export function onDesktopCommandKey(handler: (held: boolean) => void): () => void {
  try {
    const register = craftHandle()?.desktop?.onModifiers
    if (typeof register === 'function') {
      const stop = register((keys: { command?: boolean }) => handler(Boolean(keys?.command)))
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}
