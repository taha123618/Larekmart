# ==============================================================================
# Larekmart - Cart Service Dockerfile (Production Optimized)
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
RUN turbo prune cart-service --docker

# Stage 3: Install dependencies and build production assets
FROM base AS installer
WORKDIR /app
COPY --from=builder /app/out/json/ .
COPY --from=builder /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN pnpm install --frozen-lockfile

COPY --from=builder /app/out/full/ .
# Ensure production compilation completes and exits successfully
RUN pnpm db:generate
RUN pnpm turbo run build --filter=cart-service...

# Stage 4: Development environment (hot-reload, dev dependencies; never used in production)
FROM installer AS development
WORKDIR /app
ENV NODE_ENV=development

# Security: Same unprivileged UID as the production runner
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd expressjs || adduser -u 1001 -S -G nodejs expressjs 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs expressjs 2>/dev/null || adduser --system --uid 1001 -G nodejs expressjs)
RUN chown -R expressjs:nodejs /app/apps/cart-service
USER expressjs

WORKDIR /app/apps/cart-service

EXPOSE 8009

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
ENV NODE_ENV=${NODE_ENV:-production} \
    PORT=${PORT:-8009} \
    MONGO_URI=${MONGO_URI:-mongodb://root:example@mongo:27017/cart_db?authSource=admin}

# Security: Run as unprivileged system user
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd expressjs || adduser -u 1001 -S -G nodejs expressjs 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs expressjs 2>/dev/null || adduser --system --uid 1001 -G nodejs expressjs)
USER expressjs

# Copy runtime dependencies and compiled source distribution
COPY --from=installer --chown=expressjs:nodejs /app/node_modules ./node_modules
COPY --from=installer --chown=expressjs:nodejs /app/packages ./packages
COPY --from=installer --chown=expressjs:nodejs /app/apps/cart-service ./apps/cart-service

WORKDIR /app/apps/cart-service

EXPOSE 8009

# Production optimization: Run pure compiled javascript with node
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:8009/health || exit 1
CMD ["node", "dist/index.js"]
