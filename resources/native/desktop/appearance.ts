import type { DesktopScheme, DesktopSidebarIconMode } from '@stacksjs/stx/native/desktop'
import { createDesktopAppearance, sidebarIconColor } from '@stacksjs/stx/native/desktop'
import { notifyOtherWindows, readCraftStorage, writeCraftStorage } from '../desktop-sync'

export type Scheme = DesktopScheme

const appearance = createDesktopAppearance({
  storagePrefix: 'infrahq',
  defaults: { light: 'alpine-milk', dark: 'cobalt-foundry' },
  readStorage: readCraftStorage,
  writeStorage: writeCraftStorage,
  notifyOtherWindows,
})

export const defaultThemes = appearance.defaults
export const paletteFor = appearance.paletteFor
export const themeOptions = appearance.themeOptions
export const selectedTheme = appearance.selectedTheme
export const selectTheme = appearance.selectTheme
export const desktopTheme = appearance.desktopTheme
export const desktopThemeCss = appearance.cssVariables

export const sidebarIconModeOptions = appearance.sidebarIconModeOptions
export const selectedSidebarIconMode = appearance.selectedSidebarIconMode
export const selectSidebarIconMode = appearance.selectSidebarIconMode
export const sidebarIconUri = appearance.sidebarIconUri

export const SIDEBAR_ICON_PATHS: Readonly<Record<string, string>> = {
  "deployments": "M20 10l8 4v7l-8 4-8-4v-7z M12 14l8 4 8-4 M20 18v7",
  "fleet": "M20 9a8 8 0 1 0 0 16 8 8 0 1 0 0-16z M12 17h16 M20 9c2.5 2.3 3.5 5 3.5 8s-1 5.7-3.5 8c-2.5-2.3-3.5-5-3.5-8s1-5.7 3.5-8z",
  "ops": "M21.5 9.5L13.5 18h5.5l-1 6.5L26.5 16H21z",
  "overview": "M12 10h6v5h-6z M22 10h6v5h-6z M12 19h6v5h-6z M22 19h6v5h-6z",
  "posture": "M20 10l7 2.5v4.5c0 4.5-3 7-7 8.5-4-1.5-7-4-7-8.5v-4.5z M17 17.5l2 2 4.5-4.5",
  "servers": "M11 11h18v5H11z M11 19h18v5H11z M14.5 13.5h.1 M14.5 21.5h.1 M22 13.5h4 M22 21.5h4",
  "spend": "M13 24v-6 M20 24V11 M27 24v-9 M10 24h20",
}

export function sidebarIcon(
  id: string,
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  active = false,
): string {
  const path = SIDEBAR_ICON_PATHS[id]
  return path
    ? appearance.sidebarIconUri(path, scheme, themeId, { mode, active })
    : `bundle://sidebar/${id}.svg`
}

export function sidebarIconPath(id: string): string {
  return SIDEBAR_ICON_PATHS[id] ?? ''
}

export function sidebarIconStroke(
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
): string {
  return sidebarIconColor(appearance.paletteFor(scheme, themeId), mode ?? appearance.selectedSidebarIconMode())
}

export function sidebarIconTile(scheme: DesktopScheme): string {
  return scheme === 'dark' ? '#282b30' : '#656970'
}
