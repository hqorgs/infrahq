import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'Site',
  table: 'sites',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
    useSearch: { displayable: ["id","domain","proxy_engine","ssl_mode"], searchable: ["domain","proxy_engine","ssl_mode"], sortable: ['id'] },
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    server_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    domain: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    root_path: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    loopback_port: { type: 'integer', fillable: true, required: true, validation: { rule: schema.number() } },
    proxy_engine: { type: 'string', fillable: true, required: true, default: "rpx", validation: { rule: schema.string() } },
    ssl_mode: { type: 'string', fillable: true, required: true, default: "ondemand-tls", validation: { rule: schema.string() } },
    ssl_expires_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    current_release_sha: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    maintenance_mode: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
