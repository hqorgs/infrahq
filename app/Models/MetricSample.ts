import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'MetricSample',
  table: 'metric_samples',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    resource_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    metric: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    value: { type: 'float', fillable: true, required: true, validation: { rule: schema.number() } },
    sampled_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
