import { beforeAll, describe, expect, it } from 'bun:test'
import { route } from '@stacksjs/router'
import { invalidToolArguments, MCP_TOOLS } from '../../app/Services/McpToolService'
import { generateOpaqueToken, hashApiToken } from '../../app/Support/crypto'
import { insertApiToken } from '../../app/Support/state-store'
import { version } from '../../package.json'
import { signUp, useProductionInstall } from '../access/harness'

useProductionInstall()

let handle: (request: any) => Promise<Response>
const handlerOf = (method: string, path: string) => (route as any).routes.find((r: any) => r.method === method && [path, `/api${path}`].includes(r.path)).handler
beforeAll(async () => {
  await route.group({ prefix: '/api' }, async () => void await import('../../routes/api'))
  handle = handlerOf('POST', '/mcp')
})

function client(role: 'viewer' | 'owner' = 'owner') {
  const { ctx } = signUp('a@example.com')
  const token = generateOpaqueToken('ihq_live')
  insertApiToken({ id: `tok-${role}`, teamId: ctx.teamId, label: role, tokenHash: hashApiToken(token), role, scopes: ['*'], createdAt: new Date().toISOString() })
  return async (method: string, params: object = {}) => {
    const body = { jsonrpc: '2.0', id: 7, method, params }
    const res = await handle({ method: 'POST', url: 'https://infra.example.com/api/mcp', headers: new Headers({ authorization: `Bearer ${token}` }), params: {}, jsonBody: body, all: () => body })
    return res.status === 202 ? null : await res.json() as any
  }
}

describe('the MCP server', () => {
  it('asks who is calling', async () => {
    signUp('a@example.com')
    expect((await handle({ method: 'POST', url: 'https://infra.example.com/api/mcp', headers: new Headers(), params: {}, all: () => ({ method: 'tools/list' }) })).status).toBe(401)
  })

  it('introduces itself and lists only what it can do', async () => {
    const call = client()
    expect((await call('initialize')).result.serverInfo.version).toBe(version)
    const { tools } = (await call('tools/list')).result
    expect(tools.map((t: any) => t.name).sort()).toEqual(Object.keys(MCP_TOOLS).sort())
    for (const tool of tools)
      expect(tool.inputSchema.type).toBe('object')
    for (const { uri } of (await call('resources/list')).result.resources)
      expect((await call('resources/read', { uri })).result.contents[0].uri).toBe(uri)
    for (const { name } of (await call('prompts/list')).result.prompts)
      expect((await call('prompts/get', { name })).result.messages).toHaveLength(1)
    expect(await call('notifications/initialized')).toBeNull()
  })

  it('says so when a tool, resource or method does not exist', async () => {
    const call = client()
    for (const name of ['delete_everything', 'constructor', ''])
      expect((await call('tools/call', { name })).error.code).toBe(-32602)
    expect((await call('resources/read', { uri: 'infrahq://secrets' })).error.code).toBe(-32002)
    expect((await call('nope')).error.code).toBe(-32601)
  })

  it('asks for missing arguments instead of making some up', async () => {
    const call = client()
    expect((await call('tools/call', { name: 'trigger_deploy' })).error.message).toContain('projectId')
    expect(invalidToolArguments(MCP_TOOLS.compute_pgtune!, { ramGb: '16', vcpus: 4 })).toContain('ramGb')
    expect(invalidToolArguments(MCP_TOOLS.cloud_env_power!, { environmentId: 'e', action: 'destroy' })).toContain('start')
    const missing = await call('tools/call', { name: 'trigger_deploy', arguments: { projectId: 'nope' } })
    expect(missing.result.isError).toBe(true)
  })

  it('keeps a viewer from changing anything', async () => {
    const call = client('viewer')
    const example: Record<string, unknown> = { string: 'x', number: 1, boolean: true, array: [] }
    for (const [name, tool] of Object.entries(MCP_TOOLS)) {
      const args = Object.fromEntries((tool.inputSchema.required ?? []).map(key => [key, tool.inputSchema.properties[key]!.enum?.[0] ?? example[tool.inputSchema.properties[key]!.type]]))
      const reply = await call('tools/call', { name, arguments: args })
      expect(reply.error?.code, name).toBe(tool.permission ? -32003 : undefined)
    }
  })

  it('has the API description name the compatible APIs', async () => {
    const spec = await (await handlerOf('GET', '/openapi.json')({ method: 'GET', url: 'https://infra.example.com/api/openapi.json', headers: new Headers() })).json()
    for (const path of ['/forge/v1', '/vercel/v9/projects', '/netlify/api/v1/sites', '/events/stream', '/export/terraform'])
      expect(Object.keys(spec.paths)).toContain(path)
    expect(spec.info.version).toBe(version)
  })
})
