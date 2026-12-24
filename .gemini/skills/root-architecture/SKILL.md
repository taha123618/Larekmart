---
name: root-architecture
description: Use when you need to understand Larekmart's overall system design, service responsibilities, how data flows between workspaces, or where a piece of functionality lives before making changes.
---

# Root architecture

**Larekmart** is a production-grade microservices e-commerce platform for market place like: amazon,daraz,ALiexpress,ALibaba and other , built in a pnpm + Turborepo
monorepo. This skill is the orientation map; deep detail is in `docs/ARCHITECTURE.md`.

## Mental model

- **Three frontends** own all user interaction and route through the centralized API Gateway:
  `client` (storefront, :3002), `admin` (dashboard, :3003), and `seller` (merchant dashboard, :3004).
- **One API Gateway**:
  - `api-gateway` (:8080 / :8090) — Fastify 5 single public entrypoint reverse proxy, request correlation, Clerk session authentication, Redis rate limiting, circuit breaker, home aggregation (`/api/v1/home`), client header stripping, and internal secret injection.
- **Twenty-seven HTTP backend services & one headless worker (28 backend microservices in total)** own business logic and each owns its data:
  - `product-service` (:8000) — catalog, PostgreSQL via Prisma.
  - `order-service` (:8001) — orders, MongoDB via Mongoose (`Order`, `OutboxEvent`, `SagaEarlyAck`, `OrderIdempotency`).
  - `payment-service` (:8002) — Stripe, JazzCash, EasyPaisa, COD; durable PostgreSQL (`payment_db`) COD & reconciliation ledger + State Redis outbox.
  - `auth-service` (:8003) — Clerk user management; stateless.
  - `analytic-service` (:8004) — Go 1.27 (Chi), multithreaded Kafka ingestion (60+ topics), binary COPY batching (`pgx.CopyFrom`), ClickHouse OLAP, and REST metrics API.
  - `notification-service` (:8005) — Go 1.26 (Chi), multi-channel notifications (Email, SMS, Push, In-App), PostgreSQL (`notification_db`), Redis Pub/Sub, WebSockets.
  - `search-service` (:8006) — Fastify, full-text product search, autocomplete, facets; OpenSearch + Redis cache.
  - `inventory-service` (:8007) — Hono, PostgreSQL stock authority, atomic reservations, warehouse inventory, and Kafka events.
  - `recommendation-service` (:8008) — Python 3.12+ (FastAPI), collaborative & content filtering, pgvector embeddings, trending algorithms, Celery worker.
  - `cart-service` (:8009) — Express 5, authoritative MongoDB carts, guest-to-user merge, pricing estimates, TTL expiration reaper.
  - `catalog-service` (:8010) — Fastify 5, read-optimized product discovery (categories, brands, collections) over a Prisma catalog read model; storefront reads use `readPrisma` on the PostgreSQL replica (`:6432`) while writes use the primary, with LSN-aware Read-Your-Writes fallback.
  - `shipping-service` (:8011) — Koa, shipment lifecycle, carrier adapters (TCS/Leopards/DHL/FedEx), tracking, labels; PostgreSQL.
  - `user-service` (:8012) — Fastify 5, customer profiles, addresses, preferences; PostgreSQL via `@repo/user-db`.
  - `media-service` (:8013) — Hono 4, S3/MinIO object storage behind an `ObjectStorage` interface, Drizzle/PostgreSQL metadata, Redis-cached resolve, Sharp processing + cleanup workers.
  - `review-service` (:8014) — Fastify 5, product reviews, ratings, verified purchase checking, moderation, helpful voting, summary projections; PostgreSQL (`review_db`) via Drizzle ORM + Redis cache.
  - `wishlist-service` (:8015) — Fastify 5, saved products, multiple wishlists, guest-to-user merging, price drop & restock alerts; PostgreSQL (`wishlist_db`) via Drizzle ORM + Redis cache.
  - `promotion-service` (:8016) — Hono 4, centralized promotions, coupons, discount eligibility, budgets, checkout reservations, redemptions; PostgreSQL (`promotion_db`) via Drizzle ORM + Redis cache.
  - `tax-service` (:8017) — Fastify 5, jurisdiction-aware tax calculations, versioned tax rules, customer exemptions, checkout quotes, auditable snapshots, and provider adapters; MySQL (`tax_db`) via Drizzle ORM + Redis cache.
  - `return-service` (:8018) — Koa 2, multi-seller return & refund lifecycle orchestration: eligibility checks, partial-quantity returns, evidence media, warehouse inspection dispositions, return-shipment tracking, Stripe refund SAGA coordination, and transactional outbox; MySQL (`return_db`) via Drizzle ORM + Redis cache.
  - `pricing-service` (:8019) — Fastify 5, authoritative merchandise pricing, seller price lists (B2B & B2C), multi-currency conversion, tiered volume pricing, promotional discount composition, immutable quote snapshots, zero-drift Decimal.js engine, and audit history; PostgreSQL (`pricing_db`) via Drizzle ORM + Redis cache.
  - `vendor-service` (:8020) — NestJS 11 (Fastify), marketplace vendor registration, legal entities, KYB verification workflows, verification documents, and lifecycle status; PostgreSQL (`vendor_db`) via `@repo/vendor-db` + Redis cache.
  - `seller-service` (:8021) — Fastify 5, marketplace storefront configuration, custom slugs & branding, seller staff & permissions, operational settings, performance snapshots, and seller events; PostgreSQL (`seller_db`) via Drizzle ORM + Redis cache.
  - `commission-service` (:8022) — Fastify 5, marketplace commission plans, rule versioning, percentage & fixed fees, min/max limits, order item fee calculations, and settlement quote breakdowns; PostgreSQL (`commission_db`) via Drizzle ORM + Redis cache + Decimal.js.
  - `payout-service` (:8023) — NestJS 11 (Fastify), seller payouts, balanced append-only double-entry ledger, settlement batches, maturity holds, reserve holds, and provider reconciliation; PostgreSQL (`payout_db`) via Drizzle ORM + Redis cache + Decimal.js.
  - `fraud-service` (:8024) — Python 3.12+ (FastAPI), real-time risk scoring (0-100), Redis sliding-window velocity tracker (`ZSET`), explainable heuristic rules engine, scikit-learn anomaly detection (IsolationForest), fraud investigation cases & analyst decisions, fail-open/fail-closed policies; PostgreSQL (`fraud_db`) + Redis cache.
  - `support-service` (:8025) — NestJS 11 (Fastify), omnichannel customer/seller support tickets, categorization, agent queues, SLA deadline tracking, escalations, resolution analytics, and Socket.IO; PostgreSQL (`support_db`) via `@repo/support-db` + Redis cache.
  - `chat-service` (:8026) — Fastify 5, real-time buyer-seller messaging, live customer-to-support communications, Socket.IO multi-pod cluster with Redis adapter, presence, read receipts, and moderation; PostgreSQL (`chat_db`) via Drizzle ORM + Redis cache.
  - `email-service` — no HTTP; a Kafka worker that sends transactional email via Nodemailer.
- **Backend services never call each other over HTTP.** They integrate through Kafka
  topics (see `docs/EVENT-DRIVEN-ARCHITECTURE.md`).

## Where does X live?

| Need to change…                                               | Go to                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------ |
| Single entrypoint proxy, rate limits, routing, aggregation    | `apps/api-gateway`                                     |
| Storefront UI/UX, cart, checkout                              | `apps/client`                                          |
| Admin tables, forms, charts                                   | `apps/admin`                                           |
| Seller & Merchant dashboard, catalog, inventory, orders, chat | `apps/seller`                                          |
| Products/categories + product events                          | `apps/product-service`                                 |
| Orders, order analytics                                       | `apps/order-service`                                   |
| Stripe sessions, webhooks, Stripe sync                        | `apps/payment-service`                                 |
| User admin CRUD, `user.created`                               | `apps/auth-service`                                    |
| Notification orchestration, SMS, Push, In-App                 | `apps/notification-service`                            |
| Emails for user/order events                                  | `apps/email-service`                                   |
| Analytics ingestion, KPIs, daily aggregates                   | `apps/analytic-service`                                |
| Product search, autocomplete, facets, indexing                | `apps/search-service`                                  |
| Inventory availability, reservations, stock ledger            | `apps/inventory-service`                               |
| AI recommendations, embeddings, user interactions             | `apps/recommendation-service`                          |
| Cart persistence, items, coupons, merge engine                | `apps/cart-service`                                    |
| Product discovery, categories, brands, collections            | `apps/catalog-service`                                 |
| Shipments, rates, tracking, carrier adapters                  | `apps/shipping-service`                                |
| Customer profiles, addresses, preferences                     | `apps/user-service`                                    |
| Media uploads, variants, image processing                     | `apps/media-service`                                   |
| Product reviews, ratings, verified purchases, moderation      | `apps/review-service`                                  |
| Wishlists, saved products, guest merge, price-drop alerts     | `apps/wishlist-service`                                |
| Promotions, campaigns, coupons, discounts, budget holds       | `apps/promotion-service`                               |
| Tax calculation, rules, customer exemptions, audit logs       | `apps/tax-service`                                     |
| Returns, RMA, warehouse inspection, refund SAGA               | `apps/return-service`                                  |
| Merchandise pricing, price lists, multi-currency, quotes      | `apps/pricing-service`                                 |
| Marketplace vendors, legal entities, KYB verification         | `apps/vendor-service`                                  |
| Seller storefronts, staff permissions, seller settings        | `apps/seller-service`                                  |
| Commission plans, tier rules, item fees & quotes              | `apps/commission-service`                              |
| Seller payouts, double-entry ledger & settlement batches      | `apps/payout-service`                                  |
| Fraud assessment, risk scoring, analyst investigation cases   | `apps/fraud-service`                                   |
| Customer support tickets, SLA policies, escalations           | `apps/support-service`                                 |
| Real-time buyer-seller messaging, live chat, Socket.IO        | `apps/chat-service`                                    |
| Kafka client/producer/consumer helpers                        | `packages/kafka`                                       |
| Shared types, Zod schemas, Kafka payload types                | `packages/types`                                       |
| Telemetry, structured logging, health checks                  | `packages/monitoring`                                  |
| OpenSearch client, mappings, query builders                   | `packages/opensearch`                                  |
| Redis facade, key namespaces, slot tagging, locks, leases     | `packages/redis`                                       |
| Product/category DB schema                                    | `packages/product-db`                                  |
| Inventory DB schema and transactions                          | `packages/inventory-db`                                |
| Order persistence schema                                      | `packages/order-db`                                    |
| Cart persistence schema (Mongoose)                            | `packages/cart-db`                                     |
| Catalog read-model schema and read-replica routing            | `packages/catalog-db`                                  |
| Shipping schema, tracking events, labels                      | `packages/shipping-db`                                 |
| User profiles, addresses, preferences schema                  | `packages/user-db`                                     |
| Vendor business entity, KYB & member schema                   | `packages/vendor-db`                                   |
| Support tickets, messages, assignments, SLA schema            | `packages/support-db`                                  |
| TS/ESLint baselines                                           | `packages/typescript-config`, `packages/eslint-config` |

## Data ownership

Each service owns its store; never reach into another service's database. Cross-service
consistency is achieved by publishing events and letting the consumer react (eventual
consistency). E.g. a product change in Postgres is mirrored to Stripe via
`product.created`/`product.deleted` and indexed in OpenSearch and vector embeddings.

## Key flows

1. **Checkout:** client `POST /sessions/create-checkout-session` → Stripe session →
   client confirms → Stripe `checkout.session.completed` webhook → payment-service
   publishes `payment.successful` → order-service persists an Order and publishes
   `order.created` → email-service sends an order email AND recommendation-service
   ingests purchase interactions for collaborative filtering.
2. **User creation:** admin `POST /users` → auth-service creates the Clerk user →
   publishes `user.created` → email-service sends a welcome email.
3. **Product creation:** admin `POST /products` → product-service writes Prisma →
   publishes `product.created` → payment-service creates a Stripe product,
   search-service upserts the OpenSearch document, AND recommendation-service computes vector embeddings.
4. **Storefront Personalization:** client queries `GET /api/v1/recommendations/home` (or category/recently-viewed) with Clerk `userId` → returns multi-strategy shelves → customer views/clicks dispatch zero-throw telemetry events.
5. **Cash on Delivery (COD) & Multi-Carrier Shipping:** client queries `shipping-service` (`GET /rates?city=...`) for live courier quotes (TCS, Leopards, DHL) → submits `POST /orders/cod` directly to `order-service` → order-service persists the COD Order and publishes `order.created` → `shipping-service` provisions shipment tracking.
6. **Promotion & Coupon Redemption:** client/cart queries `POST /api/v1/promotions/validate` or creates a hold via `POST /api/v1/promotions/reservations` → checkout submits with `reservationId` → on order creation (`order.created`) or payment (`payment.successful`), `promotion-service` commits redemption and emits `promotion.redeemed` → email-service sends notification, analytic-service aggregates discount KPIs.
7. **Jurisdiction-Aware Tax Calculation & Auditable Snapshots:** client cart/checkout queries `POST /api/v1/tax/quote` for real-time estimated sales tax/VAT → on order placement, client calls `POST /api/v1/tax/calculate` or `order-service` consumes `order.created` → `tax-service` persists immutable calculation snapshots with line rates and rule versions (`tax.calculation.completed`) → on item returns, `POST /api/v1/tax/returns/quote` calculates exact proportional tax adjustments.
8. **Return & Refund SAGA Lifecycle:** customer requests return via client (`POST /api/v1/returns/orders/:orderId`) with evidence media → `return-service` verifies return window & item policy → emits `return.requested` → admin/seller approves (`POST /api/v1/admin/returns/:id/approve`) → emits `return.approved` & `return.shipment.requested` → `shipping-service` generates reverse logistics label → warehouse inspects items (`POST /api/v1/admin/returns/:id/inspect`) → emits `return.inspection.completed` (restocking in `inventory-service`) & `return.refund.requested` → `payment-service` executes Stripe refund → emits `payment.refund.succeeded` → `return-service` marks return `COMPLETED`, emits `return.completed` → `order-service` marks order `refunded`, `analytic-service` tracks return metrics, and `email-service` delivers refund confirmation receipt.
9. **Merchant Onboarding, KYB Verification & Storefront Lifecycle:** merchant registers legal business profile (`POST /api/v1/vendors`) and uploads KYB documents via presigned media URLs → requests verification (`vendor.verification.requested`) → compliance admin reviews and approves (`POST /api/v1/admin/vendors/:id/verify`) → `vendor-service` emits `vendor.verified` → `user-service` consumes event and promotes user profile `isSeller: true` → merchant creates customer storefront (`POST /api/v1/sellers`) → `seller-service` emits `seller.created` → storefront goes live with custom slug and policies (`/stores/[slug]`) → `api-gateway` injects `x-user-is-seller: true` into authenticated requests, enabling seller portal actions and multi-vendor product listings.
10. **Read-Your-Writes Consistency & LSN-Aware Replica Fallback:** When a client mutates state (`POST`, `PUT`, `PATCH`, `DELETE`), API Gateway registers an atomic 500ms Read-Your-Writes lease in Redis (`markReadYourWrites`) and injects `x-force-primary: true`. PostgreSQL-backed writers additionally return `x-db-lsn` (`pg_current_wal_lsn()`); the gateway caches it per client session (`markReadYourWritesWithLSN`). On ingress, the gateway checks RYW leases strictly on `GET`/`HEAD` requests to replica-backed services (`catalog-service`, `product-service`) for explicitly identified sessions (`authUserId`, `x-client-session-id`, or `x-guest-token` — never anonymous `req.ip`), and normalizes Prometheus route labels (`normalizeGatewayRoute`) to keep metric cardinality bounded. `catalog-service` detects the lease via `databaseContext`, bypasses stale Redis read caches, and compares the session LSN with the replica's `pg_last_wal_replay_lsn()`: while the replica lags, reads fail over to `prisma` (primary) instead of `readPrisma`. MongoDB-backed services (`order`, `cart`) rely on the 500ms time lease only.
11. **Distributed Outbox Sweeper Fencing & Heartbeat Isolation:** Horizontally scaled `order-service` pods elect an active outbox sweeper via `DistributedLeaderElector` over `@repo/redis` using decoupled asynchronous heartbeat renewal loops with monotonically increasing fencing tokens (`fencingToken`) to prevent heartbeat drift and duplicate Kafka dispatches.
12. **Mixed-Traffic Resilience Drill:** `infrastructure/chaos/flash-sale-mixed-traffic.yaml` runs a serial workflow whose `Parallel` branch applies order-plane latency (`order-service ↔ mongo`) **and** read-plane replica lag (`catalog-service → postgres-replica`) during flash-sale checkout, then a 60s `Suspend` observes recovery. Expected invariants: checkout fast-sheds with HTTP 503 + `Retry-After` (bulkhead/adaptive limits) rather than corrupting orders, and storefront reads fail over to the primary via the LSN guard with no stale-product regressions.
13. **Marketplace Commission & Balanced Seller Settlement Payout:** when an order is created, `commission-service` evaluates rule versions (`POST /api/v1/internal/commissions/quote`, `commission.calculated`) → upon payment confirmation (`payment.successful`), `commission.accrued` is emitted → `payout-service` records merchant escrow credit and platform commission revenue entries in the balanced append-only double-entry ledger (`ledger_entries`) → upon order delivery (`order.delivered`), maturity holds release escrow funds to `AVAILABLE_PAYOUT` → scheduled batch job (`POST /api/v1/internal/payouts/schedule`, `payout.scheduled`) dispatches disbursement via Stripe Connect/bank ACH adapter → provider webhook reconciliation (`payout.completed` / `payout.failed`) updates ledger state and emits notifications.
14. **Hyperscale Flash-Sale Fast-Claim & SKU-Keyed Micro-Batching:** during viral flash sales (50,000+ RPS), client submits `POST /api/v1/inventory/reservations` → `inventory-service` executes Redis Lua script `precheckAndClaim` in <1ms → responds immediately with `HTTP 202 Accepted` → dispatches `inventory.reservation.requested` to Kafka keyed by `${productId}:${variantId}` → dedicated batch worker consumes via `subscribeBatch()` in micro-batches (up to 50 items) → executes `batchReserveInventory()` multi-unit SQL decrement (`decrement: totalGroupQuantity`) against PgBouncer (`:6432`) → finalizes Redis claims, invalidates caches, and emits `inventory.reserved`. If database persistence fails, compensation rollback restores Redis stock counter and emits `inventory.reservation.failed`. See `docs/plans/hyperscale-flash-sale-architecture-hardening.md`.
15. **Probabilistic Edge, Cache & Analytics Primitives:** `@repo/redis` (`src/probabilistic.ts`) provides Redis HyperLogLog (`hllAdd`, `hllCount`, `hllMerge`), `BloomFilter`, `CuckooFilter` (deletable 2-choice fingerprint buckets), and `CountMinSketch` without external Redis modules. `api-gateway` (`src/resilience/edge-telemetry.ts`) tracks IP frequencies (CMS) and daily active visitors (HLL); `product-service` (`src/cache/catalog-cache.ts`, `src/utils/kafka.ts`) and `catalog-service` (`src/cache/catalog-cache.ts`) synchronize local `BloomFilter` negative-lookup guards across replicas via Redis Pub/Sub (`product:bloom:sync`, `catalog:bloom:sync`); `search-service` (`src/services/suggestion.service.ts`) tracks query frequencies (CMS) and suggestion IDs (Bloom); `promotion-service` (`src/services/promotion-probabilistic.ts`) uses `CuckooFilter` for coupon/reservation replay detection and `hllAdd`/`hllCount` for unique campaign users; `review-service` (`src/cache/review-cache.ts`) uses `CuckooFilter` for vote/report deduplication and HLL for unique reviewers/voters; `analytic-service` (`internal/ingestion/consumer.go`, `internal/cache/hll.go`, `/analytics/unique-views`) consumes `product.viewed` Kafka events into daily Redis HLLs; `fraud-service` (`app/redis/replay.py`, `app/redis/probabilistic.py`, `app/services/fraud_service.py`) enforces cluster-wide replay detection via atomic State Redis `SET NX EX` (`DistributedReplayGuard`, falling back to local `CuckooFilter` when Redis is unreachable) alongside HLL/CMS velocity tracking; and `recommendation-service` (`app/services/trending_sketch.py`, `app/messaging/consumers/event_consumer.py`) consumes `product.viewed` into `TrendingTopKSketch`.
16. **Dual-Redis Plane Isolation, Dynamic Kafka RF=3, Payment DB & Outbox Durability:** All stateful locks, idempotency leases, leader election, replay guards, and buffered payment events run on dedicated **State Redis** (`REDIS_STATE_URL`, port `6380`, `noeviction` + AOF, provisioned in Compose and Kubernetes `infrastructure/kubernetes/base/data/redis-state.yaml`), strictly isolated from volatile `allkeys-lru` Cache Redis (`REDIS_URL` / `REDIS_CACHE_URL`, port `6379`). Zero production paths invoke blocking `KEYS *` (using O(1) `@repo/redis` namespace versions or non-blocking `SCAN` + `UNLINK`). `packages/kafka/src/init-topics.ts` and `consumer.ts` auto-detect live cluster size via `describeCluster()` and configure `replicationFactor=3` with `min.insync.replicas=2` on 3+ brokers (`fromBeginning: false` by default, offset-safe DLQ error propagation). `inventory-service` relays failed publishes through `inventory_db.outbox_events` (`startInventoryOutboxRelay`, CDC-aware via `INVENTORY_OUTBOX_CDC_MODE`), and `payment-service` persists COD & reconciliation records durably in PostgreSQL `payment_db` (`src/db/payment-ledger.store.ts`) while buffering failed Kafka webhook/refund dispatches in State Redis (`payment:outbox:pending` / `payment:outbox:dead`) drained FIFO by `startPaymentOutboxSweeper`.

## Hyperscale Milestones (M1–M6)

The platform scales through six layered milestones. Load the relevant doc before changing any of these surfaces:

- **M1–M2 Data plane & resilience** — `docs/DATA-PLANE-SCALING.md`, `docs/SLO.md`: sharded Redis stock gatekeeper (`REDIS_STOCK_SHARD_URLS` / `REDIS_STOCK_SHARD_WEIGHTS`), PostgreSQL read replicas + PgBouncer connection budgets, inventory table partitioning, MongoDB sharding with sharded seller-order projection (`ORDER_SELLER_PROJECTION_ENABLED`), Kafka tiered retention (`KAFKA_TIER*_RETENTION_MS`), Karpenter/HPA/KEDA scaling, SLO recording/alert rules, and error-budget runbooks (`docs/runbooks/error-budget-burn.md`, `docs/runbooks/high-latency-p99.md`).
- **M3 Progressive delivery & evidence** — `docs/PROGRESSIVE-DELIVERY.md`, `docs/BENCHMARK-HARNESS.md`: gated canary (`infrastructure/kubernetes/delivery`), `scripts/rollback-deployment.sh`, staged benchmark harness and the honest evidence collector (never fabricate measurements; record runtime-validation-required status when live data is absent).
- **M4 Cells** — `docs/CELL-ARCHITECTURE.md`: cell-scoped namespaces and data planes, gateway routing (`CELLS_ENABLED`, `CELL_ID`, `CELL_ROUTING_TABLE` / `CELL_ROUTING_TABLE_PATH`, `x-cell-id` header), weighted rendezvous placement, cross-cell reconciliation, and Argo CD app-of-apps (`infrastructure/argocd`).
- **M5 Multi-region DR** — `docs/MULTI-REGION-DR.md`: active-passive regions `us-east-1` (cell-a) and `eu-west-1` (cell-b), gateway region routing (`REGIONS_ENABLED`, `REGION_ID`, `REGION_ROUTING_TABLE_PATH`, `x-region`), per-cell backups (`cell-postgres-backup`, `cell-mongodb-backup`), `scripts/region-failover.sh`, and `scripts/backup-restore-drill.sh`.
- **M6 Evidence & verification** — `docs/HYPERSCALE-VALIDATION-EVIDENCE.md`, `infrastructure/evidence/README.md`: evidence manifest/schema and the static verification gates (`verify-cells.mjs`, `verify-multi-region.mjs`, `verify-hyperscale-evidence.mjs`, `verify-ci-governance.mjs`, and the M1–M3 verify scripts).

## Before changing anything

1. Read `docs/ARCHITECTURE-AUDIT-LEDGER.md` to see verified-clean invariants and open P1/P2 backlog without re-scanning the monorepo.
2. Read the workspace `AGENTS.md` for the code you are editing.
3. Check `docs/DEPENDENCIES.md` if your change touches package boundaries or public APIs.
4. If you touch an event, update producers, consumers, `@repo/types`, and
   `docs/EVENT-DRIVEN-ARCHITECTURE.md` together.
5. If you add or change environment variables, update the owning `.env.example` (and root `.env.example` for shared infra) and keep local `.env` files append-only — never overwrite existing local values.

## Persistent Context Index & Hardened Architecture Invariants

Before scanning multiple services or packages, read these authoritative indexes first so you never re-audit already mapped modules:

- **`docs/CODEBASE-CONTEXT-INDEX.md`** — Zero-rescan map of all 32 apps, 17 packages, IaC stacks, CI workflows, verified guardrails, and known open hotspots (`W2-01`–`W2-29`).
- **`docs/ARCHITECTURE-FINDINGS-REPORT.md`** — Verified Wave-1 fixes (`F-01`–`F-11`) and ranked Wave-2 P0/P1/P2 backlog with exact `file:line` citations.
- **`docs/ARCHITECTURE-AUDIT-LEDGER.md`** — Chronological audit remediation ledger.

### Mandatory Cross-Cutting Invariants (CI-Enforced)

1. **Order Saga Atomicity & Crash-Safe Early ACKs**: `order-service` persists `pending_confirmation -> confirmed` + `OutboxEvent("order.confirmed")` inside a single MongoDB replica-set transaction (with standalone `confirmedOutboxDispatched: false` partial-index recovery sweeper) and consumes `SagaEarlyAck` via two-phase lease claim (`claimEarlyAck` -> persist Order -> `finalizeEarlyAck`).
2. **Partition-to-KEDA Scaling Ceiling**: Every KEDA `ScaledObject` `maxReplicaCount` must remain `<= getTopicPartitionCount(topic)` (`packages/kafka/tests/partition-keda-alignment.test.ts`).
3. **Tri-Runtime Event Contracts**: Changes to cross-language Kafka events must update `packages/kafka/src/init-schemas.ts` (14 Karapace subjects) and `packages/kafka/schemas/fixtures/cross-language-events.json`, validated across Node.js, Go, and Python (plain JSON + 5-byte Confluent wire format).
4. **CDC & Polling Outbox Parity**: Both Debezium CDC (`inventory_db`, `payout_db`) and polling outboxes enforce `acks=all`, `x-event-id` correlation headers, and symmetrical Alertmanager rules (`packages/kafka/tests/outbox-cdc-consistency.test.ts`).
5. **BoundedStateMap Caveat**: `BoundedStateMap.get()` reads local process RAM only and requires `.hydrate()` + cross-pod sync (or PostgreSQL/Redis Hash storage) — never use it unhydrated for authoritative multi-replica financial, governance, or RBAC state.
6. **Zero Direct Service-to-Service HTTP & 100% K8s Probe/Resource Compliance**: Enforced by `packages/kafka/tests/architecture-governance.test.ts`.
