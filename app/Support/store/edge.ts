/** What runs in front of a project: rules, forms, key-value entries and feature flags. */
import { getStateDb } from './connection'

export interface EdgeRuleRecord {
  id: string
  teamId: string
  projectId: string
  kind: 'redirect' | 'rewrite' | 'header' | 'waf'
  sourcePattern: string
  target: string
  statusCode?: number
  config: Record<string, unknown>
  enabled: boolean
  createdAt: string
}

export interface FormSubmissionRecord {
  id: string
  teamId: string
  projectId: string
  formName: string
  payload: Record<string, unknown>
  spamScore: number
  createdAt: string
}

export function listEdgeRules(projectId: string, teamId = 'team-default'): EdgeRuleRecord[] {
  const rows = getStateDb().query('SELECT * FROM edge_rules WHERE team_id = ? AND project_id = ? ORDER BY created_at DESC').all(teamId, projectId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    kind: r.kind,
    sourcePattern: r.source_pattern,
    target: r.target,
    statusCode: r.status_code ?? undefined,
    config: JSON.parse(r.config_json || '{}'),
    enabled: Boolean(r.enabled),
    createdAt: r.created_at,
  }))
}

export function insertEdgeRule(rule: EdgeRuleRecord): void {
  getStateDb().prepare('INSERT INTO edge_rules (id, team_id, project_id, kind, source_pattern, target, status_code, config_json, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(rule.id, rule.teamId, rule.projectId, rule.kind, rule.sourcePattern, rule.target, rule.statusCode ?? null, JSON.stringify(rule.config), rule.enabled ? 1 : 0, rule.createdAt)
}

export function insertFormSubmission(sub: FormSubmissionRecord): void {
  getStateDb().prepare('INSERT INTO form_submissions (id, team_id, project_id, form_name, payload_json, spam_score, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(sub.id, sub.teamId, sub.projectId, sub.formName, JSON.stringify(sub.payload), sub.spamScore, sub.createdAt)
}

export function listFormSubmissions(projectId: string, teamId = 'team-default', limit = 50): FormSubmissionRecord[] {
  const rows = getStateDb().query('SELECT * FROM form_submissions WHERE team_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT ?').all(teamId, projectId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    formName: r.form_name,
    payload: JSON.parse(r.payload_json || '{}'),
    spamScore: r.spam_score,
    createdAt: r.created_at,
  }))
}

export interface EdgeKvEntryRecord {
  id: string
  teamId: string
  projectId: string
  namespace: string
  key: string
  value: unknown
  updatedAt: string
}

export interface FeatureFlagRecord {
  id: string
  teamId: string
  projectId: string
  key: string
  enabled: boolean
  rolloutPct: number
  rules: Array<{ attribute: string, equals: string, serve: boolean }>
  updatedAt: string
}

export function upsertEdgeKvEntry(entry: EdgeKvEntryRecord): void {
  getStateDb().prepare(`
    INSERT INTO edge_kv_entries (id, team_id, project_id, namespace, key, value_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, project_id, namespace, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run(entry.id, entry.teamId, entry.projectId, entry.namespace, entry.key, JSON.stringify(entry.value), entry.updatedAt)
}

export function listEdgeKvEntries(projectId: string, teamId = 'team-default', namespace?: string): EdgeKvEntryRecord[] {
  const rows = namespace
    ? getStateDb().query('SELECT * FROM edge_kv_entries WHERE team_id = ? AND project_id = ? AND namespace = ? ORDER BY key ASC').all(teamId, projectId, namespace) as any[]
    : getStateDb().query('SELECT * FROM edge_kv_entries WHERE team_id = ? AND project_id = ? ORDER BY namespace ASC, key ASC').all(teamId, projectId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    namespace: r.namespace,
    key: r.key,
    value: JSON.parse(r.value_json || 'null'),
    updatedAt: r.updated_at,
  }))
}

export function upsertFeatureFlag(flag: FeatureFlagRecord): void {
  getStateDb().prepare(`
    INSERT INTO feature_flags (id, team_id, project_id, key, enabled, rollout_pct, rules_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, project_id, key) DO UPDATE SET
      enabled = excluded.enabled,
      rollout_pct = excluded.rollout_pct,
      rules_json = excluded.rules_json,
      updated_at = excluded.updated_at
  `).run(flag.id, flag.teamId, flag.projectId, flag.key, flag.enabled ? 1 : 0, flag.rolloutPct, JSON.stringify(flag.rules), flag.updatedAt)
}

export function listFeatureFlags(projectId: string, teamId = 'team-default'): FeatureFlagRecord[] {
  const rows = getStateDb().query('SELECT * FROM feature_flags WHERE team_id = ? AND project_id = ? ORDER BY key ASC').all(teamId, projectId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    key: r.key,
    enabled: Boolean(r.enabled),
    rolloutPct: r.rollout_pct,
    rules: JSON.parse(r.rules_json || '[]'),
    updatedAt: r.updated_at,
  }))
}
