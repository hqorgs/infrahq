import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'Environment',
  table: 'environments',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    kind: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    branch: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    pr_number: { type: 'integer', fillable: true, nullable: true, validation: { rule: schema.number().optional() } },
    vanity_url: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    custom_domain: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    status: { type: 'string', fillable: true, required: true, default: "active", validation: { rule: schema.string() } },
    maintenance_bypass_secret: { type: 'string', fillable: true, nullable: true, hidden: true, validation: { rule: schema.string().optional() } },
    protection_mode: { type: 'string', fillable: true, required: true, default: "none", validation: { rule: schema.string() } },
    require_approval: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    scale_min: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    scale_max: { type: 'integer', fillable: true, required: true, default: 4, validation: { rule: schema.number() } },
    hibernation_idle_minutes: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    db_branch_name: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    active_deployment_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    monthly_estimate_cents: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    updated_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
