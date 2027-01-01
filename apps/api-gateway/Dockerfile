# ==============================================================================
# Larekmart - API Gateway Dockerfile (Production Hardened)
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
RUN turbo prune api-gateway --docker

# Stage 3: Install dependencies and build production assets
FROM base AS installer
WORKDIR /app
COPY --from=builder /app/out/json/ .
COPY --from=builder /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

COPY --from=builder /app/out/full/ .
RUN pnpm db:generate
RUN pnpm turbo run build --filter=api-gateway...

# Stage 4: Development environment (hot-reload, dev dependencies; never used in production)
FROM installer AS development
WORKDIR /app
ENV NODE_ENV=development

# Security: Same unprivileged UID as the production runner
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd fastifyjs || adduser -u 1001 -S -G nodejs fastifyjs 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs fastifyjs 2>/dev/null || adduser --system --uid 1001 -G nodejs fastifyjs)
RUN chown -R fastifyjs:nodejs /app/apps/api-gateway
USER fastifyjs

WORKDIR /app/apps/api-gateway

EXPOSE 8080

# Source directories are bind-mounted by docker-compose.dev.yml for hot reload
CMD ["./node_modules/.bin/tsx", "watch", "src/index.ts"]

# Stage 5: Minimal hardened production runner (clean runtime, no corepack/pnpm)
FROM ${BASE_IMAGE} AS runner

# Security: apply latest OS security patches and remove build-only package managers (npm/corepack)
RUN apk upgrade --no-cache && \
    rm -rf /usr/local/lib/node_modules \
        /usr/local/bin/npm /usr/local/bin/npx \
        /usr/local/bin/pnpm /usr/local/bin/pnpx \
        /usr/local/bin/corepack
WORKDIR /app

# Core runtime environment configurations
ENV NODE_ENV=production \
    PORT=8090 \
    HOST=0.0.0.0

# Security: Run as unprivileged system user
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd fastifyjs || adduser -u 1001 -S -G nodejs fastifyjs 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs fastifyjs 2>/dev/null || adduser --system --uid 1001 -G nodejs fastifyjs)
USER fastifyjs

# Copy runtime dependencies and compiled source distribution
COPY --from=installer --chown=fastifyjs:nodejs /app/node_modules ./node_modules
COPY --from=installer --chown=fastifyjs:nodejs /app/packages ./packages
COPY --from=installer --chown=fastifyjs:nodejs /app/apps/api-gateway ./apps/api-gateway

WORKDIR /app/apps/api-gateway

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:8080/health/live || exit 1

# Production optimization: Run pure compiled javascript with node
CMD ["node", "dist/index.js"]
