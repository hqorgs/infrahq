import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planProduction, runProduction } from '../../scripts/serve-production'

const APP_KEY = 'a1'.repeat(32)
const folders: string[] = []
function folder(): string {
  const path = mkdtempSync(join(tmpdir(), 'infrahq-production-'))
  folders.push(path)
  return path
}
afterEach(() => folders.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })))

describe('starting InfraHQ in production', () => {
  test('refuses a missing, short or example key', () => {
    for (const key of [undefined, '', 'short', 'change-me-please-change-me-please-change-me'])
      expect(() => planProduction({ APP_KEY: key })).toThrow('APP_KEY')
  })

  test('refuses ports that cannot work', () => {
    expect(() => planProduction({ APP_KEY, PORT: 'abc' })).toThrow('PORT')
    expect(() => planProduction({ APP_KEY, PORT_API: '70000' })).toThrow('PORT_API')
    expect(() => planProduction({ APP_KEY, PORT: '3008' })).toThrow('a port each')
  })

  test('starts the web server, the API and the scheduler on one database', () => {
    const plan = planProduction({ APP_KEY, PORT: '4000', PORT_API: '4100', INFRAHQ_DB_PATH: '/data/infrahq.sqlite' })
    expect(plan.databasePath).toBe('/data/infrahq.sqlite')
    expect(plan.processes.map(p => p.name)).toEqual(['api', 'web', 'scheduler'])
    expect(new Set(plan.processes.map(p => p.env.INFRAHQ_DB_PATH))).toEqual(new Set(['/data/infrahq.sqlite']))
    const [api, web] = plan.processes
    expect(api!.env).toMatchObject({ PORT: '4100', API_HOST: '127.0.0.1' })
    expect(web!.env).toMatchObject({ PORT: '4000', API_URL: 'http://127.0.0.1:4100' })
  })

  test('leaves the scheduler out when told to', () => {
    expect(planProduction({ APP_KEY, INFRAHQ_SCHEDULER: 'off' }).processes.map(p => p.name)).toEqual(['api', 'web'])
  })

  test('stops everything and fails when one process ends', async () => {
    const root = folder()
    const started = Date.now()
    const code = await runProduction({
      databasePath: join(root, 'state/infrahq.sqlite'),
      processes: [
        { name: 'api', command: ['sh', '-c', 'exit 7'], env: {} },
        { name: 'web', command: ['sleep', '30'], env: {} },
      ],
    }, root)
    expect(code).toBe(7)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  test('kills a process that ignores the stop signal', async () => {
    const root = folder()
    const code = await runProduction({
      databasePath: join(root, 'infrahq.sqlite'),
      processes: [
        { name: 'api', command: ['bun', '-e', 'await Bun.sleep(300)'], env: {} },
        { name: 'web', command: ['bun', '-e', 'process.on("SIGTERM", () => {}); await Bun.sleep(30000)'], env: {} },
      ],
    }, root, 500)
    expect(code).toBe(1)
  })
})
