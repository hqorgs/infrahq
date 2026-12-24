import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { InfraClient, sshCommand, statusText } from '../../packages/vscode-extension/src/client'

const EXTENSION = resolve(import.meta.dir, '../../packages/vscode-extension')
const manifest = require(join(EXTENSION, 'package.json'))
const folder = mkdtempSync(join(tmpdir(), 'infrahq-vscode-'))
const calls: Array<{ method: string, path: string, auth: string | null, body: any }> = []
const deployment = { id: 'd2', projectId: 'p1', status: 'live', branch: 'main', createdAt: '2026-12-02' }
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    calls.push({ method: request.method, path: pathname, auth: request.headers.get('authorization'), body: await request.json().catch(() => null) })
    if (request.headers.get('authorization') !== 'Bearer good')
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    if (pathname === '/api/projects')
      return Response.json({ data: [{ id: 'p1', slug: 'shop', name: 'Shop' }] })
    if (pathname === '/api/deployments')
      return Response.json(request.method === 'POST' ? { ok: true, deployment: { ...deployment, status: 'building' } } : { data: [{ ...deployment, id: 'd1', status: 'failed', createdAt: '2026-12-01' }, deployment] })
    if (pathname === '/api/forge/v1/servers')
      return Response.json({ servers: [{ name: 'web-1', ip_address: '203.0.113.7' }] })
    return new Response('nothing', { status: 404 })
  },
})
const url = `http://localhost:${server.port}`
afterAll(() => {
  server.stop(true)
  rmSync(folder, { recursive: true, force: true })
})

describe('the InfraHQ client of the editor', () => {
  test('sends the token over https or to this machine only', () => {
    expect(() => new InfraClient('http://infra.example.com', 'x')).toThrow('https://')
    expect(() => new InfraClient('https://infra.example.com/', 'x')).not.toThrow()
  })

  test('passes on what InfraHQ says when it refuses', async () => {
    await expect(new InfraClient(url, 'bad').project('shop')).rejects.toThrow('Unauthorized')
    await expect(new InfraClient(url, 'good').project('other')).rejects.toThrow('no project "other"')
  })

  test('shows the latest deployment', async () => {
    const last = await new InfraClient(url, 'good').lastDeployment('p1')
    expect(last?.id).toBe('d2')
    expect(statusText(last)).toBe('$(check) InfraHQ: live')
    expect(statusText(null)).toContain('no deployments')
  })

  test('puts nothing but an address into the terminal', () => {
    expect(sshCommand('203.0.113.7')).toBe('ssh forge@203.0.113.7')
    for (const bad of [null, '', '1.2.3.4; rm -rf /', '-oProxyCommand=x', 'host.example.com'])
      expect(() => sshCommand(bad)).toThrow('no address')
  })
})

describe('the built extension', () => {
  const commands = new Map<string, () => Promise<void>>()
  const shown: string[] = []
  const typed: string[] = []
  let answer: string | undefined
  const status = { text: '', tooltip: '', show() {}, hide() {}, dispose() {} }
  const subscriptions: Array<{ dispose: () => void }> = []

  beforeAll(async () => {
    const build = Bun.spawn(['bun', 'run', 'build', '--outfile', join(folder, 'extension.js')], { cwd: EXTENSION, stdout: 'ignore', stderr: 'pipe' })
    expect(await build.exited, await new Response(build.stderr).text()).toBe(0)
    const secrets = new Map([['infrahq.token', 'good']]);
    (globalThis as any).fakeVscode = {
      window: {
        createStatusBarItem: () => status,
        createTerminal: () => ({ sendText: (text: string) => typed.push(text), show() {} }),
        showWarningMessage: async () => answer,
        showInformationMessage: async (text: string) => shown.push(text),
        showErrorMessage: async (text: string) => shown.push(text),
        showQuickPick: async (items: unknown[]) => items[0],
      },
      workspace: { getConfiguration: () => ({ get: (key: string) => ({ url, project: 'shop' })[key] }) },
      commands: { registerCommand: (name: string, run: () => Promise<void>) => (commands.set(name, run), { dispose() {} }) },
    }
    mkdirSync(join(folder, 'node_modules/vscode'), { recursive: true })
    writeFileSync(join(folder, 'node_modules/vscode/index.js'), 'module.exports = globalThis.fakeVscode')
    createRequire(join(folder, 'x.js'))('./extension.js').activate({ subscriptions, secrets: { get: async (key: string) => secrets.get(key), store: async () => {} } })
  })
  afterAll(() => subscriptions.forEach(item => item.dispose()))

  test('offers exactly the commands its manifest names', () => {
    expect([...commands.keys()].sort()).toEqual(manifest.contributes.commands.map((c: { command: string }) => c.command).sort())
    expect(manifest.main).toBe('./dist/extension.js')
  })

  test('shows the status', async () => {
    await commands.get('infrahq.refresh')!()
    expect(status.text).toBe('$(check) InfraHQ: live')
  })

  test('deploys only after a yes', async () => {
    const posts = () => calls.filter(call => call.method === 'POST')
    await commands.get('infrahq.deploy')!()
    expect(posts()).toEqual([])
    answer = 'Deploy'
    await commands.get('infrahq.deploy')!()
    expect(posts()).toMatchObject([{ path: '/api/deployments', body: { projectId: 'p1' } }])
    expect(shown).toEqual(['Shop: deployment building.'])
  })

  test('opens SSH in a terminal', async () => {
    await commands.get('infrahq.ssh')!()
    expect(typed).toEqual(['ssh forge@203.0.113.7'])
  })
})
