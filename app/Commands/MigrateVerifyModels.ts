/**
 * Stacks CLI Command: `buddy migrate:verify-models`
 * Fails CI if any hand-written migration exists or if any `app/Models/*.ts`
 * table is missing from the auto-generated SQLite/Postgres migration corpora.
 */
import { defineCommand, log } from '@stacksjs/cli'
import { verifyGeneratedModelMigrations } from '../Support/model-schema-runner'

export async function runMigrateVerifyModels(): Promise<{ ok: boolean, report: ReturnType<typeof verifyGeneratedModelMigrations> }> {
  const report = verifyGeneratedModelMigrations()
  return { ok: report.ok, report }
}

export default defineCommand({
  name: 'migrate:verify-models',
  description: 'Verify 100% of database migrations are auto-generated from app/Models/*.ts with zero hand-written DDL',
  async handle() {
    const res = await runMigrateVerifyModels()
    log.info(JSON.stringify(res.report, null, 2))
    if (!res.ok)
      process.exit(1)
  },
})

if (import.meta.main) {
  const res = await runMigrateVerifyModels()
  console.log(JSON.stringify(res.report, null, 2))
  if (!res.ok)
    process.exit(1)
}
