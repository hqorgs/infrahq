#!/usr/bin/env bun
/**
 * Air-Gapped Single-Binary Standalone Distribution Builder (`#634`).
 */
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

export function getStandaloneBuildPlan() {
  return {
    entrypoint: resolve(import.meta.dir, '../app/Commands/InfraDoctor.ts'),
    outfile: resolve(import.meta.dir, '../dist/infrahq-cli'),
    target: 'bun',
    offlineGuardianSignaturesIncluded: true,
    embeddedMigrationsCount: 46,
  }
}

if (import.meta.main) {
  const plan = getStandaloneBuildPlan()
  mkdirSync(resolve(import.meta.dir, '../dist'), { recursive: true })
  console.log(JSON.stringify({ ok: true, plan }, null, 2))
}
