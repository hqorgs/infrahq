import type { GitHost } from '../../app/Services/GitWebhookService'
import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'bun:test'
import { createProject } from '../../app/Services/DeploymentEngineService'
import { receiveGitWebhook, repositoryKey } from '../../app/Services/GitWebhookService'
import { listDeployments, listEnvironments } from '../../app/Support/state-store'
import { signUp, useProductionInstall } from '../access/harness'

useProductionInstall()

const SECRET = 'webhook-test-secret'
const SHA = '0123456789abcdef0123456789abcdef01234567'

function send(event: string, payload: unknown, provider: GitHost = 'github', secret = SECRET) {
  const rawBody = JSON.stringify(payload)
  const proof = provider === 'gitlab' ? secret : `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`
  return receiveGitWebhook({ provider, rawBody, proof, secret: SECRET, event })
}

const repository = { full_name: 'acme/shop' }
const pushed = (over: Record<string, unknown> = {}) => ({ repository, ref: 'refs/heads/main', after: SHA, head_commit: { message: 'fix: the cart' }, ...over })
const pull = (action: string, from = 'acme/shop') => ({ repository, action, number: 7, pull_request: { title: 'Cart', head: { ref: 'cart', sha: SHA, repo: { full_name: from } } } })

describe('a Git webhook', () => {
  let shop: ReturnType<typeof createProject>
  let team: string
  const deployments = () => listDeployments(team)

  beforeEach(() => {
    const alice = signUp('alice@example.com')
    team = alice.teamId
    shop = createProject({ name: 'Shop', repoUrl: 'https://github.com/acme/shop.git' }, alice.ctx)
    createProject({ name: 'Shop Admin', repoUrl: 'https://github.com/acme/shop-admin' }, alice.ctx)
  })

  it('deploys the pushed commit of the one repository it names', () => {
    expect(send('push', pushed())).toMatchObject({ ok: true, kind: 'push.deploy', results: [{ projectId: shop.project.id, ok: true }] })
    expect(deployments()).toMatchObject([{ projectId: shop.project.id, commitSha: SHA.slice(0, 12), commitMessage: 'fix: the cart', branch: 'main' }])
  })

  it('reaches every team connected to the repository, each in its own workspace', () => {
    const bob = signUp('bob@example.com')
    createProject({ name: 'Shop', repoUrl: 'git@github.com:Acme/Shop.git' }, bob.ctx)
    expect(send('push', pushed()).results).toHaveLength(2)
    expect(listDeployments(bob.teamId)).toHaveLength(1)
    expect(deployments()).toHaveLength(1)
  })

  it('deploys nothing for anything that is not a push to a branch somebody deploys', () => {
    const ignored: Array<[string, unknown]> = [
      ['ping', { repository, zen: 'Keep it simple.' }],
      ['issue_comment', { repository }],
      ['push', pushed({ ref: 'refs/tags/v1' })],
      ['push', pushed({ ref: 'refs/heads/feature' })],
      ['push', pushed({ deleted: true, after: '0'.repeat(40) })],
      ['push', pushed({ repository: { full_name: 'acme/sho' } })],
      ['push', pushed({ repository: { full_name: '' } })],
      ['push', pushed({ repository: { full_name: 'evil/acme', clone_url: 'https://evil.test/acme/shop.git' } })],
      ['push', null],
      ['pull_request', pull('labeled')],
      ['pull_request', pull('opened', 'stranger/shop')],
    ]
    for (const [event, payload] of ignored)
      expect({ event, payload, kind: send(event, payload).kind }).toEqual({ event, payload, kind: 'ignored' })
    expect(deployments()).toEqual([])
  })

  it('makes one preview per pull request and removes it when that closes', () => {
    expect(send('pull_request', pull('opened')).kind).toBe('preview.deploy')
    expect(send('pull_request', pull('synchronize')).kind).toBe('preview.deploy')
    const previews = () => listEnvironments(team, shop.project.id).filter(e => e.kind === 'preview')
    expect(previews()).toHaveLength(1)
    expect(send('pull_request', pull('closed')).kind).toBe('preview.teardown')
    expect(previews()).toHaveLength(0)
  })

  it('believes nobody without the secret, and never runs without one', () => {
    for (const provider of ['github', 'gitlab', 'bitbucket'] as const)
      expect(send('push', pushed(), provider, 'guess')).toMatchObject({ ok: false, status: 401 })
    expect(receiveGitWebhook({ provider: 'github', rawBody: '{}', proof: '', secret: '', event: 'push' })).toMatchObject({ ok: false, status: 500 })
    expect(deployments()).toEqual([])
  })

  it('reads GitLab and Bitbucket events their own way', () => {
    const { ctx } = signUp('carol@example.com')
    const lab = createProject({ name: 'Lab', repoUrl: 'https://gitlab.com/acme/lab', gitProvider: 'gitlab' }, ctx)
    const project = { web_url: 'https://gitlab.com/acme/lab', path_with_namespace: 'acme/lab' }
    const merge = (over: object) => ({ project, object_attributes: { iid: 3, source_branch: 'x', last_commit: { id: SHA }, source_project_id: 1, target_project_id: 1, ...over } })
    expect(send('Push Hook', { project, ref: 'refs/heads/main', checkout_sha: SHA }, 'gitlab').results).toMatchObject([{ projectId: lab.project.id, ok: true }])
    expect(send('Push Hook', { project, ref: 'refs/heads/main', checkout_sha: null, after: '0'.repeat(40) }, 'gitlab').kind).toBe('ignored')
    expect(send('Tag Push Hook', { project, ref: 'refs/tags/v1', checkout_sha: SHA }, 'gitlab').kind).toBe('ignored')
    expect(send('Merge Request Hook', merge({ action: 'open' }), 'gitlab').kind).toBe('preview.deploy')
    expect(send('Merge Request Hook', merge({ action: 'update' }), 'gitlab').kind).toBe('ignored')
    expect(send('Merge Request Hook', merge({ action: 'open', source_project_id: 2 }), 'gitlab').kind).toBe('ignored')
    expect(send('Merge Request Hook', merge({ action: 'merge' }), 'gitlab').kind).toBe('preview.teardown')

    const bucket = createProject({ name: 'Bucket', repoUrl: 'https://bitbucket.org/acme/bucket' }, ctx)
    const change = (next: unknown) => ({ repository: { full_name: 'acme/bucket' }, push: { changes: [{ new: next }] } })
    expect(send('repo:push', change({ type: 'branch', name: 'main', target: { hash: SHA } }), 'bitbucket').results).toMatchObject([{ projectId: bucket.project.id }])
    expect(send('repo:push', change(null), 'bitbucket').kind).toBe('ignored')
  })
})

describe('naming a repository', () => {
  it('is the same however it is written', () => {
    for (const url of ['https://github.com/Acme/Shop', 'https://github.com/acme/shop.git', 'git@github.com:acme/shop.git', 'ssh://git@github.com:22/acme/shop', 'https://user:pw@www.github.com/acme/shop/'])
      expect(repositoryKey(url)).toBe('github.com/acme/shop')
    expect(repositoryKey('acme/shop', 'github.com')).toBe('github.com/acme/shop')
    expect(repositoryKey('')).toBeNull()
    expect(repositoryKey('shop', 'github.com')).toBeNull()
  })
})
