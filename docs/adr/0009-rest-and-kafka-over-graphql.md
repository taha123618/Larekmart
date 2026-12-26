# ADR 0009: REST + Kafka Contracts over GraphQL for Client-Facing APIs

## Status

Accepted

## Context

Larekmart exposes 28 backend microservices behind a single Fastify API Gateway and three frontends (Customer Storefront Next.js, Admin Dashboard Next.js, Seller Dashboard Nuxt). The platform needs a coherent API contract strategy across synchronous client-to-platform traffic and asynchronous service-to-service integration.

Candidates considered:

1. **GraphQL gateway** federating or stitching schemas across microservice domains.
2. **REST over the API Gateway** with typed Zod contracts plus **Kafka events** for all cross-service integration.

The existing platform already runs option 2 in production: every backend service exposes REST resources, `api-gateway` owns authentication, authorization, header sanitization, adaptive rate limiting, in-flight bulkheads, circuit breaking, and path-based reverse proxying (`public.routes.ts`, `authenticated.routes.ts`, `admin.routes.ts`), and shared Zod event contracts live in `@repo/types`. The gateway also provides purpose-built read-model aggregation endpoints (`GET /api/v1/home`, inventory edge routes) that collapse multi-resource storefront reads into single requests.

No `graphql`, `@apollo/*`, or schema federation dependency is installed in the monorepo.

## Decision

Larekmart standardizes on **REST (API Gateway) + Kafka event contracts** and does **not** introduce a GraphQL gateway:

- Client-facing synchronous APIs are RESTful JSON endpoints behind `api-gateway`, validated with Zod (`strict()`), documented in `docs/API.md`, and served with per-route rate limits and security headers.
- Cross-service reads beyond a service's own database are served from pre-computed read models (catalog, search index) or aggregated at the gateway/edge (`/api/v1/home`, inventory edge), never via federated GraphQL resolvers.
- Cross-service writes and side effects flow strictly through Kafka (`@repo/kafka`, typed events in `@repo/types`), preserving the async integration rule in ADR 0001.
- New storefront views that need multiple resources should add a purpose-built aggregation endpoint at the gateway rather than composing many client round-trips.

## Consequences

### Positive

- **Single security perimeter**: Clerk JWT verification, RBAC, rate limiting, bulkheads, circuit breaking, and Prometheus route-label normalization apply uniformly to REST routes.
- **No resolver fan-out**: GraphQL resolvers would either call other services over HTTP (violating ADR 0001) or read foreign databases directly (violating data ownership); REST + read models keep service boundaries intact.
- **Predictable caching and observability**: HTTP status semantics, `x-request-id`, per-route metrics, and edge caching work out of the box without GraphQL query-cost analysis or persisted-query infrastructure.
- **Smaller dependency and runtime surface**: No schema gateway runtime, no N+1 dataloader layer, and no federation versioning overhead.

### Negative

- Clients needing many resources may require multiple requests; mitigated by gateway aggregation endpoints and server components that fetch in parallel.
- Field-level selection is fixed per endpoint; new fields require versioned REST responses or additive fields.

### Revisit Conditions

Re-evaluate a GraphQL layer only if all of the following hold:

- Mobile or third-party clients require flexible field selection across many domains concurrently.
- Aggregation endpoints become a measured development bottleneck or over-fetch bottleneck (payload or round-trip metrics).
- A federation strategy exists that respects ADR 0001 (no synchronous service-to-service HTTP) and data ownership (no cross-service database access).
