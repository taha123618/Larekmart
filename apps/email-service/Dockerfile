# ==============================================================================
# Larekmart - Email Service (Worker) Dockerfile
# Hardened multi-stage build adhering to Docker Hardened Images (DHI) standards.
# ==============================================================================

ARG BASE_IMAGE=node:20-alpine
ARG BUILD_BASE_IMAGE=larekmart-base-node:latest
# For enterprise DHI environments: docker build --build-arg BASE_IMAGE=dhi.io/node:20 .

# Stage 1: Base build environment pre-configured with pnpm and turbo
FROM ${BUILD_BASE_IMAGE} AS base

# Stage 2: Turbo pruning to isolate workspace
FROM base AS builder
WORKDIR /app
COPY . .
RUN turbo prune email-service --docker

# Stage 3: Install dependencies
FROM base AS installer
WORKDIR /app
COPY --from=builder /app/out/json/ .
COPY --from=builder /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN pnpm install --frozen-lockfile

COPY --from=builder /app/out/full/ .
RUN pnpm turbo run build --filter=email-service... || true

# Stage 4: Development environment (hot-reload, dev dependencies; never used in production)
FROM installer AS development
WORKDIR /app
ENV NODE_ENV=development

# Security: Same unprivileged UID as the production runner
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd nodejsuser || adduser -u 1001 -S -G nodejs nodejsuser 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs nodejsuser 2>/dev/null || adduser --system --uid 1001 -G nodejs nodejsuser)
RUN chown -R nodejsuser:nodejs /app/apps/email-service
USER nodejsuser

WORKDIR /app/apps/email-service

EXPOSE 8030

# Source directories are bind-mounted by docker-compose.dev.yml for hot reload
CMD ["./node_modules/.bin/tsx", "watch", "src/index.ts"]

# Stage 5: Minimal hardened production runner (clean runtime, no corepack/pnpm)
FROM ${BASE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production

# Security: Run as unprivileged system user
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd nodejsuser || adduser -u 1001 -S -G nodejs nodejsuser 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs nodejsuser 2>/dev/null || adduser --system --uid 1001 -G nodejs nodejsuser)
USER nodejsuser

COPY --from=installer --chown=nodejsuser:nodejs /app/node_modules ./node_modules
COPY --from=installer --chown=nodejsuser:nodejs /app/packages ./packages
COPY --from=installer --chown=nodejsuser:nodejs /app/apps/email-service ./apps/email-service

WORKDIR /app/apps/email-service

EXPOSE 8030

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:8030/health/live || exit 1
CMD ["node", "--import", "tsx", "src/index.ts"]
