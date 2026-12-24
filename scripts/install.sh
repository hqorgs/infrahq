#!/usr/bin/env bash
# Installs InfraHQ on a Linux server, or updates it when run again.
#
#   curl -fsSL https://infrahq.org/install.sh | sudo INFRAHQ_URL=https://infra.example.com bash
#
# INFRAHQ_URL      the address people will open (http://localhost:3000)
# INFRAHQ_DIR      where the program goes (/opt/infrahq)
# INFRAHQ_VERSION  a release tag or branch (main)
#
# The state and its key stay in /var/lib/infrahq and /etc/infrahq/env. Back both
# up: without the key the stored cloud credentials cannot be read.
set -euo pipefail

main() {
  local dir="${INFRAHQ_DIR:-/opt/infrahq}" data=/var/lib/infrahq settings=/etc/infrahq/env
  local version="${INFRAHQ_VERSION:-main}" url="${INFRAHQ_URL:-http://localhost:3000}" bun_version=1.4.4

  say() { echo "[infrahq] $*"; }
  fail() { echo "[infrahq] $*" >&2; exit 1; }

  [ "$(uname -s)" = Linux ] || fail "This installs on Linux. For other systems see https://github.com/hqorgs/infrahq."
  [ "$(id -u)" = 0 ] || fail "Run this as root, for example with sudo."
  command -v systemctl >/dev/null || fail "This needs systemd. Use the container image instead."
  local tool
  for tool in git curl unzip openssl; do
    command -v "$tool" >/dev/null || fail "Install $tool first."
  done

  if [ "$(/usr/local/bin/bun --version 2>/dev/null || true)" != "$bun_version" ]; then
    say "Installing Bun $bun_version"
    curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash -s "bun-v$bun_version" >/dev/null
  fi

  id infrahq >/dev/null 2>&1 || useradd --system --home-dir "$data" --shell /usr/sbin/nologin infrahq
  install -d -o infrahq -g infrahq -m 750 "$data"
  install -d -m 755 "$(dirname "$settings")"

  say "Fetching InfraHQ ($version)"
  if [ -d "$dir/.git" ]; then
    git -C "$dir" -c safe.directory="$dir" fetch --depth 1 origin "$version"
    git -C "$dir" -c safe.directory="$dir" checkout --quiet --force FETCH_HEAD
  else
    git clone --quiet --depth 1 --branch "$version" https://github.com/hqorgs/infrahq.git "$dir"
  fi
  (cd "$dir" && /usr/local/bin/bun install --frozen-lockfile --ignore-scripts)
  chown -R infrahq:infrahq "$dir"

  if [ ! -f "$settings" ]; then
    say "Writing $settings"
    (umask 077 && cat >"$settings" <<SETTINGS
APP_ENV=production
NODE_ENV=production
APP_URL=$url
APP_KEY=$(openssl rand -hex 32)
PORT=3000
INFRAHQ_DB_PATH=$data/infrahq.sqlite
SETTINGS
    )
  fi

  cat >/etc/systemd/system/infrahq.service <<UNIT
[Unit]
Description=InfraHQ
After=network-online.target
Wants=network-online.target

[Service]
User=infrahq
WorkingDirectory=$dir
EnvironmentFile=$settings
ExecStart=/usr/local/bin/bun scripts/serve-production.ts
Restart=always
RestartSec=3
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --quiet infrahq
  systemctl restart infrahq

  say "Waiting for it to answer"
  local try
  for try in $(seq 60); do
    if curl -fsS -o /dev/null "http://127.0.0.1:3000/api/health" 2>/dev/null; then
      say "Running on port 3000. Create the first account at $url/auth/register"
      return
    fi
    sleep 1
  done
  fail "It did not answer. See: journalctl -u infrahq (after $try tries)"
}

# In a function, so that a download cut short runs nothing.
main "$@"
