/**
 * Runs one AWS job with one account's credentials, in a process of its own.
 *
 * ts-cloud's AWS clients read credentials from the process environment. In the
 * server that environment is shared by every request, so setting it for one
 * team would hand that identity to whatever else runs at the same moment. Here
 * it belongs to a single job, which arrives on stdin and never on the command
 * line.
 */
import type { AwsJob } from '../Services/AwsAccountRunner'

const job = await Bun.stdin.json() as AwsJob

for (const name of Object.keys(process.env)) {
  if (name.startsWith('AWS_'))
    delete process.env[name]
}
process.env.AWS_EC2_METADATA_DISABLED = 'true'

if (job.access.kind === 'keys') {
  // No home directory: a key that is refused must not fall back to a profile.
  process.env.HOME = '/nonexistent'
  process.env.AWS_ACCESS_KEY_ID = job.access.keys.accessKeyId
  process.env.AWS_SECRET_ACCESS_KEY = job.access.keys.secretAccessKey
  if (job.access.keys.sessionToken)
    process.env.AWS_SESSION_TOKEN = job.access.keys.sessionToken
}
else {
  process.env.AWS_PROFILE = job.access.profile
}

async function run(): Promise<unknown> {
  const { collectAwsAccount, EC2Client } = await import('@stacksjs/ts-cloud')
  if (job.type === 'collect') {
    return collectAwsAccount({
      label: job.label,
      regions: job.regions,
      includeSpend: true,
      ...(job.access.kind === 'profile' ? { profile: job.access.profile } : {}),
    })
  }

  const ec2 = new EC2Client(job.region)
  switch (job.type) {
    case 'reboot': return ec2.rebootInstances([job.target])
    case 'poweron': return ec2.startInstances([job.target])
    case 'poweroff': return ec2.stopInstances([job.target])
    case 'terminate': return ec2.terminateInstances([job.target])
    case 'snapshot': return ec2.createImage({ InstanceId: job.target, Name: job.name, NoReboot: true })
    case 'delete-volume': return ec2.deleteVolume(job.target)
    case 'delete-security-group': return ec2.deleteSecurityGroup(job.target)
    case 'close-port':
      return ec2.revokeSecurityGroupIngress({
        GroupId: job.target,
        IpPermissions: [{ IpProtocol: 'tcp', FromPort: job.port, ToPort: job.port, IpRanges: [{ CidrIp: '0.0.0.0/0' }] }],
      })
  }
}

try {
  const data = await run()
  await Bun.write(Bun.stdout, JSON.stringify({ ok: true, data: data ?? null }))
}
catch (error) {
  await Bun.write(Bun.stdout, JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
}
process.exit(0)
