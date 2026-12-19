#!/usr/bin/env sh
# InfraHQ 45-Second Bare-Metal Ubuntu 24.04 VPS Installer (#628)
# Usage: curl -fsSL https://infrahq.org/install.sh | sh
set -eu

INSTALL_DIR="${INFRAHQ_DIR:-/opt/infrahq}"
echo "[infrahq] Installing prerequisites (Bun, git, curl)..."
if ! command -v bun >/dev/null 2>&1; then
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
fi

if [ ! -d "$INSTALL_DIR/.git" ]; then
  git clone --depth 1 https://github.com/hqorgs/infrahq.git "$INSTALL_DIR"
else
  git -C "$INSTALL_DIR" pull --ff-only
fi

cd "$INSTALL_DIR"
bun install --frozen-lockfile --ignore-scripts

if [ ! -f .env ]; then
  cp .env.example .env
  APP_KEY_GEN="$(openssl rand -hex 32 2>/dev/null || bun -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  printf "\nAPP_ENV=production\nAPP_KEY=%s\n" "$APP_KEY_GEN" >> .env
fi

bun app/Commands/MigrateVerifyModels.ts
echo "[infrahq] Verified 100% model-driven migrations. Start with: cd $INSTALL_DIR && bun run dev"
