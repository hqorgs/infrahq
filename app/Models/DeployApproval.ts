import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'DeployApproval',
  table: 'deploy_approvals',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    environment_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    requested_by: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    branch: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    commit_sha: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    commit_message: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, default: "pending", validation: { rule: schema.string() } },
    decided_by: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    decided_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
