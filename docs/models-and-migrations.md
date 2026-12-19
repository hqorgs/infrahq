# Model-Driven Auto-Generated Migrations

All 46 InfraHQ tables are declared once as Stacks models under `app/Models/*.ts`. Zero hand-written migrations are permitted.

## Regenerating & Verifying Migrations

```bash
bun scripts/generate-model-migrations.ts
bun app/Commands/MigrateVerifyModels.ts
```

This generates:
- `database/migrations/*.sql` (SQLite corpus stamped `-- qb:generated`)
- `database/migrations/postgres/*.sql` (PostgreSQL 17 corpus with RLS policies and append-only triggers)
- `storage/framework/database/model-snapshot.{sqlite,postgres}.json`
- `database/types.d.ts`
- `docs/architecture/schema.md` (live Mermaid ERD)
