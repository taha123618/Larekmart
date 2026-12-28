FROM node:26-alpine AS base
RUN npm install -g pnpm@9.15.4

FROM base AS builder
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json ./
COPY packages ./packages
COPY apps/commission-service ./apps/commission-service

RUN pnpm install --frozen-lockfile
RUN pnpm --filter commission-service build

# Stage 3: Development environment (hot-reload, dev dependencies; never used in production)
FROM builder AS development
WORKDIR /app
ENV NODE_ENV=development
RUN chown -R node:node /app/apps/commission-service
USER node

WORKDIR /app/apps/commission-service

EXPOSE 8022

# Source directories are bind-mounted by docker-compose.dev.yml for hot reload
CMD ["./node_modules/.bin/tsx", "watch", "src/index.ts"]

# Stage 4: Minimal hardened production runner
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8022

COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages ./packages
COPY --from=builder --chown=node:node /app/apps/commission-service/dist ./apps/commission-service/dist
COPY --from=builder --chown=node:node /app/apps/commission-service/package.json ./apps/commission-service/package.json
COPY --from=builder --chown=node:node /app/apps/commission-service/node_modules ./apps/commission-service/node_modules

USER node

EXPOSE 8022
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:8022/health || exit 1
CMD ["node", "apps/commission-service/dist/index.js"]
