# Zero-Port-Forwarding Self-Hosting Guide

Deploy InfraHQ on a private server, home lab, Mac Mini, or VPC subnet without exposing ports `80`, `443`, or `22` to the public internet.

## Option 1: Cloudflare Tunnel (`cloudflared`)

1. Start InfraHQ bound strictly to loopback (`127.0.0.1:3000`), which `docker-compose.yml` does. See [Self-hosting](self-hosting.md) for the settings:

```bash
APP_KEY=$(openssl rand -hex 32) APP_URL=https://infra.example.com docker compose up -d
```

2. Create a Cloudflare Tunnel and point `infra.example.com` to `http://127.0.0.1:3000`:

```bash
cloudflared tunnel create infrahq
cloudflared tunnel route dns infrahq infra.example.com
cloudflared tunnel run --url http://127.0.0.1:3000 infrahq
```

3. Enable Cloudflare Access (OIDC / Passkey / Hardware Key) in front of `/dashboard/*` and `/api/*`, while keeping `/api/health` and `/api/webhooks/*` reachable for probes and GitHub/Stripe webhooks.

## Option 2: Tailscale Funnel & Tailnet-Only Mode

### Private Tailnet Only (Recommended for Internal Teams)

```bash
tailscale serve --bg --https=443 http://127.0.0.1:3000
```

Your InfraHQ control plane is now accessible at `https://<hostname>.<tailnet>.ts.net` with automatic Let's Encrypt TLS and WireGuard encryption, unreachable from the public internet.

### Selective Public Webhooks via Tailscale Funnel

If you want GitHub push-to-deploy webhooks while keeping the dashboard private:

```bash
tailscale funnel --bg --set-path=/api/webhooks 3000
```

## Option 3: WireGuard Bastion + Caddy Reverse Proxy

For multi-region private fleets with zero SaaS dependency:

1. Bind InfraHQ to the WireGuard interface IP, with `INFRAHQ_BIND=10.100.0.1:3000` for Docker Compose.
2. Configure Caddy on the WireGuard peer with automatic internal PKI or DNS-01 ACME certificates:

```caddyfile
infra.internal.example.com {
    reverse_proxy 10.100.0.1:3000
    header {
        Strict-Transport-Security "max-age=63072000; includeSubDomains; preload"
        X-Frame-Options "DENY"
        X-Content-Type-Options "nosniff"
    }
}
```

## Verifying Hardened Zero-Port Exposure

Run a port check from outside your network or verify local listeners:

```bash
lsof -iTCP -sTCP:LISTEN -nP | grep 3000
curl -sS https://infra.example.com/api/health
```

Expected: `3000` binds only to `127.0.0.1` or your WireGuard/Tailscale interface, and `/api/health` responds `200 OK` with `X-Request-Id` and strict CSP headers.
