# InfraHQ Domain Context

## Purpose
InfraHQ is an open-source, multi-cloud deployment, BYOC server management, serverless control plane, FinOps, and security posture platform across **AWS**, **Google Cloud (GCP)**, **Hetzner Cloud**, **Cloudflare**, **DigitalOcean**, **Vultr**, and **SSH/bare-metal hosts**. It competes directly with Laravel Forge, Laravel Vapor, Laravel Cloud, Vercel, and Netlify while unifying the full HQ Suite (BugHQ, LogHQ, StatusHQ, CommsHQ, AnalyticsHQ, StorageHQ, SearchHQ, ProjectsHQ, HQ.support, MapsHQ, ReportsHQ, and HQOrgs).

## Ubiquitous Language
- **Workspace / Team**: A tenant owning cloud accounts, projects, environments, deployments, servers, databases, secrets, deploy freezes, alert rules, HQ connections, audit logs, and billing limits.
- **CloudAccount**: An AES-256-GCM HKDF-encrypted credential binding to one cloud provider (`aws`, `gcp`, `hetzner`, `cloudflare`, `digitalocean`, `vultr`, `ssh`). Read-only by default; opt-in write actions require explicit account consent and RBAC permission.
- **Project & Environment**: A Git-backed or CLI application with production, staging, and ephemeral PR preview environments supporting atomic immutable deployments, instant 1-click rollbacks, auto-scaling, hibernation, and deployment protection.
- **Server & Site**: A Forge-style BYOC compute host provisioned and hardened via `@stacksjs/ts-cloud`, running multi-site `rpx`/Caddy/Nginx reverse proxies, on-demand TLS, systemd daemons, cron heartbeats, and managed backups.
- **InfraResource**: Any normalized infrastructure asset discovered across clouds (`compute`, `database`, `bucket`, `kubernetes`, `serverless`, `loadbalancer`, `dns`, `cdn`, `volume`, `firewall`, `network`, `ip`).
- **PostureFinding & DeployFreeze**: Automated security, backup, encryption, or idle-cost findings plus scheduled freeze windows that gate production deployments.
- **HqConnection**: A federated `@stacksjs/hq/service` connection linking an InfraHQ workspace or project to BugHQ, LogHQ, StatusHQ, CommsHQ, AnalyticsHQ, StorageHQ, SearchHQ, ProjectsHQ, HQ.support, or MapsHQ.

## Rejected Terms
- Never use em-dashes or separator en-dashes in user-visible copy.
- Avoid "agent" for cloud polling (InfraHQ is agentless by default via native `@stacksjs/ts-cloud` APIs).
