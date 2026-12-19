import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'Server',
  table: 'servers',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
    useSearch: { displayable: ["id","name","provider","region","ipv4","status"], searchable: ["name","provider","region","ipv4","status"], sortable: ['id'] },
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    account_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    provider: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    region: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    instance_type: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    vcpus: { type: 'integer', fillable: true, required: true, default: 4, validation: { rule: schema.number() } },
    memory_gb: { type: 'integer', fillable: true, required: true, default: 16, validation: { rule: schema.number() } },
    disk_gb: { type: 'integer', fillable: true, required: true, default: 160, validation: { rule: schema.number() } },
    ipv4: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    ssh_user: { type: 'string', fillable: true, required: true, default: "ubuntu", validation: { rule: schema.string() } },
    os_image: { type: 'string', fillable: true, required: true, default: "ubuntu-24.04", validation: { rule: schema.string() } },
    runtime_stack_json: { type: 'text', fillable: true, required: true, default: "[]", validation: { rule: schema.string() } },
    proxy_engine: { type: 'string', fillable: true, required: true, default: "rpx", validation: { rule: schema.string() } },
    hardened: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    firewall_ports_json: { type: 'text', fillable: true, required: true, default: "[22,80,443]", validation: { rule: schema.string() } },
    auto_sleep_cron: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    status: { type: 'string', fillable: true, required: true, default: "running", validation: { rule: schema.string() } },
    monthly_cents: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    last_probe_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
