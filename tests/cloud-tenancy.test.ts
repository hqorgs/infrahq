import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createCloudWebhook, dispatchCloudSignedWebhook, listCloudWebhooks } from '../app/Services/Compat/CloudCompatService'
import { signCompatWebhookPayload } from '../app/Services/Compat/CompatHttp'
import { PersistentCompatStore } from '../app/Services/Compat/CompatStore'
import { createTeamRecord, getEnvironment, listBackupSnapshots } from '../app/Support/state-store'
import { bootCompatApi, call, shutdownCompatApi, tokenFor } from './compat-harness'

let ours = ''
let theirs = ''
let owner = ''
let stranger = ''

beforeAll(async () => {
  await bootCompatApi('cloud')
  ours = createTeamRecord({ name: 'Ours', createdBy: 'ann', ownerEmail: 'ann@ours.test' }).id
  theirs = createTeamRecord({ name: 'Theirs', createdBy: 'bob', ownerEmail: 'bob@theirs.test' }).id
  owner = tokenFor(ours)
  stranger = tokenFor(theirs)
})
afterAll(shutdownCompatApi)

describe('Cloud webhook secrets', () => {
  const stored = new PersistentCompatStore<Record<string, any>>('cloud:webhooks')
  // What the store holds, read back as the raw text it was saved as.
  const raw = (id: string) => JSON.stringify(stored.get(id))

  test('are shown once, to whoever created the webhook', async () => {
    const created = await call(owner, 'POST', '/api/cloud/webhooks', { url: 'https://hooks.test/cloud' })
    const secret = created.json.data.attributes.secret
    expect(secret).toStartWith('whsec_')
    for (const token of [owner, tokenFor(ours, { role: 'viewer' })]) {
      const listed = await call(token, 'GET', '/api/cloud/webhooks')
      expect(listed.status).toBe(200)
      expect(listed.text).not.toContain(secret)
      expect(listed.json.data[0].attributes.secretPrefix).toBe(secret.slice(0, 12))
      expect(listed.json.data[0].attributes).not.toHaveProperty('secretSealed')
    }
    expect(raw(created.json.data.id)).not.toContain(secret)
  })

  test('still sign, and an old plaintext one is sealed the first time it does', () => {
    const { secret, ...hook } = createCloudWebhook('https://hooks.test/old', ['old.event'], { authenticated: true, userId: 'ann', actorEmail: 'ann@ours.test', teamId: ours, role: 'owner', authMethod: 'session', scopes: ['*'] })
    stored.set(hook.id, { ...hook, secret })
    expect(JSON.stringify(listCloudWebhooks(ours))).not.toContain(secret)
    for (let round = 0; round < 2; round++) {
      const [delivery] = dispatchCloudSignedWebhook(ours, 'old.event', { round })
      const body = JSON.stringify({ event: 'old.event', data: { round }, timestamp: delivery!.dispatchedAt })
      expect(delivery!.signature).toBe(signCompatWebhookPayload(secret, body))
      expect(raw(hook.id)).not.toContain(secret)
    }
  })
})

describe('Cloud database clusters of another team', () => {
  test('are not found, by id or by name', async () => {
    const cluster = (await call(owner, 'POST', '/api/cloud/databases/clusters', { name: 'orders' })).json.data
    const base = `/api/cloud/databases/clusters/${cluster.id}`
    expect((await call(owner, 'POST', `${base}/databases`, { name: 'reports' })).status).toBe(201)
    expect((await call(owner, 'POST', `${base}/users`, { username: 'app' })).status).toBe(201)
    const snapshot = (await call(owner, 'POST', `${base}/snapshots`)).json.data

    for (const path of [base, '/api/cloud/databases/clusters/orders']) {
      for (const [method, rest, body] of [
        ['GET', '/databases'],
        ['POST', '/databases', { name: 'spy' }],
        ['DELETE', '/databases/reports'],
        ['GET', '/users'],
        ['POST', '/users', { username: 'spy' }],
        ['GET', '/snapshots'],
        ['POST', '/snapshots'],
        ['POST', `/snapshots/${snapshot.id}/restore`],
      ] as Array<[string, string, unknown?]>)
        expect([method, rest, (await call(stranger, method, `${path}${rest}`, body)).status]).toEqual([method, rest, 404])
    }
    expect(listBackupSnapshots(theirs)).toHaveLength(0)

    const names = async (rest: string, key: string) => (await call(owner, 'GET', `${base}${rest}`)).json.data.map((row: any) => row.attributes[key])
    expect(await names('/databases', 'name')).toEqual(['main', 'reports'])
    expect(await names('/users', 'username')).toEqual(['app'])
    expect((await call(owner, 'POST', `${base}/snapshots/${snapshot.id}/restore`)).status).toBe(200)
  })
})

describe('Cloud environments by name', () => {
  test('a name two applications share is a conflict, and an id never is', async () => {
    const apps = []
    for (const name of ['One', 'Two']) {
      const created = await call(owner, 'POST', '/api/cloud/applications', { name, repository: `acme/${name.toLowerCase()}` })
      expect(created.status).toBe(201)
      apps.push(created.json.data)
    }
    const environments = await Promise.all(apps.map(async app => (await call(owner, 'GET', `/api/cloud/applications/${app.id}/environments`)).json.data.find((env: any) => env.attributes.name === 'production')))
    for (const [method, path, body] of [
      ['GET', ''],
      ['POST', '/stop'],
      ['POST', '/deployments', {}],
      ['DELETE', ''],
    ] as Array<[string, string, unknown?]>) {
      const res = await call(owner, method, `/api/cloud/environments/production${path}`, body)
      expect(res.status).toBe(409)
      expect(res.json.errors[0].detail).toContain(environments[0].id)
      expect(res.json.errors[0].detail).toContain(environments[1].id)
    }
    for (const env of environments)
      expect(getEnvironment(env.id, ours)?.status).toBe('active')
    expect((await call(owner, 'GET', `/api/cloud/environments/${environments[1].id}`)).json.data.id).toBe(environments[1].id)

    // A name only one application uses still works.
    const only = await call(owner, 'POST', `/api/cloud/applications/${apps[0].id}/environments`, { name: 'qa' })
    expect((await call(owner, 'GET', '/api/cloud/environments/qa')).json.data.id).toBe(only.json.data.id)
    expect((await call(owner, 'GET', '/api/cloud/environments/nope')).status).toBe(404)
  })
})
