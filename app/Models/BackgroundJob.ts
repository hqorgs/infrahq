import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'BackgroundJob',
  table: 'background_jobs',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'background_jobs_recent_idx', columns: ["team_id","created_at"] },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    queue: { type: 'string', fillable: true, required: true, default: "default", validation: { rule: schema.string() } },
    job_name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    payload_json: { type: 'text', fillable: true, required: true, default: "{}", validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, default: "queued", validation: { rule: schema.string() } },
    attempts: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    max_attempts: { type: 'integer', fillable: true, required: true, default: 3, validation: { rule: schema.number() } },
    last_error: { type: 'text', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    finished_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
  },
})
