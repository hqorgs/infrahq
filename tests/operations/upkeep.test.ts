import { Database } from 'bun:sqlite'
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Schedule } from '@stacksjs/scheduler'
import registerInfraSchedule, { runFleetPollCycle, scheduledJobs } from '../../app/Scheduler'
import { newAlerts } from '../../app/Support/alert-state'
import { applyGeneratedModelMigrations, refreshModelIndexes } from '../../app/Support/model-schema-runner'
import { pruneExpiredRecords } from '../../app/Support/retention'
import { appendMetricSamples, getStateDb, insertAlertRule, listMetricSamples, resetStateStoreForTests, upsertTeamSubscription } from '../../app/Support/state-store'

const MIGRATIONS = resolve(import.meta.dir, '../../database/migrations')
const saved = { ...process.env }
const folder = mkdtempSync(join(tmpdir(), 'infrahq-upkeep-'))
beforeEach(() => {
  resetStateStoreForTests()
  process.env.INFRAHQ_STATE_DB = ':memory:'
  process.env.APP_KEY = 'test-key-0123456789abcdef0123456789'
})
afterAll(async () => {
  await Schedule.gracefulShutdown({ timeoutMs: 100 })
  resetStateStoreForTests()
  process.env = saved
  rmSync(folder, { recursive: true, force: true })
})

const DAY = 86_400_000
const NOW = Date.parse('2026-12-23T12:00:00Z')
const ago = (days: number) => new Date(NOW - days * DAY).toISOString()
const sample = (id: string, teamId: string, days: number) => ({ id, teamId, resourceId: 'r1', metric: 'cpu_pct', value: 1, sampledAt: ago(days) })
const indexes = (db: Database, table: string) => (db.query('SELECT name FROM sqlite_master WHERE type = \'index\' AND tbl_name = ?').all(table) as Array<{ name: string }>).map(r => r.name)

describe('the schedule', () => {
  test('registers every job, so that schedule:run has something to run', async () => {
    registerInfraSchedule()
    // A schedule starts once its chain of calls is complete.
    await Bun.sleep(1)
    expect(scheduledJobs.map(job => job.name)).toContain('infrahq:poll-fleet-inventory')
    for (const job of scheduledJobs)
      expect(Schedule.isScheduled(job.name)).toBe(true)
    expect(Schedule.listJobs().find(job => job.name === 'infrahq:poll-fleet-inventory')?.pattern).toBe('*/5 * * * *')
  })
})

describe('alerts', () => {
  test('are new once, and again after they have ended', () => {
    getStateDb()
    expect([...newAlerts('t1', 'threshold', ['a', 'b'])]).toEqual(['a', 'b'])
    expect([...newAlerts('t1', 'threshold', ['b', 'a'])]).toEqual([])
    expect([...newAlerts('t1', 'threshold', ['b', 'c'])]).toEqual(['c'])
    expect([...newAlerts('t2', 'threshold', ['b'])]).toEqual(['b'])
    expect([...newAlerts('t1', 'budget', ['b'])]).toEqual(['b'])
    newAlerts('t1', 'threshold', [])
    expect([...newAlerts('t1', 'threshold', ['a'])]).toEqual(['a'])
  })

  test('a rule that keeps holding is announced by the first poll only', async () => {
    process.env.INFRAHQ_DEMO_DATA = '1'
    insertAlertRule({ id: 'rule-any-cpu', teamId: 'team-default', name: 'Any load', provider: 'all', metric: 'cpu_pct', operator: 'gte', threshold: 0, windowMinutes: 5, enabled: true, createdAt: ago(0) })
    const first = await runFleetPollCycle('team-default')
    const second = await runFleetPollCycle('team-default')
    delete process.env.INFRAHQ_DEMO_DATA
    expect(first.startedAlerts.length).toBeGreaterThan(0)
    expect(second.triggeredAlerts.length).toBe(first.triggeredAlerts.length)
    expect(second.startedAlerts).toEqual([])
    expect(second.budgetReached).toBe(false)
  })
})

describe('retention', () => {
  test('metrics are kept as long as the plan of the team says', () => {
    const db = getStateDb()
    for (const [id, plan] of [['free', 'self-host'], ['paid', 'starter']] as const) {
      db.prepare('INSERT INTO teams (id, slug, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(id, id, id, 'u', ago(0))
      upsertTeamSubscription({ teamId: id, plan })
      appendMetricSamples([1, 29, 31, 366].map(days => sample(`${id}-${days}`, id, days)))
    }
    expect(pruneExpiredRecords(NOW).metric_samples).toBe(3)
    expect(listMetricSamples('r1', 'free').map(s => s.id)).toEqual(['free-1', 'free-29', 'free-31'])
    expect(listMetricSamples('r1', 'paid').map(s => s.id)).toEqual(['paid-1', 'paid-29'])
  })

  test('ended sessions and old finished work go, the rest and the audit log stay', () => {
    const db = getStateDb()
    const session = db.prepare('INSERT INTO app_sessions (id, user_id, team_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    session.run('ended', 'u', 't', 'h1', ago(1), ago(9))
    session.run('open', 'u', 't', 'h2', ago(-1), ago(9))
    const job = db.prepare('INSERT INTO background_jobs (id, team_id, job_name, status, created_at, finished_at) VALUES (?, ?, ?, ?, ?, ?)')
    job.run('old', 't', 'j', 'completed', ago(40), ago(40))
    job.run('recent', 't', 'j', 'completed', ago(2), ago(2))
    job.run('waiting', 't', 'j', 'queued', ago(40), null)
    job.run('dead', 't', 'j', 'dlq', ago(40), ago(40))
    db.prepare('INSERT INTO audit_logs (id, team_id, actor, role, action, target_type, target_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('a', 't', 'x', 'owner', 'y', 'z', '1', ago(900))
    pruneExpiredRecords(NOW)
    const ids = (table: string) => (db.query(`SELECT id FROM ${table} WHERE team_id = 't' ORDER BY id`).all() as Array<{ id: string }>).map(r => r.id)
    expect(ids('app_sessions')).toEqual(['open'])
    expect(ids('background_jobs')).toEqual(['dead', 'recent', 'waiting'])
    expect(ids('audit_logs')).toEqual(['a'])
  })
})

describe('migrations', () => {
  test('metrics of one resource are read from an index in order', () => {
    const plan = getStateDb().query('EXPLAIN QUERY PLAN SELECT * FROM metric_samples WHERE team_id = ? AND resource_id = ? ORDER BY sampled_at DESC LIMIT 60').all('t', 'r') as Array<{ detail: string }>
    expect(plan.map(p => p.detail).join()).toContain('metric_samples_series_idx')
    expect(plan.map(p => p.detail).join()).not.toContain('TEMP B-TREE')
  })

  test('a failing file leaves nothing behind, and works once it is fixed', () => {
    const dir = mkdtempSync(join(folder, 'broken-'))
    writeFileSync(join(dir, '1.sql'), 'CREATE TABLE one (id TEXT);')
    writeFileSync(join(dir, '2.sql'), 'CREATE TABLE two (id TEXT); CREATE NONSENSE;')
    const db = new Database(':memory:')
    expect(() => applyGeneratedModelMigrations(db, dir)).toThrow()
    expect(db.query('SELECT name FROM sqlite_master WHERE name IN (\'one\', \'two\')').all()).toEqual([])
    writeFileSync(join(dir, '2.sql'), 'CREATE TABLE two (id TEXT);')
    expect(applyGeneratedModelMigrations(db, dir)).toMatchObject({ appliedFiles: 2, batch: 1 })
    expect(applyGeneratedModelMigrations(db, dir)).toMatchObject({ appliedFiles: 0, skippedFiles: 2, batch: 1 })
  })

  test('a database from before an index was added receives it once', () => {
    const dir = join(folder, 'before')
    cpSync(MIGRATIONS, dir, { recursive: true })
    const file = join(dir, '0000000033-create-metric-samples-table.sql')
    const today = readFileSync(file, 'utf8')
    writeFileSync(file, today.split('\n').filter(line => !line.includes('series_idx')).join('\n'))
    const db = new Database(':memory:')
    applyGeneratedModelMigrations(db, dir)
    expect(indexes(db, 'metric_samples')).not.toContain('metric_samples_series_idx')
    expect(refreshModelIndexes(db, MIGRATIONS)).toEqual(['0000000033-create-metric-samples-table.sql'])
    expect(indexes(db, 'metric_samples')).toContain('metric_samples_series_idx')
    expect(refreshModelIndexes(db, MIGRATIONS)).toEqual([])
  })

  test.each(['1', ''])('several processes can open a new database at the same moment (sample data: "%s")', async (demo) => {
    const path = join(folder, `shared${demo}.sqlite`)
    const script = `const { getStateDb } = await import(${JSON.stringify(resolve(import.meta.dir, '../../app/Support/state-store.ts'))}); console.log(getStateDb().query('SELECT COUNT(*) AS n FROM _migrations').get().n)`
    const opened = await Promise.all([1, 2, 3, 4].map(async () => {
      const child = Bun.spawn(['bun', '-e', script], { cwd: resolve(import.meta.dir, '../..'), env: { ...process.env, INFRAHQ_STATE_DB: path, INFRAHQ_DB_PATH: path, INFRAHQ_DEMO_DATA: demo }, stdout: 'pipe', stderr: 'pipe' })
      return { code: await child.exited, out: (await new Response(child.stdout).text()).trim(), err: await new Response(child.stderr).text() }
    }))
    for (const { code, out, err } of opened)
      expect({ code, out, err: code ? err : '' }).toEqual({ code: 0, out: '47', err: '' })
  })
})
