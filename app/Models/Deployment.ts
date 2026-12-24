import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'Deployment',
  table: 'deployments',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'deployments_recent_idx', columns: ["team_id","created_at"] },
    { name: 'deployments_project_idx', columns: ["team_id","project_id","created_at"] },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
    useSearch: { displayable: ["id","commit_sha","commit_message","branch","author","status"], searchable: ["commit_sha","commit_message","branch","author","status"], sortable: ['id'] },
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    environment_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    branch: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    commit_sha: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    commit_message: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    author: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    immutable_url: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    preview_url: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    canary_pct: { type: 'integer', fillable: true, required: true, default: 100, validation: { rule: schema.number() } },
    duration_ms: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    build_logs_json: { type: 'text', fillable: true, required: true, default: "[]", validation: { rule: schema.string() } },
    phases_json: { type: 'text', fillable: true, required: true, default: "[]", validation: { rule: schema.string() } },
    rollback_of: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    finished_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
  },
})
