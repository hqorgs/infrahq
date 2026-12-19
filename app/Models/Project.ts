import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'Project',
  table: 'projects',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
    useSearch: { displayable: ["id","name","slug","repo_url","framework"], searchable: ["name","slug","repo_url","framework"], sortable: ['id'] },
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    slug: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    repo_url: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    git_provider: { type: 'string', fillable: true, required: true, default: "github", validation: { rule: schema.string() } },
    default_branch: { type: 'string', fillable: true, required: true, default: "main", validation: { rule: schema.string() } },
    framework: { type: 'string', fillable: true, required: true, default: "stacks", validation: { rule: schema.string() } },
    root_dir: { type: 'string', fillable: true, required: true, default: ".", validation: { rule: schema.string() } },
    install_command: { type: 'string', fillable: true, required: true, default: "bun install --frozen-lockfile", validation: { rule: schema.string() } },
    build_command: { type: 'string', fillable: true, required: true, default: "bun run build", validation: { rule: schema.string() } },
    output_dir: { type: 'string', fillable: true, required: true, default: "dist", validation: { rule: schema.string() } },
    deploy_target: { type: 'string', fillable: true, required: true, default: "vps", validation: { rule: schema.string() } },
    provider: { type: 'string', fillable: true, required: true, default: "hetzner", validation: { rule: schema.string() } },
    region: { type: 'string', fillable: true, required: true, default: "fsn1", validation: { rule: schema.string() } },
    deploy_hook_token: { type: 'string', fillable: true, required: true, hidden: true, validation: { rule: schema.string() } },
    deploy_hook_token_hash: { type: 'string', fillable: true, nullable: true, hidden: true, validation: { rule: schema.string().optional() } },
    hq_addons_json: { type: 'text', fillable: true, required: true, default: "[]", validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
