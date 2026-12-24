/**
 * Transactional operational email templates for CommsHQ / SES (`stacks-mail`).
 */
export interface RenderedOpsEmail {
  subject: string
  text: string
  html: string
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function renderDeployFailedEmail(input: {
  projectName: string
  branch: string
  commitSha: string
  actor: string
  diagnosis: string
  deploymentUrl: string
}): RenderedOpsEmail {
  const subject = `[InfraHQ] Deploy failed: ${input.projectName} (${input.branch}@${input.commitSha})`
  const text = [
    `Deployment failed for ${input.projectName} (${input.branch} @ ${input.commitSha}) triggered by ${input.actor}.`,
    `AI Build Doctor diagnosis: ${input.diagnosis}`,
    `Inspect logs & rollback: ${input.deploymentUrl}`,
  ].join('\n\n')
  const html = `
    <div style="font-family:ui-sans-serif,system-ui,sans-serif;max-width:600px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;">
      <p style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#dc2626;margin:0 0 8px;">InfraHQ Build Alert</p>
      <h2 style="margin:0 0 12px;color:#111827;">Deploy failed for ${escapeHtml(input.projectName)}</h2>
      <p style="color:#4b5563;font-size:14px;">Branch <code>${escapeHtml(input.branch)}</code> at commit <code>${escapeHtml(input.commitSha)}</code> triggered by ${escapeHtml(input.actor)}.</p>
      <div style="background:#fef2f2;border:1px solid #fecaca;padding:12px 16px;border-radius:8px;margin:16px 0;color:#991b1b;font-size:13px;">
        <strong>AI Build Doctor:</strong> ${escapeHtml(input.diagnosis)}
      </div>
      <a href="${escapeHtml(input.deploymentUrl)}" style="display:inline-block;padding:10px 16px;background:#111827;color:#ffffff;text-decoration:none;border-radius:6px;font-size:13px;font-weight:600;">Inspect Logs &amp; Rollback</a>
    </div>
  `.trim()
  return { subject, text, html }
}

export function renderPasswordResetEmail(input: { url: string, minutes: number }): RenderedOpsEmail {
  const subject = 'Choose a new InfraHQ password'
  const text = `Someone asked for a new password for this InfraHQ account. The link works once, for ${input.minutes} minutes:\n\n${input.url}\n\nIf it was not you, ignore this mail. Your password stays as it is.`
  const html = `
    <div style="font-family:ui-sans-serif,system-ui,sans-serif;max-width:600px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;">
      <h2 style="margin:0 0 12px;color:#111827;">Choose a new password</h2>
      <p style="color:#4b5563;font-size:14px;">Someone asked for a new password for this InfraHQ account. The link works once, for ${input.minutes} minutes.</p>
      <a href="${escapeHtml(input.url)}" style="display:inline-block;margin-top:12px;padding:10px 16px;background:#f59e0b;color:#111827;text-decoration:none;border-radius:6px;font-size:13px;font-weight:700;">Choose a New Password</a>
      <p style="color:#4b5563;font-size:13px;margin-top:16px;">If it was not you, ignore this mail. Your password stays as it is.</p>
    </div>
  `.trim()
  return { subject, text, html }
}

export function renderTeamInviteEmail(input: {
  teamName: string
  role: string
  invitedBy: string
  acceptUrl: string
}): RenderedOpsEmail {
  const subject = `You are invited to join ${input.teamName} on InfraHQ`
  const text = `${input.invitedBy} invited you to join ${input.teamName} as ${input.role}. Accept your invite: ${input.acceptUrl}`
  const html = `
    <div style="font-family:ui-sans-serif,system-ui,sans-serif;max-width:600px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;">
      <p style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#d97706;margin:0 0 8px;">InfraHQ Workspace Invite</p>
      <h2 style="margin:0 0 12px;color:#111827;">Join ${escapeHtml(input.teamName)}</h2>
      <p style="color:#4b5563;font-size:14px;">${escapeHtml(input.invitedBy)} invited you to collaborate with role <strong>${escapeHtml(input.role)}</strong>.</p>
      <a href="${escapeHtml(input.acceptUrl)}" style="display:inline-block;margin-top:12px;padding:10px 16px;background:#f59e0b;color:#111827;text-decoration:none;border-radius:6px;font-size:13px;font-weight:700;">Accept Invitation</a>
    </div>
  `.trim()
  return { subject, text, html }
}

export function renderBudgetAlertEmail(input: {
  teamName: string
  projectedUsd: number
  budgetUsd: number
  pct: number
  actionTaken: string
}): RenderedOpsEmail {
  const subject = `[InfraHQ FinOps] ${input.teamName} projected spend reached ${input.pct}% ($${input.projectedUsd}/mo)`
  const text = `Projected monthly cloud spend ($${input.projectedUsd}) reached ${input.pct}% of your $${input.budgetUsd} budget. Action: ${input.actionTaken}`
  const html = `
    <div style="font-family:ui-sans-serif,system-ui,sans-serif;max-width:600px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;">
      <p style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#d97706;margin:0 0 8px;">InfraHQ FinOps Guardrail</p>
      <h2 style="margin:0 0 12px;color:#111827;">Projected Spend at ${input.pct}% of Budget</h2>
      <p style="color:#4b5563;font-size:14px;">Projected monthly spend is <strong>$${input.projectedUsd}</strong> against a monthly cap of <strong>$${input.budgetUsd}</strong>.</p>
      <p style="color:#111827;font-size:13px;"><strong>Action taken:</strong> ${escapeHtml(input.actionTaken)}</p>
    </div>
  `.trim()
  return { subject, text, html }
}
