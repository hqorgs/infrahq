#!/usr/bin/env bun
/**
 * Writes the version of package.json into the deployment files that name one.
 *
 *   bun scripts/sync-version.ts           after changing the version
 *   bun scripts/sync-version.ts --check   ends with 1 when a file is behind
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'

const ROOT = resolve(import.meta.dir, '..')

/** Each file with the pattern around its version. */
const PLACES: Array<[file: string, pattern: RegExp]> = [
  ['deploy/helm/infrahq/Chart.yaml', /^(version: )\S+$/m],
  ['deploy/helm/infrahq/Chart.yaml', /^(appVersion: ")[^"]+/m],
  ['deploy/podman/infrahq.container', /^(Image=\S+:)\S+$/m],
  ['packages/terraform-provider/schema.json', /^( {2}"version": ")[^"]+/m],
  // The apps are compiled on their own, so they cannot read package.json.
  ['resources/native/Main.stx', /('v)[^ ']+(?= · Read-Only Default')/],
  ['resources/native/desktop-sync.ts', /(\(ver \|\| ')[^']+/],
  ['.github/workflows/desktop-release.yml', /^( +default: ')[^']+/m],
]

/** Brings the files up to date, or only names the ones that are behind. */
export function syncVersion(options: { check?: boolean, root?: string } = {}): string[] {
  const root = options.root ?? ROOT
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
  const behind = new Set<string>()
  for (const [file, pattern] of PLACES) {
    const path = join(root, file)
    const text = readFileSync(path, 'utf8')
    if (!pattern.test(text))
      throw new Error(`${file} does not name a version where one is expected.`)
    const next = text.replace(pattern, (_, before: string) => before + version)
    if (next === text)
      continue
    behind.add(file)
    if (!options.check)
      writeFileSync(path, next)
  }
  return [...behind]
}

if (import.meta.main) {
  const check = process.argv.includes('--check')
  const files = syncVersion({ check })
  if (files.length)
    console.log(`${check ? 'Behind package.json' : 'Updated'}: ${files.join(', ')}`)
  process.exitCode = check && files.length ? 1 : 0
}
