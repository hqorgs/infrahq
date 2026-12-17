# InfraHQ Domain Context

## Purpose
InfraHQ is an open-source, multi-cloud infrastructure monitoring, inventory, security posture, and cost cockpit for teams running workloads across **AWS**, **Google Cloud (GCP)**, and **Hetzner Cloud** (plus Cloudflare and SSH/bare-metal hosts).

## Ubiquitous Language
- **Team**: A workspace owning cloud connections, discovered resources, alert rules, incidents, API keys, and billing limits.
- **CloudAccount**: An encrypted credential binding to one cloud provider (`aws`, `gcp`, `hetzner`, `cloudflare`, `ssh`). Read-only by default; opt-in write actions require explicit account consent and `resources.operate` RBAC permission.
- **InfraResource**: Any normalized infrastructure asset discovered across clouds (`compute`, `database`, `bucket`, `kubernetes`, `serverless`, `loadbalancer`, `dns`, `cdn`, `volume`, `firewall`, `network`, `ip`).
- **MetricSample**: Time-series utilization telemetry (`cpu_pct`, `mem_pct`, `net_in_bps`, `net_out_bps`, `disk_read_iops`, `disk_write_iops`) sampled per resource.
- **CostSnapshot**: Normalized spend attribution (USD cents) by provider, account, service, and region, with monthly forecast and anomaly score.
- **PostureFinding**: An automated security, backup, encryption, or idle-cost finding across AWS, GCP, and Hetzner.
- **AlertRule / Incident**: Cross-cloud threshold or spend-anomaly rule that opens trackable incidents and routes notifications (Email, Webhook, Slack/Discord, StatusHQ).

## Rejected Terms
- Avoid "server" for generalized inventory (use **Resource**; reserve "compute" for VMs/containers/serverless).
- Avoid "agent" for cloud polling (InfraHQ is agentless by default via native `ts-cloud` APIs).
