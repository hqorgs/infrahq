import { describe, expect, it } from 'bun:test'
import { Glob } from 'bun'

const screens = [...new Glob('resources/views/**/*.stx').scanSync('.')].sort()
const FIELD = /<(input|select|textarea)\b(?:[^>"]|"[^"]*")*>/g

describe('screens', () => {
  it('names every form field for people who cannot see it', async () => {
    const unnamed: string[] = []
    for (const path of screens) {
      const source = await Bun.file(path).text()
      for (const match of source.matchAll(FIELD)) {
        const [tag] = match
        const id = /\sid="([^"]+)"/.exec(tag)?.[1]
        const before = source.slice(0, match.index)
        const named = /aria-label(?:ledby)?=/.test(tag)
          || tag.includes('type="hidden"')
          || (id && source.includes(`for="${id}"`))
          || before.lastIndexOf('<label') > before.lastIndexOf('</label')
        if (!named)
          unnamed.push(`${path}:${before.split('\n').length}`)
      }
    }
    expect(unnamed).toEqual([])
  })

  it('gives every id once per page', async () => {
    for (const path of screens) {
      const ids = [...(await Bun.file(path).text()).matchAll(/\sid="([^"{]+)"/g)].map(match => match[1])
      expect({ path, repeated: ids.filter((id, i) => ids.indexOf(id) !== i) }).toEqual({ path, repeated: [] })
    }
  })
})
