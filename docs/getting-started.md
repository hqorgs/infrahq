# Getting Started with InfraHQ

InfraHQ is a multi-cloud PaaS control plane built on Stacks, Bun, STX, and Craft. Deploy Stacks, Laravel, Next.js, Nuxt, or Docker workloads to Hetzner, AWS, GCP, DigitalOcean, Vultr, Cloudflare, or your own SSH servers with zero seat tax and zero bandwidth markups.

## 1. Install & Boot Locally

```bash
bun install
bun scripts/generate-model-migrations.ts
./buddy dev
```

## 2. Connect Your Own HQ Services (Self-Dogfooding)

```bash
buddy hq:setup-self
buddy infra:doctor
```

## 3. Deploy Your First Project

```bash
buddy infra:deploy --project infrahq-web --branch main
```
