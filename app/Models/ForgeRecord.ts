import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

/**
 * One row per resource the Forge-compatible API exposes.
 *
 * Forge addresses everything by integer id, while InfraHQ's own records use
 * prefixed string ids, so a row either stands for a native record (`native_id`
 * set, `data` holding the attributes only Forge has a name for) or is the
 * whole resource when InfraHQ has no table of its own for it.
 *
 * Scope columns are 0 rather than NULL when a resource has no such parent, so
 * a list is one equality lookup on an index. There is one index per scope a
 * list is paged by (the whole organization, one server, one exact parent),
 * each ending in the row id, so a page is read in order and nothing is sorted.
 */
export default defineModel({
  name: 'ForgeRecord',
  table: 'forge_records',
  primaryKey: 'id',
  autoIncrement: true,
  indexes: [
    { name: 'forge_records_scope_idx', columns: ["team_id","kind","server_id","site_id","parent_id"] },
    { name: 'forge_records_kind_idx', columns: ["team_id","kind"] },
    { name: 'forge_records_server_idx', columns: ["team_id","kind","server_id"] },
    { name: 'forge_records_native_unique', columns: ["team_id","kind","native_id"], unique: true, where: '"native_id" IS NOT NULL' },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'integer', fillable: false, required: true, validation: { rule: schema.number() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    kind: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    native_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    server_id: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    site_id: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    parent_id: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    name: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    status: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    data: { type: 'text', fillable: true, required: true, default: "{}", validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    updated_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
