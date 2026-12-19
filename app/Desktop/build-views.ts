import { rmSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { buildStaticSite } from '@stacksjs/stx'

const outDir = process.env.DESKTOP_VIEWS_OUT
if (!outDir)
  throw new Error('DESKTOP_VIEWS_OUT is required')

await buildStaticSite({
  name: 'InfraHQ',
  url: 'http://127.0.0.1',
  pagesDir: 'resources/desktop',
  outDir,
  publicDir: 'resources/desktop/public',
  sitemap: false,
  robots: false,
})

rmSync(join(outDir, 'assets'), { recursive: true, force: true })
rmSync(join(outDir, '404.html'), { force: true })
