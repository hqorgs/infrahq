# InfraHQ as one container: web server, API and scheduler on one SQLite file.
#
#   docker build -t infrahq .
#   docker run -p 3000:3000 -v infrahq:/data -e APP_KEY=$(openssl rand -hex 32) -e APP_URL=https://infra.example.com infrahq
#
# Keep APP_KEY: the stored cloud credentials cannot be read without it.
FROM oven/bun:1.4.4-alpine AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile --ignore-scripts

FROM oven/bun:1.4.4-alpine
WORKDIR /app
# git and ssh reach repositories and servers.
RUN apk add --no-cache git openssh-client && mkdir /data && chown bun:bun /app /data
COPY --from=deps --chown=bun:bun /app/node_modules ./node_modules
COPY --chown=bun:bun . .
# The number of the image's "bun" user, which Kubernetes can check is not root.
USER 1000:1000
ENV APP_ENV=production NODE_ENV=production PORT=3000 INFRAHQ_DB_PATH=/data/infrahq.sqlite
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "scripts/serve-production.ts"]
