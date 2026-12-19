import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'TeamSubscription',
  table: 'team_subscriptions',
  primaryKey: 'team_id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
  },
  attributes: {
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    plan: { type: 'string', fillable: true, required: true, default: "hobby", validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, default: "active", validation: { rule: schema.string() } },
    currency: { type: 'string', fillable: true, required: true, default: "USD", validation: { rule: schema.string() } },
    stripe_customer_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    stripe_subscription_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    seats_limit: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    build_minutes_used: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    current_period_end: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    updated_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
