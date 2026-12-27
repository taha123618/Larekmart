# AGENTS.md — apps/support-service

Scope: `apps/support-service` only. Root rules still apply — start there.

## What this service is

NestJS 11 microservice running with the Fastify platform adapter (`@nestjs/platform-fastify`) on port 8025.
It provides enterprise customer, seller, and administrator support ticket management, SLA policies, escalation policies, internal notes and public replies with media attachments, agent assignment queues, workload views, resolution analytics, Kafka event notifications, and Socket.IO real-time event broadcasting.

**Crucial Separation of Concerns:**

- `support-service`: Owns support ticket state, workflows, SLAs, assignments, history, and ticket messages.
- `chat-service`: Owns live message transport for real-time customer conversations.
- `media-service`: Owns attachment storage; `support-service` references uploaded media URLs and metadata.

## Architecture & Layers

- `src/main.ts` — NestJS bootstrap running FastifyAdapter on port 8025 with CORS, WAL LSN tracking, and Socket.IO gateway initialization.
- `src/config/env.ts` — Zod validated configuration (`PORT=8025`, `DATABASE_URL`, `REDIS_URL`, `KAFKA_BROKERS`, `GATEWAY_INTERNAL_SECRET`).
- `src/database/` — Global `DatabaseModule` with lifecycle-managed `PrismaService` backed by `@repo/support-db`.
- `src/kafka/` — `KafkaModule` and `KafkaService` publishing typed events using the `{ value: payload }` envelope.
- `src/redis/` — `RedisModule` and `RedisService` caching ticket data via `@repo/redis`.
- `src/realtime/` — `RealtimeModule` and `RealtimeService` using Socket.IO backed by a unified Redis Pub/Sub channel (`support:realtime:events`) for live queue, assignment, and ticket updates synchronized across horizontal Kubernetes pods.
- `src/common/` —
  - `guards/`: `AuthGuard` (`x-user-id` validated against trusted gateway in production), `AdminGuard` (`role === "admin" / "super_admin"` or `isSuper` with timing-safe gateway check).
  - `filters/`: `HttpExceptionFilter` ensuring RFC-compliant and consistent `{ message, errors }` responses.
- `src/modules/` —
  - `tickets/`: `TicketsService`, `TicketsController`, `AdminTicketsController`, `TicketsModule` handling ticket creation, retrieval, updates, messages, assignments, escalations, and analytics.
  - `categories/`: `CategoriesService`, `CategoriesController`, `CategoriesModule` managing ticket categories.
  - `sla/`: `SlaService`, `SlaController`, `SlaModule` managing SLA policies.
  - `ai/`: AI Support Assistant module (see below).
- `src/observability/metrics.ts` — service Prometheus registry (`createMetricsRegistry("support-service")`) exposed through `/metrics`.
- `src/health/` — `HealthController` providing `/health`, `/ready`, and `/metrics`.

## AI Support Module (`src/modules/ai/`)

Zero-dependency, multi-provider AI assistant layered onto the deterministic knowledge base. All provider calls use raw `fetch` (no SDK dependencies) and every credential is environment-driven (`ai.config.ts`).

- `ai.config.ts` — env parsing/merging (`AI_PROVIDER`, `AI_FALLBACK_PROVIDERS`, `AI_API_KEY`/`AI_MODEL`/`AI_BASE_URL`, `ANTHROPIC_*`, `GEMINI_*`, timeouts, retries, tokens, temperature, rate limits, quotas, cache/conversation TTLs, history cap, optional per-1K-token pricing). Providers are active only when both API key and model are set.
- `providers/` — `AiProviderAdapter` abstraction with `OpenAiCompatibleAdapter` (JSON + SSE streaming), `AnthropicAdapter`, and `GeminiAdapter`; shared retry/backoff helpers (`http.ts`) and typed errors (`AiProviderError`, `AiProviderUnavailableError`, `AiRateLimitExceededError`, `AiQuotaExceededError`).
- `ai-provider.service.ts` — provider facade: ordered primary + fallback chain, per-request timeout/retry, streaming (`streamChat`) and non-streaming (`completeChat`) completion, back-compat `answerQuestion`.
- `retrieval/` — `knowledge-base.ts` (curated FAQ/knowledge items) and `knowledge-retrieval.service.ts` (keyword + token-overlap scoring, `evaluate()` for offline retrieval metrics, `normalizeQueryForCache()`).
- `prompts.ts` — versioned prompt (`SUPPORT_PROMPT_VERSION`), system prompt with retrieved context, `buildSupportMessages` with history window, system-prompt leak detection.
- `safety/ai-safety.service.ts` — input normalization + prompt-injection rules, output sanitization, stream-chunk sanitization, audit-query redaction (emails, order refs, phones).
- `ai-usage.service.ts` — per-identity (hashed) rate limits, daily token quota, response cache, single-flight de-duplication, and per-identity conversation history. Uses Redis when available and bounded in-memory fallback otherwise.
- `ai-identity.ts` — derives identity from gateway-verified `x-user-id`, else trusted client IP (never `x-forwarded-for`).
- `ai-support.service.ts` — orchestration pipeline: rate limit/quota → safety screen → context hints + KB retrieval → history resolution → cache → LLM (stream or single-flight) → output validation → deterministic KB fallback. Maintains zero-seeded metrics (`AiSupportMetrics`), MLOps status (`AiSupportMlopsStatus`), token/cost accounting, and Prometheus counters/histograms/gauges.
- `ai-support.controller.ts` — public `POST /api/v1/support/ai/chat` and SSE `POST /api/v1/support/ai/chat/stream` (rate-limit/quota → `429` with `Retry-After`; validation → `400`).
- `admin-ai-support.controller.ts` — admin-only `GET /api/v1/admin/support/ai/metrics` and `GET /api/v1/admin/support/ai/mlops/status` (`AuthGuard` + `AdminGuard`).
- `ai-support.module.ts` — wires controllers/providers and the `AI_CONFIG` token; exported from `AppModule`.

## API Endpoints

- Authenticated Endpoints (`AuthGuard`):
  - `POST /api/v1/support/tickets` — Create a support ticket (customer, seller, admin).
  - `GET /api/v1/support/tickets` — List tickets with filtering, pagination, and role-based scoping.
  - `GET /api/v1/support/tickets/:id` — Get ticket details, messages (internal notes redacted for non-admins), assignments, and history.
  - `POST /api/v1/support/tickets/:id/messages` — Add a message or internal note (internal notes restricted to staff/admins).
  - `PATCH /api/v1/support/tickets/:id` — Update ticket status or metadata.
  - `GET /api/v1/support/categories` — List active ticket categories.

- Admin Endpoints (`AuthGuard`, `AdminGuard`):
  - `POST /api/v1/admin/support/tickets/:id/assign` — Assign ticket to an agent / support team.
  - `POST /api/v1/admin/support/tickets/:id/escalate` — Escalate ticket to specialized team (e.g. ESCALATIONS).
  - `GET /api/v1/admin/support/analytics` — Agent workload, queue distribution, and SLA resolution metrics.
  - `GET /api/v1/admin/support/sla-policies` — List SLA policies.
  - `POST /api/v1/admin/support/sla-policies` — Create/update SLA policy.
  - `GET /api/v1/admin/support/ai/metrics` — AI assistant performance metrics (admin only).
  - `GET /api/v1/admin/support/ai/mlops/status` — AI model/prompt version, provider chain, tokens, cost, drift status (admin only).

- Public AI Assistant Endpoints (gateway routes only `/api/v1/support/ai/chat*`, rate-limited):
  - `POST /api/v1/support/ai/chat` — Answer a customer question (`AiSupportMessageSchema` → `AiSupportResponse`).
  - `POST /api/v1/support/ai/chat/stream` — Same contract streamed as SSE (`meta`, `delta`, `done`, `error` events).

## Kafka Events

- **Produced:**
  - `support.ticket.created`
  - `support.ticket.assigned`
  - `support.ticket.updated`
  - `support.ticket.resolved`
- **Consumed (`SupportConsumerService`):**
  - `return.rejected` — Automatically provisions arbitration ticket for customer appeal.
  - `dispute.created` — Automatically creates mediation ticket for buyer-seller disputes.
  - `fraud.case.escalated` — Automatically generates critical security investigation ticket.

## Testing & Quality Gates

```bash
# Run 14-test integration and SLA suite
pnpm --filter support-service test

# Run unit suites (includes AI support + AI engine/provider/safety tests)
pnpm --filter support-service test:unit

# TypeScript type check
pnpm --filter support-service check-types
```

## Environment Notes

- CORS uses `CORS_ORIGIN` (alongside existing `ALLOWED_ORIGINS`).
- Direct Clerk Bearer token verification may be configured with commented `CLERK_JWT_KEY` / `CLERK_JWT_HMAC_KEY` overrides in `.env.example`; never commit real values.
- AI env vars are documented with placeholders in `.env.example`; without provider keys the service runs in deterministic knowledge-base mode (`degraded: true` on LLM-path fallbacks is not reported when no provider is configured).
