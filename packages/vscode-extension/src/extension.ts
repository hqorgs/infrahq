import * as vscode from 'vscode'
import { InfraClient, sshCommand, statusText } from './client'

const TOKEN = 'infrahq.token'

export function activate(context: vscode.ExtensionContext): void {
  const status = vscode.window.createStatusBarItem()
  status.command = 'infrahq.deploy'
  const settings = () => vscode.workspace.getConfiguration('infrahq')

  async function connect(): Promise<InfraClient> {
    const url = settings().get<string>('url', '')
    const token = await context.secrets.get(TOKEN)
    if (!url)
      throw new Error('Set infrahq.url to the address of your InfraHQ.')
    if (!token)
      throw new Error('Run "InfraHQ: Set API Token" first.')
    return new InfraClient(url, token)
  }

  function projectSlug(): string {
    const slug = settings().get<string>('project', '')
    if (!slug)
      throw new Error('Set infrahq.project to the slug of this project.')
    return slug
  }

  async function refresh(): Promise<void> {
    if (!settings().get<string>('url', '') || !settings().get<string>('project', ''))
      return status.hide()
    try {
      const client = await connect()
      const project = await client.project(projectSlug())
      status.text = statusText(await client.lastDeployment(project.id))
      status.tooltip = `Deploy ${project.name}`
    }
    catch (error) {
      status.text = '$(warning) InfraHQ'
      status.tooltip = (error as Error).message
    }
    status.show()
  }

  async function signIn(): Promise<void> {
    const token = await vscode.window.showInputBox({ prompt: 'InfraHQ API token', password: true, ignoreFocusOut: true })
    if (token?.trim())
      await context.secrets.store(TOKEN, token.trim())
    await refresh()
  }

  async function deploy(): Promise<void> {
    const client = await connect()
    const project = await client.project(projectSlug())
    const answer = await vscode.window.showWarningMessage(`Deploy ${project.name}?`, { modal: true }, 'Deploy')
    if (answer !== 'Deploy')
      return
    const deployment = await client.deploy(project.id)
    void vscode.window.showInformationMessage(`${project.name}: deployment ${deployment.status.replaceAll('_', ' ')}.`)
    await refresh()
  }

  async function ssh(): Promise<void> {
    const servers = await (await connect()).servers()
    const picked = await vscode.window.showQuickPick(servers.map(server => ({ label: server.name, description: server.ip_address ?? 'no address yet', server })), { placeHolder: 'Server' })
    if (!picked)
      return
    const terminal = vscode.window.createTerminal(picked.server.name)
    terminal.sendText(sshCommand(picked.server.ip_address))
    terminal.show()
  }

  const command = (name: string, run: () => Promise<void>) => vscode.commands.registerCommand(name, async () => {
    try {
      await run()
    }
    catch (error) {
      void vscode.window.showErrorMessage(`InfraHQ: ${(error as Error).message}`)
    }
  })
  const timer = setInterval(() => void refresh(), 60_000)
  context.subscriptions.push(
    status,
    { dispose: () => clearInterval(timer) },
    command('infrahq.signIn', signIn),
    command('infrahq.deploy', deploy),
    command('infrahq.ssh', ssh),
    command('infrahq.refresh', refresh),
  )
  void refresh()
}
