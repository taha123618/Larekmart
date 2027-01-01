# ==============================================================================
# Larekmart - Vendor Service Dockerfile
# Hardened multi-stage build adhering to Docker Hardened Images (DHI) standards.
# ==============================================================================

ARG BASE_IMAGE=node:22-alpine
ARG BUILD_BASE_IMAGE=larekmart-base-node:latest

# Stage 1: Base build environment pre-configured with pnpm and turbo
FROM ${BUILD_BASE_IMAGE} AS base

# Stage 2: Turbo pruning to isolate workspace
FROM base AS builder
WORKDIR /app
COPY . .
RUN turbo prune vendor-service --docker

# Stage 3: Install dependencies and compile TypeScript
FROM base AS installer
WORKDIR /app
COPY --from=builder /app/out/json/ .
COPY --from=builder /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN pnpm install --frozen-lockfile

COPY --from=builder /app/out/full/ .
RUN pnpm turbo run db:generate --filter=@repo/vendor-db
# @repo/kafka -> @repo/opensearch -> @repo/types pull in @repo/product-db types,
# whose Prisma client is gitignored and must be generated before compilation.
RUN pnpm turbo run db:generate --filter=@repo/product-db
RUN pnpm turbo run build --filter=vendor-service...

# Stage 4: Development environment (hot-reload, dev dependencies; never used in production)
FROM installer AS development
WORKDIR /app
ENV NODE_ENV=development

# Security: Same unprivileged UID as the production runner
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd appuser || adduser -u 1001 -S -G nodejs appuser 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs appuser 2>/dev/null || adduser --system --uid 1001 -G nodejs appuser)
RUN chown -R appuser:nodejs /app/apps/vendor-service
USER appuser

WORKDIR /app/apps/vendor-service

EXPOSE 8020

# Source directories are bind-mounted by docker-compose.dev.yml for hot reload
CMD ["./node_modules/.bin/tsx", "watch", "src/main.ts"]

# Stage 5: Minimal hardened production runner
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
    (getent passwd appuser || adduser -u 1001 -S -G nodejs appuser 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs appuser 2>/dev/null || adduser --system --uid 1001 -G nodejs appuser)
USER appuser

COPY --from=installer --chown=appuser:nodejs /app/node_modules ./node_modules
COPY --from=installer --chown=appuser:nodejs /app/packages ./packages
COPY --from=installer --chown=appuser:nodejs /app/apps/vendor-service ./apps/vendor-service

WORKDIR /app/apps/vendor-service

EXPOSE 8020
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:8020/health || exit 1
CMD ["node", "--import", "tsx", "src/main.ts"]
