import { response, route } from '@stacksjs/router'
import { getDeploymentHubSnapshot } from '../../app/Services/DeploymentEngineService'
import { computeAdjustedPosture, getFleetSnapshot } from '../../app/Services/InfraInventoryService'
import { invalidToolArguments, MCP_TOOLS } from '../../app/Services/McpToolService'
import { trackOwnUsageEvent } from '../../app/Services/SelfTelemetryService'
import { guard, readBody } from '../../app/Support/http'
import { getOverrideMap, verifyAuditLogChain } from '../../app/Support/state-store'
import { version } from '../../package.json'

// --- MCP server (JSON-RPC 2.0). The tools are in app/Services/McpToolService.ts ---

const RESOURCES: Record<string, { name: string, read: (teamId: string) => unknown }> = {
  'infrahq://fleet': { name: 'Fleet Inventory', read: teamId => getFleetSnapshot({ teamId }) },
  'infrahq://deployments': { name: 'Projects, Environments & Deployments', read: teamId => getDeploymentHubSnapshot(teamId) },
  'infrahq://posture': {
    name: 'Security & Cost Posture Findings',
    read: async teamId => computeAdjustedPosture((await getFleetSnapshot({ teamId })).posture, getOverrideMap('posture', teamId)),
  },
  'infrahq://audit/chain': { name: 'Audit Chain Verification', read: teamId => verifyAuditLogChain(teamId) },
}

const PROMPTS: Record<string, string> = {
  triage_production_incident: 'Inspect degraded nodes, recent deployments, AI Build Doctor, and BugHQ status to recommend rollback or scale.',
  cut_monthly_cloud_bill: 'Analyze AWS, GCP and Hetzner spend, idle staging servers, and NAT Gateway fees to write a cost-reduction plan.',
}

route.post('/mcp', async (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied

  const body = readBody(request)
  const id = body.id ?? null
  const params = body.params ?? {}
  const answer = (result: object) => response.json({ jsonrpc: '2.0', id, result })
  const refuse = (code: number, message: string) => response.json({ jsonrpc: '2.0', id, error: { code, message } })

  switch (body.method) {
    case 'initialize':
      return answer({
        protocolVersion: '2025-03-26',
        serverInfo: { name: 'infrahq-devops-mcp', version },
        capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false }, prompts: { listChanged: false } },
      })
    case 'ping':
      return answer({})
    case 'resources/list':
      return answer({ resources: Object.entries(RESOURCES).map(([uri, { name }]) => ({ uri, name, mimeType: 'application/json' })) })
    case 'resources/read': {
      const uri = String(params.uri ?? '')
      if (!Object.hasOwn(RESOURCES, uri))
        return refuse(-32002, `There is no resource ${uri || 'without a uri'}.`)
      return answer({ contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(await RESOURCES[uri]!.read(g.ctx.teamId), null, 2) }] })
    }
    case 'prompts/list':
      return answer({ prompts: Object.entries(PROMPTS).map(([name, description]) => ({ name, description })) })
    case 'prompts/get': {
      const name = String(params.name ?? '')
      if (!Object.hasOwn(PROMPTS, name))
        return refuse(-32602, `There is no prompt ${name}.`)
      return answer({ description: PROMPTS[name], messages: [{ role: 'user', content: { type: 'text', text: PROMPTS[name] } }] })
    }
    case 'tools/list':
      return answer({ tools: Object.entries(MCP_TOOLS).map(([name, { description, inputSchema }]) => ({ name, description, inputSchema })) })
    case 'tools/call': {
      const name = String(params.name ?? '')
      if (!Object.hasOwn(MCP_TOOLS, name))
        return refuse(-32602, `There is no tool ${name || 'without a name'}.`)
      const tool = MCP_TOOLS[name]!
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
      const invalid = invalidToolArguments(tool, args)
      if (invalid)
        return refuse(-32602, invalid)
      const caller = tool.permission ? guard(request, tool.permission) : g
      if (caller.denied)
        return refuse(-32003, `${name} needs the ${tool.permission} permission.`)
      void trackOwnUsageEvent('mcp.tool_called', { toolName: name }, { source: 'mcp', teamId: g.ctx.teamId })
      try {
        const result = await tool.run(args, caller) as { ok?: boolean }
        return answer({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: result?.ok === false })
      }
      catch (error) {
        return answer({ content: [{ type: 'text', text: error instanceof Error ? error.message : 'The tool failed.' }], isError: true })
      }
    }
    default:
      // Notifications have no id and expect no answer.
      return String(body.method ?? '').startsWith('notifications/') ? new Response(null, { status: 202 }) : refuse(-32601, 'Method not found')
  }
}).skipCsrf().rateLimit(60, 'minute')
