#!/usr/bin/env bun
/**
 * Local Multi-HQ Dev Discovery Checker (`#584`).
 * Verifies which sibling HQ apps exist on disk under ~/Code/Apps/* and have
 * HQ federation / provisioning routes ready for local multi-app dev.
 */
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const appsRoot = resolve(import.meta.dir, '../..')
const siblings = [
  'bughq',
  'loghq',
  'analyticshq',
  'statushq',
  'commshq',
  'searchhq',
  'storagehq',
  'hq.support',
  'projectshq',
  'mapshq',
  'hqorgs',
]

const report = siblings.map((name) => {
  const dir = name === 'analyticshq' && !existsSync(join(appsRoot, name))
    ? resolve(appsRoot, '..', 'analyticshq')
    : join(appsRoot, name)
  const exists = existsSync(dir)
  const hqRoute = existsSync(join(dir, 'routes/hq.ts'))
  const provisionRoute = existsSync(join(dir, 'routes/hq-provision.ts'))
  return { name, dir, exists, hqRoute, provisionRoute }
})

console.log(JSON.stringify({ ok: true, appsRoot, siblings: report }, null, 2))
