/**
 * Stacks Action (`#404`): Trigger a Git deployment with freeze, approval, and
 * RBAC enforcement via DeploymentEngineService.
 */
import type { AuthContext } from '../../Support/team-permissions'
import { triggerDeployment } from '../../Services/DeploymentEngineService'

export async function handleDeployTrigger(input: {
  projectId: string
  branch?: string
  commitSha?: string
  commitMessage?: string
  author?: string
  ctx: AuthContext
}) {
  return triggerDeployment({
    projectId: input.projectId,
    branch: input.branch || 'main',
    commitSha: input.commitSha,
    commitMessage: input.commitMessage || 'Action deploy trigger',
    author: input.author || input.ctx.actorEmail,
  }, input.ctx)
}

export default { handle: handleDeployTrigger }
