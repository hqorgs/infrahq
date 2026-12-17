import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export interface StoredAccountRecord {
  id: string
  provider: 'aws' | 'gcp' | 'hetzner' | 'cloudflare' | 'ssh'
  label: string
  region: string
  allowWriteActions: boolean
  encryptedCreds: string
  status: 'connected'
  createdAt: string
}

export interface WebhookChannelRecord {
  id: string
  channel: 'slack' | 'discord' | 'pagerduty' | 'webhook'
  label: string
  targetMasked: string
  events: string[]
  lastTestedAt?: string
}

export interface BudgetSettings {
  monthlyBudgetUsd: number
  budgetAlertPct: number
}

let dbInstance: Database | null = null

function getDb(): Database {
  if (dbInstance) return dbInstance
  const dbPath = process.env.INFRAHQ_STATE_DB || resolve(process.cwd(), 'database', 'infrahq-state.sqlite')
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS cloud_accounts (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      label TEXT NOT NULL,
      region TEXT NOT NULL,
      allow_write_actions INTEGER NOT NULL DEFAULT 0,
      encrypted_creds TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'connected',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS webhook_channels (
      id TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      label TEXT NOT NULL,
      target_masked TEXT NOT NULL,
      events_json TEXT NOT NULL,
      last_tested_at TEXT
    );
    CREATE TABLE IF NOT EXISTS kv_overrides (
      namespace TEXT NOT NULL,
      item_key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (namespace, item_key)
    );
  `)

  const countAccounts = (db.query('SELECT COUNT(*) as c FROM cloud_accounts').get() as { c: number }).c
  if (countAccounts === 0) {
    const ins = db.prepare('INSERT INTO cloud_accounts (id, provider, label, region, allow_write_actions, encrypted_creds, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    ins.run('acc-aws-1', 'aws', 'stacks-prod', 'us-east-1', 0, 'v1.vault', 'connected', '2026-12-01T00:00:00Z')
    ins.run('acc-gcp-1', 'gcp', 'stacks-ai', 'us-central1', 0, 'v1.vault', 'connected', '2026-12-04T00:00:00Z')
    ins.run('acc-hetz-1', 'hetzner', 'stacks-eu', 'fsn1', 0, 'v1.vault', 'connected', '2026-12-08T00:00:00Z')
  }

  const countWh = (db.query('SELECT COUNT(*) as c FROM webhook_channels').get() as { c: number }).c
  if (countWh === 0) {
    db.prepare('INSERT INTO webhook_channels (id, channel, label, target_masked, events_json) VALUES (?, ?, ?, ?, ?)')
      .run('wh-slack-ops', 'slack', '#ops-alerts', 'https://hooks.slack.com/services/T00***/B00***/***', JSON.stringify(['alert.critical', 'budget.80pct']))
  }

  dbInstance = db
  return db
}

export function listStoredAccounts(): StoredAccountRecord[] {
  const rows = getDb().query('SELECT * FROM cloud_accounts ORDER BY created_at DESC').all() as any[]
  return rows.map(r => ({
    id: r.id,
    provider: r.provider,
    label: r.label,
    region: r.region,
    allowWriteActions: Boolean(r.allow_write_actions),
    encryptedCreds: r.encrypted_creds,
    status: r.status,
    createdAt: r.created_at,
  }))
}

export function insertStoredAccount(account: StoredAccountRecord): void {
  getDb().prepare('INSERT INTO cloud_accounts (id, provider, label, region, allow_write_actions, encrypted_creds, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(account.id, account.provider, account.label, account.region, account.allowWriteActions ? 1 : 0, account.encryptedCreds, account.status, account.createdAt)
}

export function listWebhooks(): WebhookChannelRecord[] {
  const rows = getDb().query('SELECT * FROM webhook_channels ORDER BY id DESC').all() as any[]
  return rows.map(r => ({
    id: r.id,
    channel: r.channel,
    label: r.label,
    targetMasked: r.target_masked,
    events: JSON.parse(r.events_json || '[]'),
    lastTestedAt: r.last_tested_at || undefined,
  }))
}

export function insertWebhook(wh: WebhookChannelRecord): void {
  getDb().prepare('INSERT INTO webhook_channels (id, channel, label, target_masked, events_json, last_tested_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(wh.id, wh.channel, wh.label, wh.targetMasked, JSON.stringify(wh.events), wh.lastTestedAt || null)
}

export function markWebhookTested(id: string, iso: string): boolean {
  const res = getDb().prepare('UPDATE webhook_channels SET last_tested_at = ? WHERE id = ?').run(iso, id)
  return res.changes > 0
}

export function getOverrideMap(namespace: string): Map<string, string> {
  const rows = getDb().query('SELECT item_key, value FROM kv_overrides WHERE namespace = ?').all(namespace) as Array<{ item_key: string, value: string }>
  return new Map(rows.map(r => [r.item_key, r.value]))
}

export function setOverride(namespace: string, key: string, value: string): void {
  getDb().prepare(`
    INSERT INTO kv_overrides (namespace, item_key, value, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(namespace, item_key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(namespace, key, value, new Date().toISOString())
}

export function getBudgetSettings(): BudgetSettings {
  const map = getOverrideMap('budget')
  return {
    monthlyBudgetUsd: Number(map.get('monthlyBudgetUsd') || 1000),
    budgetAlertPct: Number(map.get('budgetAlertPct') || 80),
  }
}

export function saveBudgetSettings(settings: BudgetSettings): void {
  setOverride('budget', 'monthlyBudgetUsd', String(settings.monthlyBudgetUsd))
  setOverride('budget', 'budgetAlertPct', String(settings.budgetAlertPct))
}
