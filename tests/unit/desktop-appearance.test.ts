import { describe, expect, it } from 'bun:test'
import {
  defaultThemes,
  desktopTheme,
  paletteFor,
  selectedTheme,
  selectTheme,
  themeOptions,
} from '../../resources/native/desktop/appearance'

describe('InfraHQ desktop appearance', () => {
  it('exposes the full 41-theme Rex catalog with InfraHQ defaults', () => {
    expect(defaultThemes).toEqual({ light: 'alpine-milk', dark: 'cobalt-foundry' })
    expect(themeOptions('light').length).toBe(14)
    expect(themeOptions('dark').length).toBe(27)
    expect(paletteFor('light').id).toBe('alpine-milk')
    expect(paletteFor('dark').id).toBe('cobalt-foundry')
  })

  it('persists light and dark theme choices independently', () => {
    const store = new Map<string, string>()
    const prevCraft = (globalThis as Record<string, any>).craft
    const posted: Array<Record<string, unknown>> = []
    ;(globalThis as Record<string, any>).craft = {
      storage: {
        getSync: (key: string) => store.get(key) ?? null,
        setSync: (key: string, val: string) => { store.set(key, val) },
      },
      desktop: {
        post: (payload: Record<string, unknown>) => { posted.push(payload) },
      },
    }
    try {
      expect(selectedTheme('light')).toBe('alpine-milk')
      expect(selectedTheme('dark')).toBe('cobalt-foundry')
      selectTheme('dark', 'charcoal-atelier')
      expect(selectedTheme('dark')).toBe('charcoal-atelier')
      expect(posted[0]).toMatchObject({ type: 'infrahq:theme', scheme: 'dark', id: 'charcoal-atelier' })
      expect(desktopTheme('dark', 'charcoal-atelier').pane.backgroundColor).toContain('color(display-p3')
    }
    finally {
      ;(globalThis as Record<string, any>).craft = prevCraft
    }
  })
})
