import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'GpuNode',
  table: 'gpu_nodes',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
    useSearch: { displayable: ["id","name","provider","gpu_model","model_id"], searchable: ["name","provider","gpu_model","model_id"], sortable: ['id'] },
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    provider: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    gpu_model: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    vram_gb: { type: 'integer', fillable: true, required: true, validation: { rule: schema.number() } },
    vram_used_pct: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    tokens_per_sec: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    runtime: { type: 'string', fillable: true, required: true, default: "vllm", validation: { rule: schema.string() } },
    model_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    auto_stop_idle_minutes: { type: 'integer', fillable: true, required: true, default: 15, validation: { rule: schema.number() } },
    status: { type: 'string', fillable: true, required: true, default: "running", validation: { rule: schema.string() } },
    hourly_cents: { type: 'integer', fillable: true, required: true, default: 95, validation: { rule: schema.number() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
