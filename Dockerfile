# Multi-stage hardened production Dockerfile for InfraHQ (#626)
FROM oven/bun:1.4.4-alpine AS deps
WORKDIR /app
COPY package.json bun.lock* bunfig.toml ./
RUN bun install --frozen-lockfile --ignore-scripts

FROM oven/bun:1.4.4-alpine AS runtime
WORKDIR /app
RUN addgroup -S infrahq && adduser -S infrahq -G infrahq
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN mkdir -p database storage/logs storage/framework/runtime && chown -R infrahq:infrahq /app
USER infrahq
ENV APP_ENV=production NODE_ENV=production PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "run", "dev"]
