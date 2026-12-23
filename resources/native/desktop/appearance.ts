import type {
  DesktopAppearanceMode,
  DesktopScheme,
  DesktopShortcutHintMode,
  DesktopSidebarIconMode,
  DesktopSidebarPosition,
} from '@stacksjs/stx/native/desktop'
import {
  createDesktopAppearance,
  sidebarIconColor,
  sidebarIconFrameStyle as stxSidebarIconFrameStyle,
  sidebarIconScreenStyle as stxSidebarIconScreenStyle,
  sidebarIconTile as stxSidebarIconTile,
} from '@stacksjs/stx/native/desktop'
import { notifyOtherWindows, readCraftStorage, writeCraftStorage } from '../desktop-sync'

export type Scheme = DesktopScheme

const BRAND_TINT_HEX = '#2563eb'
const DEFAULT_LIGHT_ID = 'alpine-milk'
const DEFAULT_DARK_ID = 'cobalt-foundry'

const appearance = createDesktopAppearance({
  storagePrefix: 'infrahq',
  defaults: { light: DEFAULT_LIGHT_ID, dark: DEFAULT_DARK_ID },
  readStorage: readCraftStorage,
  writeStorage: writeCraftStorage,
  notifyOtherWindows,
})

export const defaultThemes = appearance.defaults
export const paletteFor = appearance.paletteFor
export const themeOptions = appearance.themeOptions
export const themeSwatches = appearance.themeSwatches
export const selectedTheme = appearance.selectedTheme
export const selectTheme = appearance.selectTheme
export const desktopTheme = appearance.desktopTheme
export const desktopThemeCss = appearance.cssVariables

export const interfaceOptions = appearance.interfaceOptions
export const sidebarIconModeOptions = appearance.sidebarIconModeOptions
export const selectedSidebarIconMode = appearance.selectedSidebarIconMode
export const selectSidebarIconMode = appearance.selectSidebarIconMode
export const selectedAppearanceMode = appearance.selectedAppearanceMode
export const selectAppearanceMode = appearance.selectAppearanceMode
export const selectedExtendedPalette = appearance.selectedExtendedPalette
export const selectExtendedPalette = appearance.selectExtendedPalette
export const selectedShortcutHintMode = appearance.selectedShortcutHintMode
export const selectShortcutHintMode = appearance.selectShortcutHintMode
export const selectedTintWindow = appearance.selectedTintWindow
export const selectTintWindow = appearance.selectTintWindow
export const selectedCompactSidebar = appearance.selectedCompactSidebar
export const selectCompactSidebar = appearance.selectCompactSidebar
export const selectedSidebarPosition = appearance.selectedSidebarPosition
export const selectSidebarPosition = appearance.selectSidebarPosition
export const sidebarIconUri = appearance.sidebarIconUri

export type {
  DesktopAppearanceMode,
  DesktopShortcutHintMode,
  DesktopSidebarIconMode,
  DesktopSidebarPosition,
}

export const SIDEBAR_ICON_PATHS: Readonly<Record<string, string>> = {
  "deployments": "M20 10l8 4v7l-8 4-8-4v-7z M12 14l8 4 8-4 M20 18v7",
  "fleet": "M20 9a8 8 0 1 0 0 16 8 8 0 1 0 0-16z M12 17h16 M20 9c2.5 2.3 3.5 5 3.5 8s-1 5.7-3.5 8c-2.5-2.3-3.5-5-3.5-8s1-5.7 3.5-8z",
  "ops": "M21.5 9.5L13.5 18h5.5l-1 6.5L26.5 16H21z",
  "overview": "M12 10h6v5h-6z M22 10h6v5h-6z M12 19h6v5h-6z M22 19h6v5h-6z",
  "posture": "M20 10l7 2.5v4.5c0 4.5-3 7-7 8.5-4-1.5-7-4-7-8.5v-4.5z M17 17.5l2 2 4.5-4.5",
  "servers": "M11 11h18v5H11z M11 19h18v5H11z M14.5 13.5h.1 M14.5 21.5h.1 M22 13.5h4 M22 21.5h4",
  "spend": "M13 24v-6 M20 24V11 M27 24v-9 M10 24h20"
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

export function sidebarIconFrameStyle(
  scheme: DesktopScheme,
  _themeId?: string,
  _mode?: DesktopSidebarIconMode,
  active = false,
): Record<string, unknown> {
  return stxSidebarIconFrameStyle(scheme, active)
}

export function sidebarIconScreenStyle(
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  active = false,
): Record<string, unknown> {
  const resolvedMode = mode ?? appearance.selectedSidebarIconMode()
  const palette = appearance.paletteFor(scheme, themeId)
  const isDefault = palette.id === DEFAULT_LIGHT_ID || palette.id === DEFAULT_DARK_ID
  return stxSidebarIconScreenStyle(scheme, palette, {
    mode: resolvedMode,
    active,
    tintHex: resolvedMode === 'theme' && isDefault ? BRAND_TINT_HEX : undefined,
  })
}

export function sidebarIconStroke(
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  _active = false,
): string {
  const resolvedMode = mode ?? appearance.selectedSidebarIconMode()
  if (resolvedMode === 'rex-green')
    return '#a3efa1'
  if (resolvedMode === 'monochrome')
    return '#f1f5f9'
  const palette = appearance.paletteFor(scheme, themeId)
  if (palette.id === DEFAULT_LIGHT_ID || palette.id === DEFAULT_DARK_ID)
    return '#ffffff'
  return sidebarIconColor(palette, resolvedMode)
}

export function sidebarIconTile(scheme: DesktopScheme, themeId?: string): string {
  const resolvedMode = appearance.selectedSidebarIconMode()
  if (resolvedMode === 'rex-green' || resolvedMode === 'monochrome')
    return '#3b3e45'
  const palette = themeId ? appearance.paletteFor(scheme, themeId) : undefined
  if (palette && (palette.id === DEFAULT_LIGHT_ID || palette.id === DEFAULT_DARK_ID))
    return BRAND_TINT_HEX
  return stxSidebarIconTile(scheme, palette)
}
