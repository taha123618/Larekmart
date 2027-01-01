# ==============================================================================
# Larekmart - Media Service Dockerfile
# Hardened multi-stage build adhering to Docker Hardened Images (DHI) standards.
# ==============================================================================

ARG BASE_IMAGE=node:22-alpine
ARG BUILD_BASE_IMAGE=larekmart-base-node:latest
# For enterprise DHI environments: docker build --build-arg BASE_IMAGE=dhi.io/node:22 .

# Stage 1: Base build environment pre-configured with pnpm and turbo
FROM ${BUILD_BASE_IMAGE} AS base

# Stage 2: Turbo pruning to isolate workspace
FROM base AS builder
WORKDIR /app
COPY . .
RUN turbo prune media-service --docker

# Stage 3: Install dependencies
FROM base AS installer
WORKDIR /app
COPY --from=builder /app/out/json/ .
COPY --from=builder /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN pnpm install --frozen-lockfile

COPY --from=builder /app/out/full/ .
RUN pnpm --filter media-service db:generate
RUN pnpm turbo run build --filter=media-service... || true

# Stage 4: Development environment (hot-reload, dev dependencies; never used in production)
FROM installer AS development
WORKDIR /app
ENV NODE_ENV=development

# Security: Same unprivileged UID as the production runner
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd honojs || adduser -u 1001 -S -G nodejs honojs 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs honojs 2>/dev/null || adduser --system --uid 1001 -G nodejs honojs)
RUN chown -R honojs:nodejs /app/apps/media-service
USER honojs

WORKDIR /app/apps/media-service

EXPOSE 8013

# Source directories are bind-mounted by docker-compose.dev.yml for hot reload
CMD ["./node_modules/.bin/tsx", "watch", "src/server.ts"]

# Stage 5: Minimal hardened production runner (clean runtime, no corepack/pnpm)
FROM ${BASE_IMAGE} AS runner

# Security: apply latest OS security patches and remove build-only package managers (npm/corepack)
RUN apk upgrade --no-cache && \
    rm -rf /usr/local/lib/node_modules \
        /usr/local/bin/npm /usr/local/bin/npx \
        /usr/local/bin/pnpm /usr/local/bin/pnpx \
        /usr/local/bin/corepack
WORKDIR /app
ENV NODE_ENV=production

# Security: Run as unprivileged system user
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd honojs || adduser -u 1001 -S -G nodejs honojs 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs honojs 2>/dev/null || adduser --system --uid 1001 -G nodejs honojs)
USER honojs

COPY --from=installer --chown=honojs:nodejs /app/node_modules ./node_modules
COPY --from=installer --chown=honojs:nodejs /app/packages ./packages
COPY --from=installer --chown=honojs:nodejs /app/apps/media-service ./apps/media-service

WORKDIR /app/apps/media-service

EXPOSE 8013

# Migrations run via `node dist/db/migrate.js` before start in deployments.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:8013/health || exit 1
CMD ["node", "dist/server.js"]
