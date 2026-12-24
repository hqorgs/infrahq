import { describe, expect, it } from 'bun:test'
import { findQuickDeployProject, quickDeploy, rollBackTo, shownStatus } from '../../resources/native/infra-client'

const profile = { url: 'https://infra.example.com', token: 'ihq_live_x', readKey: '' }
const shop = { id: 'p1', name: 'Shop' }
const answers = (body: unknown, status = 200) => {
  const calls: Array<{ url: string, body: any }> = []
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return Response.json(body, { status })
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}
const offline = (async () => {
  throw new Error('offline')
}) as unknown as typeof fetch

describe('deploying from a phone or the menu bar', () => {
  it('needs exactly one project to choose from', async () => {
    expect(await findQuickDeployProject(profile, answers({ data: [shop] }).fetchImpl)).toEqual(shop)
    expect(await findQuickDeployProject(profile, answers({ data: [] }).fetchImpl)).toEqual({ error: expect.stringContaining('Add a project') })
    expect(await findQuickDeployProject(profile, answers({ data: [shop, { id: 'p2', name: 'Blog' }] }).fetchImpl)).toEqual({ error: expect.stringContaining('Choose one') })
  })

  it('names the project it deploys', async () => {
    const { calls, fetchImpl } = answers({ ok: true, deployment: { id: 'd1' } }, 201)
    expect(await quickDeploy(profile, shop, 'From a phone', fetchImpl)).toEqual({ ok: true, id: 'd1', message: 'Deploying Shop' })
    expect(calls).toEqual([{ url: 'https://infra.example.com/api/deployments', body: { projectId: 'p1', commitMessage: 'From a phone' } }])
  })

  it('never reports a refusal, a recording or silence as a deployment', async () => {
    expect(await quickDeploy(profile, shop, 'x', answers({ ok: false, error: 'Frozen until Monday' }, 423).fetchImpl)).toEqual({ ok: false, message: 'Frozen until Monday' })
    expect((await quickDeploy(profile, shop, 'x', answers({ ok: true, deployment: { id: 'd1', simulated: true } }).fetchImpl)).message).toContain('Recorded only')
    expect((await rollBackTo(profile, { id: 'd1', commitSha: 'abc1234' }, 'x', answers({ message: 'Not found' }, 404).fetchImpl))).toEqual({ ok: false, message: 'Not found' })
    expect(await rollBackTo(profile, { id: 'd1', commitSha: 'abc1234' }, 'x', offline)).toMatchObject({ ok: false, message: expect.stringContaining('did not answer') })
  })
})

describe('a deployment in a list', () => {
  it('is never called live when it reached no server', () => {
    expect(shownStatus({ status: 'live', simulated: true })).toBe('simulated')
    expect(shownStatus({ status: 'live' })).toBe('live')
  })
})
