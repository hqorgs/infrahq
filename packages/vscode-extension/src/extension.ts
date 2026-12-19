/**
 * Official VS Code / Cursor / Antigravity Extension Entry for InfraHQ (`#632`).
 */
export interface ExtensionStatusSummary {
  statusBarText: string
  tooltip: string
  commands: string[]
}

export function buildEditorStatusSummary(input: {
  workspaceName: string
  mtdSpendUsd: number
  postureScore: number
  lastDeployStatus: string
}): ExtensionStatusSummary {
  return {
    statusBarText: `$(cloud) InfraHQ: ${input.lastDeployStatus.toUpperCase()} · $${input.mtdSpendUsd}/mo · ${input.postureScore}/100`,
    tooltip: `Workspace ${input.workspaceName} - Click to open InfraHQ Cockpit`,
    commands: ['infrahq.triggerDeploy', 'infrahq.openSsh', 'infrahq.runBuildDoctor'],
  }
}
