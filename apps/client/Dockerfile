# ==============================================================================
# Larekmart - Storefront Client (Next.js 16) Dockerfile
# Hardened multi-stage build adhering to Docker Hardened Images (DHI) standards.
# ==============================================================================

ARG BASE_IMAGE=node:22-alpine
ARG BUILD_BASE_IMAGE=larekmart-base-node:latest
# For enterprise DHI environments: docker build --build-arg BASE_IMAGE=dhi.io/node:22 .

# Stage 1: Base build environment pre-configured with pnpm and turbo
FROM ${BUILD_BASE_IMAGE} AS base
ENV NEXT_TELEMETRY_DISABLED=1

# Stage 2: Turbo pruning to isolate workspace
FROM base AS builder
WORKDIR /app
COPY . .
RUN turbo prune client --docker

# Stage 3: Install dependencies and compile Next.js
FROM base AS installer
WORKDIR /app
COPY --from=builder /app/out/json/ .
COPY --from=builder /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN pnpm install --frozen-lockfile

COPY --from=builder /app/out/full/ .

ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_API_GATEWAY_URL

ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=${NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY}
ENV NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=${NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY}
ENV NEXT_PUBLIC_API_GATEWAY_URL=${NEXT_PUBLIC_API_GATEWAY_URL}

RUN pnpm db:generate
RUN pnpm --filter client build

# Stage 4: Development environment (hot-reload, dev dependencies; never used in production)
FROM installer AS development
WORKDIR /app
ENV NODE_ENV=development
ENV NEXT_TELEMETRY_DISABLED=1

# Security: Same unprivileged UID as the production runner
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd nextjs || adduser -u 1001 -S -G nodejs nextjs 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs nextjs 2>/dev/null || adduser --system --uid 1001 -G nodejs nextjs)
RUN chown -R nextjs:nodejs /app/apps/client
USER nextjs

WORKDIR /app/apps/client

EXPOSE 3002

# Source directories are bind-mounted by docker-compose.dev.yml for hot reload
CMD ["./node_modules/.bin/next", "dev", "--turbopack", "--port", "3002"]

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
ENV NEXT_TELEMETRY_DISABLED=1

# Security: Run as unprivileged system user
RUN (getent group nodejs || addgroup -g 1001 -S nodejs 2>/dev/null || addgroup --system --gid 1001 nodejs) && \
    (getent passwd nextjs || adduser -u 1001 -S -G nodejs nextjs 2>/dev/null || adduser --system --uid 1001 --ingroup nodejs nextjs 2>/dev/null || adduser --system --uid 1001 -G nodejs nextjs)
USER nextjs

COPY --from=installer --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=installer --chown=nextjs:nodejs /app/packages ./packages
COPY --from=installer --chown=nextjs:nodejs /app/apps/client ./apps/client

WORKDIR /app/apps/client

EXPOSE 3002
ENV PORT=3002
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:3002/ || exit 1
CMD ["./node_modules/.bin/next", "start", "-p", "3002"]
