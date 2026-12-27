# Architecture

Larekmart is a microservices e-commerce platform. This document describes the system
shape, component responsibilities, data ownership, and the flows that connect them.
For event payloads see [`EVENT-DRIVEN-ARCHITECTURE.md`](./EVENT-DRIVEN-ARCHITECTURE.md);
for the package graph see [`DEPENDENCIES.md`](./DEPENDENCIES.md);
for API endpoints see [`API.md`](./API.md);
for security policies see [`SECURITY.md`](./SECURITY.md);
for the zero-rescan context index, audit findings, and progressive scalability roadmap see [`CODEBASE-CONTEXT-INDEX.md`](./CODEBASE-CONTEXT-INDEX.md), [`ARCHITECTURE-FINDINGS-REPORT.md`](./ARCHITECTURE-FINDINGS-REPORT.md), and [`SCALABILITY-ROADMAP.md`](./SCALABILITY-ROADMAP.md);
for business & product requirements see [`BRD.md`](./BRD.md), [`PRD.md`](./PRD.md), [`FRD.md`](./FRD.md), [`TRD.md`](./TRD.md), [`MRD.md`](./MRD.md), [`DATA-STRATEGY.md`](./DATA-STRATEGY.md), and [`AI-EVALUATION-FRAMEWORK.md`](./AI-EVALUATION-FRAMEWORK.md);
for engineering standards see [`DEVOPS-SQA-STANDARDS.md`](./DEVOPS-SQA-STANDARDS.md) and [`AI-ENGINEERING-STANDARDS.md`](./AI-ENGINEERING-STANDARDS.md).

## Principles

1. **Frontends own interaction; services own logic and data.** The Next.js apps contain
   no business rules beyond presentation and validation.
2. **Database-per-service.** `product-service` owns PostgreSQL; `order-service` owns
   MongoDB. No service reads another's database.
3. **Asynchronous integration.** Services publish and consume Kafka events; they never
   call each other over HTTP. Consistency between services is eventual.
4. **Contracts are shared, not duplicated.** Cross-boundary types and schemas live in
   `@repo/types`.
5. **Auth is centralized on Clerk.** Every entry point verifies a Clerk session; role
   checks read session claims.

## Components

### Frontends

**`client` (storefront, :3002)** — Next.js 16 App Router, React 19.

- Browsing: `ProductList`, `Categories`, `Filter`, `SearchBar`, OpenSearch autocomplete.
- Animation & Overlays: Framer Motion physics-based drawers & modals (`CartDrawer`, `WishlistDrawer`, `QuickViewModal`, checkout transitions in `cart/page.tsx`); GSAP `HeroBanner` promotional timeline carousels; GPU-accelerated Tailwind transitions for static SSR listing grids.
- Hydration Safety: LocalStorage client store guards (`isMounted`) and `suppressHydrationWarning` for live countdown timers and SVG extension injections.
- Product page: variant (size/color) selection via search params; `ProductInteraction`
  writes to the cart; interaction telemetry (`VIEW`, `ADD_TO_CART`).
- Cart: `zustand` store persisted to `localStorage` (`src/stores/cartStore.ts`) with optimistic sync to `cart-service`.
- Checkout: `ShippingForm` (carrier rate calculations & COD) → `StripePaymentForm` (Stripe `CheckoutProvider`, custom UI) / `CodConfirmationForm` →
  return page polls the session status → `/orders`.
- Customer Returns Hub: `/account/returns` real-time return tracking, status badges, RMA details, carrier tracking links, and printable return label slips. Returns can be initiated directly from `/orders` via `RequestReturnModal`.
- Customer Support Center: `/support` (and `/account/support`) for opening support tickets, real-time message timeline with agents, attachments, SLA resolution tracking, FAQ knowledge base, and contextual order support via `OrderSupportAction` on `/orders`.
- Merchant Storefronts & Onboarding: `/become-a-seller` merchant onboarding flow with KYB organization details, `/stores/[slug]` dedicated seller storefront profile and catalog showcase, and `SellerBadge` trust tags on marketplace product cards.
- Auth: Clerk; server components fetch orders with `auth().getToken()`.

**`admin` (dashboard, :3003)** — Next.js 16 (App Router, Turbopack, React 19), shadcn/ui, Tailwind v4.

- 32 Dynamic Modules: Executive dashboard (KPI cards, order volume vs. success chart, daily growth velocity, platform distribution, persistent operational todo list, live transaction streams), products, read-optimized catalog, categories, multi-warehouse inventory (stock movements, low-stock alerts, restock/adjust sheets), users & customer detail (`/users/[id]`), orders & payments, carts, promotions & coupons, reviews moderation, customer wishlists, multi-seller returns (`/returns` with inspection modal, approval/rejection dialogs, and refund retry), shipping & courier dispatch simulator, multi-currency dynamic pricing, vendors legal profiles & KYB verification (`/vendor-verification`), sellers storefronts & platform governance, marketplace commission plans (`/commissions`), seller payouts ledger & settlement batches (`/payouts`), disputes & arbitration desk (`/disputes`), omnichannel support tickets & AI deflection performance (`/support/ai-performance`), real-time buyer-seller live chat (`/chat`), fraud case investigation & risk rules (`/fraud`), taxes & compliance nexus (`/taxes`), platform settings (`/settings`), settlements & escrow (`/settlements`), Kafka DLQ operations & message replays (`/kafka-dlq`), synthetic canary health & SLA waterfall (`/system-health`), feature flags & experiments (`/feature-flags`), and live cache performance metrics (`/cache`).
- Next.js 16 & React 19 Streaming Architecture: Non-blocking Server Component data fetching passed to Client Components via React 19 `use(promise)` with granular `<Suspense fallback={<Skeleton />}>` boundaries; interactive error boundary (`error.tsx`), route transition skeletons (`loading.tsx`), and branded 404 handler (`not-found.tsx`).
- Data tables: TanStack Table v9 with typed column defs, pagination, sorting, status badges, and responsive horizontal scroll containers (`overflow-x-auto min-w-full`).
- Mutations & State: TanStack Query v5 `useMutation` with Clerk bearer token injection; forms use react-hook-form + Zod schemas from `@repo/types`.
- Real-time Communications: Live WebSocket notifications in `NotificationBell` with React Query cache synchronization.
- Access control: Server-side layout resource-based auth verifying `sessionClaims.metadata.role === "admin"`. Backend services enforce administrative authorization independently.

**`seller` (dashboard, :3004)** — Nuxt 3 (SSR + Nitro), Vue 3, Nuxt UI, Tailwind CSS v4.

- Multi-Vendor Operations: 4-step merchant onboarding wizard (vendor legal profile, document upload, store profile, approval status), KPI metric dashboards, Apache ECharts revenue & sales charts, catalog & product management with RFC 4180 bulk CSV import/export, inventory tracking with low-stock alerts, authoritative pricing workbench with multi-currency FX simulation, dedicated deep analytics & conversion funnels, order listing and shipment fulfillment, financial ledger & payout history, real-time buyer-seller messaging (Socket.IO client), support ticket tracking, store settings, staff invitations, and policy management.
- State & Data Fetching: Pinia for client UI state (sidebar collapse, store switcher); TanStack Vue Query v5 for server caching and optimistic mutations; VeeValidate 4 + Zod for type-safe form validation.
- Auth & Route Guards: Clerk via `@clerk/vue` and Nitro `/api/auth/session` proxy; `seller-access` middleware enforcing `isSeller` platform toggle and store profile presence.

### Gateway

**`api-gateway` (Fastify 5, :8080 / :8090)** — Single public entry point reverse proxy.

- **Responsibilities**: Request routing, authentication enforcement (Clerk session validation),
  authorization context injection (`x-user-id`, `x-user-role`, `x-internal-secret`, `x-user-is-seller`, `x-user-can-manage-sellers`), rate limiting
  via Redis token bucket, request correlation (`x-request-id`, `x-correlation-id`), W3C traceparent
  propagation, circuit breaking, safe retries (GET/HEAD), and bounded timeouts.
- **Thundering Herd Shielding (`SingleFlightGroup`)**: In-flight promise coalescing in `src/resilience/singleflight.ts` deduplicates concurrent cache misses on hot endpoints (e.g. `GET /api/v1/inventory/:productId/availability` and `GET /api/v1/home`), preventing downstream database and connection pool exhaustion.
- **Sub-Millisecond Edge Stock Cache**: Serves stock queries directly from Redis (`stock:product:{productId}`) in ~1ms, shielding `inventory-service` from flash sale spikes.
- **Routing**: Centralized declarative route registry mapping all downstream microservices, including routing `/api/v1/admin/delegations` directly to `seller-service`.
- **Aggregation**: `GET /api/v1/home` fans out concurrently to `catalog-service` and
  `recommendation-service` with graceful partial degradation.
- **Security**: Strips client-supplied internal headers before routing; enforces role gates
  (public, authenticated, admin, seller) and verifies Super Admin status and `manage_sellers` administrative delegations.
  Rate-limit keys derive from the verified `authUserId`, a SHA-256 hash of the bearer token, or the
  trusted client IP — never from a client-supplied identity header. `TRUST_PROXY` defaults to
  `false` and must be set to the real hop count (`1` behind the ingress) so `X-Forwarded-For`
  cannot be spoofed to bypass limits.

### Services

**`product-service` (Express 5, :8000)** — the catalog.

- Routes: `/products` (GET list, GET one, GET `/search` OpenSearch-backed, POST create,
  PUT/DELETE seller owner or admin, POST `/backfill-search` admin), `/categories` (GET public, mutations
  admin), `/health`, `/test`.
- Persistence: Prisma → PostgreSQL (`Product`, `Category`). Products contain an indexed `sellerId` column enforcing multi-vendor ownership (`403 Forbidden` for non-owners) and catalog scoping (SEC-02).
- WAL Synchronization: Emits `x-db-lsn` response header (`pg_current_wal_lsn()`) on state mutations to support edge Read-Your-Writes LSN tracking.
- Publishes `product.created` and `product.deleted` for Stripe sync.
- Reads the shared OpenSearch product index through `@repo/opensearch` for `GET /products/search`;
  index writes stay owned by search-service.
- Caching: Redis (`product:v1:*` namespace) through `@repo/redis` — read-through cache for
  `GET /products`, `GET /products/:id`, and `GET /categories`, invalidated by a namespace-version
  bump on every product/category mutation.

**`order-service` (Fastify 5, :8001)** — orders and analytics.

- Routes: `/user-orders` (user-scoped), `/orders` (admin, optional `limit`),
  `/order-chart` (admin, 6-month aggregation), `/health`, `/test`.
- Persistence: Mongoose → MongoDB (`Order`, `OutboxEvent`).
- Distributed Idempotency Key Engine: Enforces `Idempotency-Key` headers on state-mutating requests (`POST /orders/cod`), acquiring atomic Redis locks (`acquireIdempotencyLock`) to prevent duplicate order generation and replay cached responses with `Idempotent-Replayed: true`.
- Zero-DB Cryptographic Price Verification: Evaluates signed quote snapshots (`signedQuoteToken` HMAC-SHA256) from `pricing-service` with constant-time verification (`crypto.timingSafeEqual`), eliminating direct Prisma queries to PostgreSQL `product_db` on checkout and decoupling order writes from relational connection pool saturation.
- Adaptive Continuous Outbox Sweeper Drain: Eliminates dual-write inconsistencies between MongoDB and Kafka via optimistic fast-path dispatch, an active adaptive leader sweeper claiming batches of 200 items in parallel chunks of 50 in a continuous `while (hasMore)` loop (draining at 1,500+ events/sec), and a 7-day MongoDB TTL retention index.
- Outbox W3C Trace Continuity: Stores transport headers (`headers: { traceparent, x-correlation-id }`) in MongoDB `OutboxEvent` documents. When background sweepers or fast-path workers publish events to Kafka, the original HTTP checkout trace context is passed through, ensuring downstream Kafka consumers maintain seamless span lineage in Grafana Tempo.
- Multi-DB Dual-ACK Saga Orchestrator: Consumes `payment.successful`, creates orders in `pending_confirmation`, awaits Dual-ACK (`inventory.stock.sold` + `tax.calculation.completed`), and transitions to `confirmed`. Automatically requests Stripe refunds on stock/tax failures.
- Caching: Redis (`order:v1:*` namespace) through `@repo/redis` — read-through cache for
  `GET /order-chart`, TTL-bounded rather than invalidated on write, because orders arrive faster
  than a per-order invalidation could be repopulated.

**`payment-service` (Hono, :8002)** — money.

- Routes: `/sessions/create-checkout-session`, `/sessions/:id`, `/webhooks/stripe`,
  `/health`.
- Stripe custom checkout (`ui_mode: "custom"`); prices fetched live from Stripe.
- Pre-Checkout Stock Lease Validation: Verifies stock reservation leases (`expiresAt`) and vendor verification eligibility before session creation.
- Automated Compensation Refunds: Consumes `payment.refund.requested`, executes automated Stripe refunds (`stripe.refunds.create`), and publishes `payment.refund.completed`.
- Consumes `product.created` / `product.deleted` → creates/deletes Stripe products.
- Emits `payment.successful` from the verified webhook.

**`auth-service` (Express 5, :8003)** — user administration.

- Routes: `/users` (list, get, create, delete) — **entirely admin-gated**.
- Wraps the Clerk backend SDK; emits `user.created`.

**`email-service`** — a worker with no HTTP surface.

- Consumes `user.created` and `order.created`; sends mail via nodemailer (Gmail OAuth2).

**`analytic-service` (Go 1.27 / Chi, :8004)** — high-throughput metrics and event analytics.

- Routes: `/analytics/public`, `/analytics/summary`, `/analytics/merchants`, `/analytics/operations`, `/analytics/commerce`, `/analytics/daily-chart`, `/analytics/events`, `/health`, `/health/live`, `/health/ready`, `/metrics`.
- Consumes 70+ platform Kafka event streams across all 26 microservices via `segmentio/kafka-go` with dedicated reader goroutines.
- Privacy by design: every consumed event is sanitized before it reaches in-memory metrics, Redis, ClickHouse, or PostgreSQL — direct identifiers (`userId`, `authUserId`, `customerId`, `vendorId`, `sellerId`, `visitorId`, `sessionId`, `clerkId`, `ownerId`) are replaced with deterministic keyed HMAC-SHA256 tokens (`psn_<hex>`, keyed by `ANALYTICS_PSEUDONYM_SECRET` or derived from the internal secret), and PII keys (email, phone, address, names, IP, payment fields) are dropped (`internal/privacy`). The ClickHouse/PostgreSQL write boundary re-sanitizes as defense in depth, and ClickHouse has no native Kafka-engine tables so no event bypasses the sanitizer. `user.deletion_requested` / `user.deleted` scrub stored rows for both pseudonymized tokens and legacy raw identifiers.
- Decoupled Go Pipeline: Ingestion pushes messages into a 10,000-capacity buffered channel, preventing Kafka consumer heartbeat starvation (`session.timeout.ms`) and consumer group rebalances during flash-sale traffic spikes.
- Binary COPY Batching (`pgx.CopyFrom`): Worker pool micro-batches events (1,000 events / 500ms window) directly into monthly partitioned PostgreSQL tables (`analytics_events` `PARTITION BY RANGE (created_at)`) with Block Range Indexes (BRIN), bypassing query parser/tokenization overhead and reducing DB transactions by >99.8%.
- Lock-Free Atomic State: In-memory atomic counters (`sync/atomic` with CAS bit casting for float64 revenue and tax) deliver sub-millisecond responses for `/analytics/summary` and `/analytics/merchants`.
- Isolated Database: Runs on dedicated PostgreSQL instance (`larekmart-postgres-analytics` on port 5433), eliminating telemetry lock contention on core commerce databases.
- Caching: Redis (`analytics:v1:*` namespace) via `go-redis/v9` — TTL-bounded read-through cache for `/analytics/daily-chart` and `/analytics/events` with transparent fallback to PostgreSQL.

**`notification-service` (Go 1.27 / Chi, :8005)** — unified notification orchestration.

- Routes: `/health`, `/ready`, `/metrics`, `/ws`, `/notifications`, `/notifications/unread`, `/notifications/:id/read`, `/notifications/read-all`, `/notifications/devices`, `/notifications/preferences`, `/notifications/templates`.
- Channels: Email (delegated via Kafka/email-service), SMS (provider abstraction), Push (device registry), In-App (PostgreSQL + WebSocket hub).
- Consumes: `user.created`, `order.created`, `payment.successful`, `notification.dispatch`.
- Persistence & State: PostgreSQL (`notifications`, `notification_deliveries`, `notification_preferences`, `notification_templates`, `user_devices`, `notification_events`) + Redis fast deduplication.

**`search-service` (Fastify 5, :8006)** — product search and indexing.

- Routes: `GET /api/v1/search` (full-text + faceted), `GET /api/v1/suggestions` (autocomplete), `POST /api/v1/indexing/product` (upsert), `DELETE /api/v1/indexing/product/:id`, `POST /api/v1/indexing/bulk`, `POST /api/v1/indexing/reindex`, `/health`, `/ready`, `/metrics`.
- Persistence: OpenSearch (`products-v1` index, `products` alias) — owns the denormalized search document.
- Caching: Redis (`search:v1:*` namespace) for search result and suggestion responses.
- Consumes: `product.created`, `product.updated`, `product.deleted` → keeps the search index in sync with product-service.
- Depends on: `@repo/opensearch` (client, mappings, query builders, search execution, bulk + single-document indexing, reindexing).

**`inventory-service` (Hono 4, :8007)** — stock and reservation authority.

- Routes: `/api/v1/inventory` for availability, reservations, confirmation, release, expiry, restock, adjustments, low-stock queries, and movement history; plus `/health`, `/ready`, and `/metrics`.
- Caching & Flash-Sale Gatekeeper: Redis (`inventory:v1:*`) provides read-through availability caching, an atomic Redis Lua Stock Gatekeeper (`src/gatekeeper/redis-stock-gatekeeper.ts`) with sub-bucket partitioning (`stock:available:{wh}:prod:var:b0..b3`) for hot flash-sale SKUs to eliminate single-core CPU saturation, and <1ms fast-rejection under flash sales with mutual exclusion warm-up, protecting PostgreSQL connection pools.
- Events: publishes `inventory.*` events after committed transactions; Kafka is never used to decide stock availability.

**`recommendation-service` (Python 3.12+ / FastAPI, :8008)** — personalization and recommendation platform.

- Routes: `GET /api/v1/recommendations/home`, `GET /api/v1/recommendations/personalized`, `GET /api/v1/recommendations/trending`, `GET /api/v1/recommendations/popular`, `GET /api/v1/recommendations/similar/:id`, `GET /api/v1/recommendations/frequently-bought-together/:id`, `POST /api/v1/interactions`, `POST /api/v1/analytics/events`, `/health`, `/health/live`, `/health/ready`, `/metrics`.
- Strategies: Hybrid candidate generation and ranking combining Collaborative Filtering, Content-Based, Vector Similarity (`pgvector` 128-dim cosine distance), Trending velocity with half-life decay, and Popularity fallbacks.
- Persistence: PostgreSQL + `pgvector` (`user_interactions`, `product_embeddings`, `user_embeddings`, `recommendation_models`, `recommendation_jobs`, `processed_events`, `recommendation_analytics_events`).
- Caching: Redis (`recommendations:*`) read-through cache with TTL and user/product invalidation.
- Asynchronous Workers: Celery with Redis broker for offline candidate calculation, embedding indexing, model training metadata registration, and retention data pruning.
- Consumes: `product.created`, `product.updated`, `payment.successful`, `order.created`, `product.viewed`, `recommendation.interaction`.

**`cart-service` (Express 5, :8009)** — persistent and guest cart authority, pricing estimates, and merge engine.

- Routes: `GET /api/v1/cart`, `POST /api/v1/cart/items`, `PATCH /api/v1/cart/items/:id`, `DELETE /api/v1/cart/items/:id`, `POST /api/v1/cart/merge`, `DELETE /api/v1/cart`, `POST /api/v1/cart/coupons`, `DELETE /api/v1/cart/coupons/:code`, `POST /api/v1/cart/refresh-pricing`, `GET /api/v1/cart/summary`, `/health`, `/health/live`, `/health/ready`, `/metrics`.
- Persistence: MongoDB via `@repo/cart-db` (Mongoose 8); carts, items, coupons, adjustments, snapshots, and processed events are authoritative here.
- Caching: Redis (`cart:v1:*`) active cart cache and sorted-set expiration tracking (`cart:v1:expirations`).
- Event-Driven Decoupled Read-Model: Consumes `product.*` and `pricing.price.updated` events into a local `ProductSnapshot` MongoDB model and sub-millisecond Redis cache (`cart:product:meta:*`), eliminating in-band synchronous HTTP calls to catalog or inventory services during add-to-cart operations.
- Merge Engine: Transactional guest-to-user cart merge upon customer authentication with capacity capping and adjustment audit logs.
- Pricing: Cart-level estimated totals and versioned snapshots (decoupled from final order pricing).
- Background Workers: Sorted-set expiration reaper running every 60s for deterministic TTL cleanup.
- Events: Publishes `cart.*` events (`cart.created`, `cart.item_added`, `cart.item_updated`, `cart.item_removed`, `cart.merged`, `cart.coupon_added`, `cart.coupon_removed`, `cart.expired`, `cart.cleared`). Consumes `product.updated`, `product.deleted`, and `inventory.adjusted`.

**`catalog-service` (Fastify 5, :8010)** — read-optimized product discovery, storefront browsing, categories, collections, and merchandising.

- Routes: `GET /api/v1/catalog/products`, `GET /api/v1/catalog/products/:slugOrId`, `GET /api/v1/catalog/categories`, `GET /api/v1/catalog/collections`, `GET /api/v1/catalog/brands`, `GET /api/v1/catalog/featured`, `POST /api/v1/catalog/sync`, `/health`, `/health/live`, `/health/ready`, `/metrics`.
- Persistence: PostgreSQL via `@repo/catalog-db` (Prisma) targeting `larekmart_catalog_db`.
- Caching: Redis (`catalog:v1:*` namespace) for high-speed catalog listing and navigation cache.
- Event Synchronization: Consumes `product.created`, `product.updated`, `product.deleted` from Kafka to maintain materialized read-models without coupling storefront browsing to writes.

**`shipping-service` (Koa / Node.js, :8011)** — shipment lifecycle, package management, rates, and multi-carrier adapter orchestration.

- Routes: `GET /api/v1/shipping/methods`, `GET /api/v1/shipping/rates`, `POST /api/v1/shipments`, `GET /api/v1/shipments/:id`, `GET /api/v1/shipments/:id/tracking`, `POST /api/v1/shipments/:id/label`, `POST /api/v1/shipments/:id/cancel`, `POST /api/v1/webhooks/carriers/:carrier`, `/api/v1/health`, `/api/v1/health/live`, `/api/v1/health/ready`.
- Carrier Adapter Layer: Pluggable `ShippingProvider` interface abstracting TCS, Leopards, DHL, FedEx, and Custom carrier integrations.
- Persistence: PostgreSQL via `@repo/shipping-db` (Prisma) targeting `larekmart_shipping_db` (`shipments`, `shipment_items`, `shipment_packages`, `shipping_methods`, `tracking_events`, `shipping_labels`, `delivery_attempts`, `carrier_accounts`, `shipping_webhooks`, `processed_events`).
- Address Snapshot: Stores immutable shipping snapshot (`full_name`, `phone`, `address_line1`, `city`, `postal_code`, `country`) rather than depending on mutable customer profiles.
- Caching: Redis (`shipping:v1:*` namespace) for rate calculation cache, tracking event cache, and carrier webhook idempotency deduplication.
- Events: Publishes `shipment.created`, `shipment.label_created`, `shipment.shipped`, `shipment.in_transit`, `shipment.out_for_delivery`, `shipment.delivered`, `shipment.cancelled`, `shipment.failed`, `tracking.updated`. Consumes `order.created`, `order.cancelled`, `payment.successful`.

**`user-service` (Fastify 5, :8012)** — customer profiles, saved addresses, preferences, and account settings domain authority.

- Routes: `GET /api/v1/users/me`, `PATCH /api/v1/users/me`, `DELETE /api/v1/users/me`, `GET /api/v1/users/me/export`, `GET /api/v1/users/me/profile`, `PATCH /api/v1/users/me/profile`, `GET /api/v1/users/me/addresses`, `POST /api/v1/users/me/addresses`, `GET /api/v1/users/me/addresses/:addressId`, `PATCH /api/v1/users/me/addresses/:addressId`, `DELETE /api/v1/users/me/addresses/:addressId`, `GET /api/v1/users/me/preferences`, `PATCH /api/v1/users/me/preferences`, `GET /api/v1/users/me/settings`, `PATCH /api/v1/users/me/settings`, `GET /api/v1/users/admin/users`, `GET /api/v1/users/admin/users/:id`, `PATCH /api/v1/users/admin/users/:id/status`, `/health`, `/ready`, `/metrics`.
- Persistence: PostgreSQL via `@repo/user-db` (Prisma) targeting `user_db` (`users`, `user_profiles`, `user_addresses`, `user_preferences`, `user_settings`, `processed_events`). The `UserProfile` model persistently tracks marketplace seller privilege (`isSeller: boolean`, default `false`). Keeps authentication credentials and passwords completely out of the database (strictly delegated to Clerk / `auth-service`).
- Caching: Redis (`user:v1:*` namespace) through `@repo/redis` — read-through cache for user profile, address lists, preferences, and settings with controlled short TTLs (300s) and write invalidation.
- Address Management: Manages customer default shipping & billing addresses, ensuring transactional single-default guarantees. Downstream checkout/shipping services snapshot addresses immutably to preserve historical records.
- Events: Publishes `user.created`, `user.updated`, `user.profile_updated`, `user.address_created`, `user.address_updated`, `user.address_deleted`, `user.preferences_updated`, `user.deleted`, `user.deletion_requested`. Consumes `user.created`, `auth.user_created`, `user.registered`, `vendor.verified`, `seller.created`, `seller.activated` with idempotency deduplication via `processed_events`. When a merchant completes vendor verification or activates a seller storefront, `user-service` automatically promotes `isSeller: true` on their user profile.

**`media-service` (Hono, :8013)** — object storage, media metadata, upload lifecycle, and image variants.

- Routes: `POST /api/v1/media/uploads` (validate + presigned PUT URL), `POST /api/v1/media/:mediaId/complete` (verify object + enqueue processing), `GET /api/v1/media/:mediaId`, `GET /api/v1/media/:mediaId/url`, `GET /api/v1/media/owner/:ownerType/:ownerId`, `DELETE /api/v1/media/:mediaId` (soft), admin list/reprocess/restore/purge, `/health`, `/health/live`, `/health/ready`, `/metrics`.
- Persistence: PostgreSQL via Drizzle ORM targeting `media_db` (`media`, `media_variants`, `media_uploads`, `media_processing_jobs`, `processed_events`). Binaries never live in the database.
- Storage: S3-compatible object storage behind the `ObjectStorage` interface — MinIO in development (`minio` + `minio-init` compose services), any S3-compatible provider in production. Uploads are presigned and direct-to-storage; binaries never traverse the API. URLs are generated dynamically from `bucket` + `object_key`, never persisted.
- Processing: `media-worker` claims jobs from `media_processing_jobs` (`FOR UPDATE SKIP LOCKED`) and runs Sharp (thumbnail/small/medium/large WebP variants) independently of the API; `media-cleanup` requeues stale `PROCESSING` jobs (crashed-worker recovery, `MEDIA_WORKER_STALE_JOB_SECONDS`, default 900s), expires abandoned upload sessions, and purges soft-deleted media past the retention window.
- Ownership: generic `(ownerType, ownerId)` references with no cross-database foreign keys; mutations are gated by the Clerk `createdBy` identity; PRIVATE media resolves through presigned URLs only.
- Events: publishes `media.upload_requested`, `media.uploaded`, `media.processing_started`, `media.processing_completed`, `media.processing_failed`, `media.deleted`, `media.quarantined`. Consumes `product.deleted`, `seller.deleted`, `review.deleted`, `user.deleted`, `category.deleted`, `brand.deleted` (idempotently via `processed_events`) to soft-delete associated media.

**`review-service` (Fastify 5, :8014)** — product reviews, ratings, verified purchases, moderation, and helpful votes.

- Routes: `GET /api/v1/products/:productId/reviews`, `GET /api/v1/products/:productId/rating-summary`, `GET /api/v1/reviews/:reviewId`, `POST /api/v1/products/:productId/reviews`, `GET /api/v1/me/reviews`, `PATCH /api/v1/reviews/:reviewId`, `DELETE /api/v1/reviews/:reviewId`, `POST /api/v1/reviews/:reviewId/votes`, `POST /api/v1/reviews/:reviewId/reports`, `POST /api/v1/reviews/:reviewId/response`, admin moderation & reports (`/api/v1/admin/reviews/*`), `/health`, `/ready`.
- Persistence: PostgreSQL via Drizzle ORM targeting `review_db` (`reviews`, `review_media`, `review_votes`, `review_reports`, `review_moderation_actions`, `seller_responses`, `product_rating_summaries`, `purchase_eligibility`).
- Caching: Redis (`review:*` namespace) through `@repo/redis` for product rating summary caching, fast cache invalidation, and rate limiting.
- Verified Purchases: Strictly enforces verified purchase status derived from consumed `order.delivered` and `shipment.delivered` Kafka events.
- Events: Publishes `review.created`, `review.updated`, `review.deleted`, `review.approved`, `review.rejected`, `review.reported`, `product.rating-summary.updated`. Consumes `order.delivered`, `order.completed`, `shipment.delivered`, `product.deleted`, `user.deleted`.

**`wishlist-service` (Fastify 5, :8015)** — saved products, multiple wishlists, guest-to-user merging, price drop & restock alerts.

- Routes: `GET /api/v1/me/wishlists`, `POST /api/v1/me/wishlists`, `GET /api/v1/me/wishlists/:wishlistId`, `PATCH /api/v1/me/wishlists/:wishlistId`, `DELETE /api/v1/me/wishlists/:wishlistId`, `POST /api/v1/me/wishlists/:wishlistId/items`, `DELETE /api/v1/me/wishlists/:wishlistId/items/:itemId`, `DELETE /api/v1/me/wishlists/:wishlistId/items` (bulk), `POST /api/v1/me/wishlists/:wishlistId/items/move`, `POST /api/v1/me/wishlists/merge`, `POST /api/v1/me/wishlists/:wishlistId/share`, `GET /api/v1/shared-wishlists/:shareToken`, `GET /api/v1/admin/wishlists/overview`, `GET /api/v1/admin/wishlists`, `/health`, `/ready`, `/metrics`.
- Persistence: PostgreSQL via Drizzle ORM targeting `larekmart_wishlist_db` (`wishlists`, `wishlist_items`, `wishlist_shares`, `wishlist_events`).
- Caching: Redis (`wishlist:v1:*` namespace) through `@repo/redis` for unguessable share token caching, TTL verification, and rate limiting.
- Deduplication & Merging: Unique index on `(wishlist_id, product_id, COALESCE(variant_id, ''))` strictly prevents duplicates. Guest wishlists are migrated idempotently to customer default wishlist upon authentication.
- Events: Publishes `wishlist.created`, `wishlist.item.added`, `wishlist.item.removed`, `wishlist.item.moved`, `wishlist.merged`, `wishlist.price-drop`, `wishlist.restocked`. Consumes `product.updated`, `product.deleted`, `price.updated`, `inventory.availability.changed`, `inventory.adjusted`, `user.deleted`.

**`promotion-service` (Hono 4, :8016)** — centralized promotion engine for campaigns, coupons, discount calculations, budgets, and checkout reservations.

- Routes: `GET /api/v1/promotions/active`, `POST /api/v1/promotions/quote`, `POST /api/v1/promotions/validate-coupon`, `POST /api/v1/promotions/reserve`, `POST /api/v1/promotions/commit`, `POST /api/v1/promotions/release`, `GET /api/v1/admin/promotions`, `POST /api/v1/admin/promotions`, `GET /api/v1/admin/promotions/:id`, `PATCH /api/v1/admin/promotions/:id`, `POST /api/v1/admin/promotions/:id/deactivate`, `POST /api/v1/admin/promotions/:id/coupons`, `GET /api/v1/admin/promotions/:id/redemptions`, `GET /api/v1/admin/promotions/overview`, `/health`, `/health/live`, `/health/ready`, `/metrics`.
- Persistence: PostgreSQL via Drizzle ORM targeting `promotion_db` (`promotions`, `promotion_rules`, `promotion_targets`, `coupon_codes`, `promotion_reservations`, `promotion_redemptions`, `promotion_budgets`, `promotion_audit_logs`).
- Caching: Redis (`promotion:v1:*` namespace) through `@repo/redis` for cached active campaigns, coupon lookups, and rate limiting.
- Reservation Lifecycle: 15-minute transactional hold on promotional budgets and customer usage counts during checkout (`PENDING`), committed (`COMMITTED`) on order confirmation, and released (`RELEASED` / `EXPIRED`) on checkout failure or background worker sweep.
- Events: Publishes `promotion.created`, `promotion.activated`, `promotion.deactivated`, `promotion.budget_exhausted`, `promotion.reserved`, `promotion.redeemed`, `promotion.released`. Consumes `order.created`, `order.confirmed`, `order.completed`, `order.cancelled`.

**`tax-service` (Fastify 5, :8017)** — jurisdiction-aware tax calculation, configurable versioned tax rules, customer exemptions, auditable quotes, historical calculation snapshots, and replaceable external provider adapter pattern.

- Routes: `POST /api/v1/tax/quote`, `POST /api/v1/tax/calculate`, `GET /api/v1/tax/calculations/:calculationId`, `POST /api/v1/tax/returns/quote`, `GET /api/v1/tax/jurisdictions`, `GET /api/v1/tax/categories`, `POST /api/v1/admin/tax/rules`, `PATCH /api/v1/admin/tax/rules/:ruleId`, `POST /api/v1/admin/tax/rules/:ruleId/activate`, `POST /api/v1/admin/tax/jurisdictions`, `POST /api/v1/admin/tax/categories`, `POST /api/v1/admin/tax/exemptions`, `/health`, `/ready`.
- Persistence: MySQL via Drizzle ORM targeting `tax_db` (`tax_jurisdictions`, `tax_categories`, `tax_rules`, `tax_exemptions`, `tax_calculations`, `tax_calculation_lines`, `tax_provider_logs`).
- Caching: Redis (`tax:v1:*` namespace) through `@repo/redis` for rule caching and rate limiting.
- Arithmetic Precision: Decimal-safe financial arithmetic (`decimal.js` with `ROUND_HALF_UP`) ensuring zero floating point inaccuracy across inclusive and exclusive calculations.
- Events: Publishes `tax.calculation.completed`, `tax.calculation.failed`, `tax.rules.updated`, `tax.calculation.adjusted`. Consumes `order.created`, `product.tax-category.updated`, `tax.rules.updated`.

**`return-service` (Koa 2, :8018)** — multi-seller return & refund lifecycle orchestration: customer return requests, partial-quantity returns, eligibility verification, evidence media, warehouse inspections, return shipments, refund SAGA coordination, and transactional outbox.

- Routes: `POST /api/v1/returns/orders/:orderId`, `GET /api/v1/returns`, `GET /api/v1/returns/:returnId`, `DELETE /api/v1/returns/:returnId`, `POST /api/v1/returns/:returnId/evidence`, `POST /api/v1/returns/:returnId/tracking`, `GET /api/v1/admin/returns`, `GET /api/v1/admin/returns/:returnId`, `POST /api/v1/admin/returns/:returnId/approve`, `POST /api/v1/admin/returns/:returnId/reject`, `POST /api/v1/admin/returns/:returnId/inspect`, `POST /api/v1/admin/returns/:returnId/refund/retry`, `/health`, `/ready`, `/metrics`.
- Persistence: MySQL via Drizzle ORM targeting `return_db` (`returns`, `return_items`, `return_media`, `return_shipments`, `return_inspections`, `return_refunds`, `return_state_transitions`, `return_policy_versions`, `return_reasons`, `return_outbox`).
- Caching: Redis (`return:v1:*` namespace) through `@repo/redis` for policy cache, eligibility verification TTLs, and rate limiting.
- Arithmetic Precision: Decimal-safe financial arithmetic (`decimal.js` with `ROUND_HALF_UP`) ensuring zero floating-point inaccuracy across partial quantity refunds, prorated item discounts, and sales tax refunds.
- Events: Publishes `return.requested`, `return.approved`, `return.rejected`, `return.cancelled`, `return.shipment.requested`, `return.inspection.completed`, `return.refund.requested`, `return.completed`. Consumes `order.delivered`, `payment.refund.succeeded`, `payment.refund.failed`, `shipping.label.created`.

**`pricing-service` (Fastify 5, :8019)** — authoritative merchandise pricing, multi-currency conversion, tiered volume rules, promotional discount composition, immutable quote snapshots, and audit history.

- Routes: `POST /api/v1/prices/calculate`, `POST /api/v1/prices/quote`, `GET /api/v1/prices/quotes/:quoteId`, `GET /api/v1/prices/products/:productId`, `GET /api/v1/prices/rates`, `POST /api/v1/admin/price-lists`, `GET /api/v1/admin/price-lists`, `POST /api/v1/admin/prices`, `POST /api/v1/admin/prices/rules`, `POST /api/v1/admin/prices/rates`, `GET /api/v1/admin/prices/history/:productId`, `/health`, `/ready`, `/metrics`.
- Persistence: PostgreSQL via Drizzle ORM targeting `pricing_db` (`price_lists`, `product_prices`, `variant_prices`, `price_rules`, `price_history`, `price_quotes`, `currency_rates`).
- Caching: Redis (`pricing:v1:*` namespace) through `@repo/redis` for active exchange rates, cached quotes, and rate limiting.
- Arithmetic Precision: Decimal-safe financial arithmetic (`decimal.js` with `ROUND_HALF_UP` and 20-digit precision) ensuring zero floating-point drift across multi-currency conversions and tiered volume computations.
- Negative Price Guard: Strict zero-floor clamping ensuring discounts and promotions never produce negative totals.
- Events: Publishes `pricing.price.created`, `pricing.price.updated`, `pricing.price.expired`, `pricing.quote.created`. Consumes `product.created`, `product.deleted`, `order.created`.

**`vendor-service` (NestJS 10 / Fastify, :8020)** — legal business entities, merchant onboarding, KYB verification, documents, and lifecycle state management.

- Routes: `POST /api/v1/vendors`, `GET /api/v1/vendors`, `GET /api/v1/vendors/:id`, `PATCH /api/v1/vendors/:id`, `GET /api/v1/vendors/:id/business-profile`, `PUT /api/v1/vendors/:id/business-profile`, `POST /api/v1/vendors/:id/documents`, `GET /api/v1/vendors/:id/documents`, `POST /api/v1/vendors/:id/verifications`, `GET /api/v1/vendors/:id/verifications`, `POST /api/v1/vendors/:id/members`, `GET /api/v1/vendors/:id/members`, `POST /api/v1/admin/vendors/:id/approve`, `POST /api/v1/admin/vendors/:id/reject`, `POST /api/v1/admin/vendors/:id/suspend`, `POST /api/v1/admin/vendors/:id/reactivate`, `/health`, `/health/live`, `/health/ready`, `/metrics`.
- Persistence: PostgreSQL via `@repo/vendor-db` (Prisma) targeting `vendor_db` (`vendors`, `vendor_business_profiles`, `vendor_documents`, `vendor_verifications`, `vendor_members`, `vendor_status_history`).
- Caching: Redis (`vendor:v1:*` namespace) through `@repo/redis` for vendor entity lookups, verification status cache, and rate limiting.
- KYB & Media: Coordinates business verification documents using media-service presigned uploads and Clerk identity context.
- Events: Publishes `vendor.created`, `vendor.updated`, `vendor.verified`, `vendor.rejected`, `vendor.suspended`, `vendor.reactivated`, `vendor.document_uploaded`, `vendor.verification_submitted`. Consumes `media.uploaded`, `user.deleted`.

**`seller-service` (Fastify 5, :8021)** — marketplace storefront configuration, staff & permissions, operational settings, performance snapshots, and seller lifecycle.

- Routes: `POST /api/v1/sellers`, `GET /api/v1/sellers`, `GET /api/v1/sellers/me`, `GET /api/v1/sellers/:id`, `PATCH /api/v1/sellers/:id`, `GET /api/v1/storefronts/:slug`, `GET /api/v1/sellers/:id/storefront`, `PATCH /api/v1/sellers/:id/storefront`, `GET /api/v1/sellers/:id/settings`, `PATCH /api/v1/sellers/:id/settings`, `POST /api/v1/sellers/:id/staff`, `GET /api/v1/sellers/:id/staff`, `PUT /api/v1/sellers/:id/policies`, `GET /api/v1/sellers/:id/performance`, `GET /api/v1/admin/sellers`, `POST /api/v1/admin/sellers/:id/status`, `POST /api/v1/admin/sellers/:id/activate`, `POST /api/v1/admin/sellers/:id/suspend`, `GET /api/v1/admin/delegations`, `POST /api/v1/admin/delegations`, `DELETE /api/v1/admin/delegations/:adminUserId/:scope`, `GET /api/v1/system-settings` (public discovery), `GET /api/v1/admin/system-settings` (admin read), `PATCH /api/v1/admin/system-settings` (Super Admin toggle), `/health`, `/ready`, `/metrics`.
- Persistence: PostgreSQL via Drizzle ORM targeting `seller_db` (`sellers`, `seller_stores`, `seller_staff`, `seller_settings`, `seller_policies`, `seller_status_history`, `seller_performance_snapshots`, `system_settings`, `admin_delegations`).
- Caching: Redis (`seller:v1:*` namespace) through `@repo/redis` for storefront public profiles, staff permission lookups, and rate limiting.
- Marketplace Multi-Tenancy: Bridges verified legal vendors with one or more customer-facing storefronts, enforcing role-based permissions (owner, manager, staff) and Super Admin delegation of `manage_sellers` authority.
- Events: Publishes `seller.created`, `seller.updated`, `seller.suspended`, `seller.reactivated`, `seller.staff_added`, `seller.staff_removed`, `seller.metrics_updated`. Consumes `vendor.verified`, `vendor.suspended`, `order.created`, `order.delivered`, `review.created`.

**`commission-service` (Fastify 5, :8022)** — marketplace commission plans, rule versioning, percentage/fixed fee calculation, min/max limits, and order settlement quotes.

- Routes: `POST /api/v1/internal/commissions/quote`, `GET /api/v1/internal/commissions/orders/:orderId`, `GET /api/v1/admin/commissions/plans`, `POST /api/v1/admin/commissions/plans`, `PATCH /api/v1/admin/commissions/rules/:ruleId`, `GET /api/v1/admin/commissions/reports`, `/health`, `/ready`, `/metrics`.
- Persistence: PostgreSQL via Drizzle ORM targeting `commission_db` (`commission_plans`, `commission_rules`, `commission_rule_versions`, `commission_calculations`, `commission_line_items`, `commission_adjustments`).
- Caching: Redis (`commission:v1:*` namespace) through `@repo/redis` for active plans, rule lookups, and rate limiting.
- Calculations: Precision arithmetic using Decimal.js to eliminate floating-point drift on multi-line order quotes and percentage tier valuations.
- Events: Publishes `commission.calculated`, `commission.accrued`, `commission.adjusted`, `commission.reversed`. Consumes `order.created`, `order.cancelled`, `payment.successful`, `return.inspected`, `seller.created`.

**`payout-service` (NestJS 11 on Fastify, :8023)** — seller payouts, balanced double-entry ledger, settlement batches, reserve holds, bank integrations, and reconciliation.

- Routes: `GET /api/v1/sellers/me/payouts`, `GET /api/v1/sellers/me/balance`, `GET /api/v1/sellers/me/statements`, `POST /api/v1/internal/payouts/schedule`, `POST /api/v1/internal/payouts/reconcile`, `GET /api/v1/admin/payouts`, `POST /api/v1/admin/payouts/:payoutId/retry`, `/health`, `/ready`, `/metrics`.
- Persistence: PostgreSQL via Drizzle ORM targeting `payout_db` (`payout_accounts`, `payouts`, `payout_batches`, `settlements`, `ledger_accounts`, `ledger_entries`, `payout_adjustments`, `payout_provider_events`).
- Caching: Redis (`payout:v1:*` namespace) through `@repo/redis` for seller balances, statement cache, and distributed idempotency locks.
- Accounting Invariant: Balanced append-only double-entry ledger (`SUM(debit) == SUM(credit)` per transaction) guaranteeing immutable financial audit trails and zero phantom balance drift.
- Events: Publishes `payout.scheduled`, `payout.processing`, `payout.completed`, `payout.failed`, `payout.reconciled`. Consumes `commission.accrued`, `order.delivered`, `payment.successful`, `return.refunded`, `seller.suspended`, `seller.activated`.

**`fraud-service` (Python 3.12+ / FastAPI, :8024)** — real-time risk assessment, velocity abuse detection, scikit-learn anomaly scoring, promotion abuse, and fraud case management.

- Routes: `POST /api/v1/internal/fraud/assess`, `GET /api/v1/internal/fraud/assessments/:id`, `GET /api/v1/admin/fraud/cases`, `POST /api/v1/admin/fraud/cases/:id/review`, `GET /api/v1/admin/fraud/rules`, `POST /api/v1/admin/fraud/rules`, `PATCH /api/v1/admin/fraud/rules/:id/toggle`, `GET /api/v1/admin/fraud/metrics`, `/health`, `/ready`, `/metrics`.
- Persistence: PostgreSQL via SQLAlchemy async targeting `larekmart_fraud_db` (`fraud_rules`, `risk_assessments`, `risk_signals`, `fraud_cases`, `fraud_decisions`, `risk_model_versions`).
- Caching & Velocity Tracking: Redis (`fraud:v1:*` namespace) for sliding window request counters, burst frequency detection, and active rule/model cache.
- Multi-Workflow Protection: Synchronously assesses `PAYMENT`, `ORDER`, `ACCOUNT`, `PROMOTION`, `PAYOUT`, and `SELLER` workflows returning `ALLOW`, `REVIEW`, or `BLOCK` decisions with configurable `FAIL_OPEN` or `FAIL_CLOSED` guardrails.
- Machine Learning & Heuristics: Blends explainable, deterministic rule evaluations with scikit-learn anomaly detection scores and risk signals.
- Events: Publishes `fraud.assessment.completed`, `fraud.risk.detected`, `fraud.case.created`, `fraud.case.resolved`. Consumes `order.created`, `payment.successful`, `payment.failed`, `payout.scheduled`, `promotion.redeemed`, `promotion.reserved`, `return.created`.

**`support-service` (NestJS 11 / Fastify, :8025)** — omnichannel customer, seller, and administrator support ticket management, SLA policies, escalations, agent queues, workload analytics, real-time Socket.IO broadcasts, and **Larek AI** customer support assistant (multi-provider LLM with RAG over a deterministic knowledge base, SSE streaming, safety and graceful KB fallback).

- Routes: `POST /api/v1/support/tickets`, `GET /api/v1/support/tickets`, `GET /api/v1/support/tickets/:id`, `POST /api/v1/support/tickets/:id/messages`, `PATCH /api/v1/support/tickets/:id`, `GET /api/v1/support/categories`, `POST /api/v1/support/ai/chat`, `POST /api/v1/support/ai/chat/stream`, `POST /api/v1/admin/support/tickets/:id/assign`, `POST /api/v1/admin/support/tickets/:id/escalate`, `GET /api/v1/admin/support/analytics`, `GET /api/v1/admin/support/sla-policies`, `GET /api/v1/admin/support/ai/metrics`, `GET /api/v1/admin/support/ai/mlops/status`, `/health`, `/ready`, `/metrics`.
- Persistence: PostgreSQL via `@repo/support-db` (Prisma) targeting `support_db` (`tickets`, `ticket_messages`, `ticket_assignments`, `ticket_categories`, `ticket_sla_policies`, `ticket_history`).
- Caching: Redis (`support:v1:*` namespace) through `@repo/redis` for active ticket caches, category lookups, AI answer cache, single-flight deduplication, conversation state, per-identity rate limits, and daily token quotas (in-memory fallback in tests).
- AI Architecture (`src/modules/ai/`): extensible provider abstraction over raw `fetch` (OpenAI-compatible, Anthropic, Google Gemini — no provider SDK dependency, credentials via env only) with ordered fallback chain and retries/backoff; prompt and context versioning (`larekmart-support-assistant-v2`); deterministic keyword + token-overlap retrieval (`KnowledgeRetrievalService` with accuracy/MRR evaluation gate ≥ 0.90); input normalization, prompt-injection blocking rules, output markup stripping and prompt-leak rejection (`AiSafetyService`); token/cost accounting, per-identity rate limits, daily token quotas, cache, single-flight concurrency collapsing, and conversation persistence (`AiUsageService`); graceful degradation to the deterministic knowledge base when providers are unconfigured, fail, time out, or return rejected output. Prometheus metrics (`ai_requests_total`, `ai_request_duration_ms`, `ai_provider_errors_total`, `ai_fallback_total`, `ai_injection_blocked_total`, `ai_tokens_total`, `ai_estimated_cost_usd_total`, `ai_cache_events_total`, `ai_configured_providers`) exposed on `/metrics`; admin-only AI metrics and MLOps status endpoints guarded by `AuthGuard` + `AdminGuard`.
- Real-Time Broadcasts: Socket.IO gateway emitting live queue changes, assignment notifications, and customer/agent messages.
- Events: Publishes `support.ticket.created`, `support.ticket.assigned`, `support.ticket.updated`, `support.ticket.resolved`.

**`chat-service` (Fastify 5 / TypeScript, :8026)** — real-time buyer-to-seller messaging, live customer-to-support communications, Socket.IO multi-pod cluster with Redis adapter, message read receipts, unread counts, and communications safety moderation.

- Routes: `POST /api/v1/chat/conversations`, `GET /api/v1/chat/conversations`, `GET /api/v1/chat/conversations/:id`, `GET /api/v1/chat/conversations/:id/messages`, `POST /api/v1/chat/conversations/:id/messages`, `POST /api/v1/chat/conversations/:id/messages/read`, `POST /api/v1/chat/messages/:messageId/report`, `POST /api/v1/chat/users/:userId/block`, `/health`, `/metrics`.
- Persistence: PostgreSQL via Drizzle ORM targeting `chat_db` (`conversations`, `conversation_participants`, `messages`, `message_receipts`, `message_attachments`, `conversation_blocks`).
- Caching & Ephemeral State: Redis (`chat:v1:*` namespace) through `ioredis` for Socket.IO Redis adapter, user presence, and distributed `Idempotency-Key` leases.
- Real-Time Gateway: Socket.IO with `@socket.io/redis-adapter` for horizontal scale across instances.
- Events: Publishes `chat.conversation.created`, `chat.message.created`, `chat.message.reported`. Consumes `support.ticket.created`, `support.ticket.resolved` for automated session binding.

## Data ownership

| Store      | Owner                            | Accessed via                  | Notable models                                                                                                                                                                    |
| ---------- | -------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL | product-service                  | `@repo/product-db` (Prisma)   | `Product`, `Category`                                                                                                                                                             |
| PostgreSQL | inventory-service                | `@repo/inventory-db` (Prisma) | `inventory_items`, `inventory_reservations`, `inventory_movements`                                                                                                                |
| PostgreSQL | catalog-service                  | `@repo/catalog-db` (Prisma)   | `catalog_products`, `catalog_categories`, `catalog_brands`, `catalog_collections`                                                                                                 |
| PostgreSQL | shipping-service                 | `@repo/shipping-db` (Prisma)  | `shipments`, `shipment_items`, `shipment_packages`, `shipping_methods`, `tracking_events`, `shipping_labels`                                                                      |
| PostgreSQL | user-service                     | `@repo/user-db` (Prisma)      | `users`, `user_profiles`, `user_addresses`, `user_preferences`, `user_settings`, `processed_events`                                                                               |
| PostgreSQL | recommendation-service           | SQLAlchemy async (`asyncpg`)  | `user_interactions`, `product_embeddings`, `user_embeddings`, `recommendation_models`, `processed_events`, `recommendation_analytics`                                             |
| PostgreSQL | analytic-service                 | `pgxpool.Pool` (Go)           | `analytics_events` (partitioned), `analytics_daily_summary`                                                                                                                       |
| PostgreSQL | notification-service             | `pgxpool.Pool` (Go)           | `notifications`, `notification_deliveries`, `notification_preferences`, `notification_templates`, `user_devices`, `notification_events`                                           |
| PostgreSQL | media-service                    | Drizzle (`pg`)                | `media`, `media_variants`, `media_uploads`, `media_processing_jobs`, `processed_events`                                                                                           |
| PostgreSQL | review-service                   | Drizzle (`pg`)                | `reviews`, `review_media`, `review_votes`, `review_reports`, `review_moderation_actions`, `seller_responses`, `product_rating_summaries`                                          |
| PostgreSQL | wishlist-service                 | Drizzle (`pg`)                | `wishlists`, `wishlist_items`, `wishlist_shares`, `wishlist_events`                                                                                                               |
| PostgreSQL | promotion-service                | Drizzle (`pg`)                | `promotions`, `promotion_rules`, `promotion_targets`, `coupon_codes`, `promotion_reservations`, `promotion_redemptions`, `promotion_budgets`                                      |
| PostgreSQL | pricing-service                  | Drizzle (`pg`)                | `price_lists`, `product_prices`, `variant_prices`, `price_rules`, `price_history`, `price_quotes`, `currency_rates`                                                               |
| PostgreSQL | vendor-service                   | `@repo/vendor-db` (Prisma)    | `vendors`, `vendor_business_profiles`, `vendor_documents`, `vendor_verifications`, `vendor_members`, `vendor_status_history`                                                      |
| PostgreSQL | seller-service                   | Drizzle (`pg`)                | `sellers`, `seller_stores`, `seller_staff`, `seller_settings`, `seller_policies`, `seller_status_history`, `seller_performance_snapshots`, `system_settings`, `admin_delegations` |
| PostgreSQL | commission-service               | Drizzle (`pg`)                | `commission_plans`, `commission_rules`, `commission_rule_versions`, `commission_calculations`, `commission_line_items`, `commission_adjustments`                                  |
| PostgreSQL | payout-service                   | Drizzle (`pg`)                | `payout_accounts`, `payouts`, `payout_batches`, `settlements`, `ledger_accounts`, `ledger_entries`, `payout_adjustments`, `payout_provider_events`                                |
| PostgreSQL | fraud-service                    | SQLAlchemy async (`asyncpg`)  | `fraud_rules`, `risk_assessments`, `risk_signals`, `fraud_cases`, `fraud_decisions`, `risk_model_versions`                                                                        |
| PostgreSQL | support-service                  | `@repo/support-db` (Prisma)   | `tickets`, `ticket_messages`, `ticket_assignments`, `ticket_categories`, `ticket_sla_policies`, `ticket_history`                                                                  |
| PostgreSQL | chat-service                     | Drizzle (`pg`)                | `conversations`, `conversation_participants`, `messages`, `message_receipts`, `message_attachments`, `conversation_blocks`                                                        |
| MySQL      | tax-service                      | Drizzle (`mysql2`)            | `tax_jurisdictions`, `tax_categories`, `tax_rules`, `tax_exemptions`, `tax_calculations`, `tax_calculation_lines`, `tax_provider_logs`                                            |
| MySQL      | return-service                   | Drizzle (`mysql2`)            | `returns`, `return_items`, `return_media`, `return_shipments`, `return_inspections`, `return_refunds`, `return_state_transitions`, `return_outbox`                                |
| S3/MinIO   | media-service                    | `ObjectStorage` (AWS SDK S3)  | `media` bucket: originals + generated variants (`{owners}/{ownerId}/{mediaId}/…` keys)                                                                                            |
| Redis      | notification-service             | `go-redis` (Go)               | `event:<id>` (idempotency fast-cache)                                                                                                                                             |
| Redis      | search-service                   | `@repo/redis` (ioredis)       | `search:v1:*` (search result cache, suggestion cache, rate-limit buckets)                                                                                                         |
| Redis      | product-service                  | `@repo/redis` (ioredis)       | `product:v1:*` (catalog read-through cache)                                                                                                                                       |
| Redis      | catalog-service                  | `@repo/redis` (ioredis)       | `catalog:v1:*` (storefront product & collection cache)                                                                                                                            |
| Redis      | shipping-service                 | `@repo/redis` (ioredis)       | `shipping:v1:*` (shipping rate cache, tracking cache, webhook idempotency)                                                                                                        |
| Redis      | user-service                     | `@repo/redis` (ioredis)       | `user:v1:*` (profile, address, preference, settings read-through cache)                                                                                                           |
| Redis      | analytic-service                 | `go-redis` (Go)               | `analytics:v1:*` (dashboard read-through cache)                                                                                                                                   |
| Redis      | order-service                    | `@repo/redis` (ioredis)       | `order:v1:*` (6-month order-chart read-through cache)                                                                                                                             |
| Redis      | cart-service                     | `@repo/redis` (ioredis)       | `cart:v1:*` (active cart cache, sorted-set expiration queue)                                                                                                                      |
| Redis      | review-service                   | `@repo/redis` (ioredis)       | `review:*` (product rating summary cache, anti-abuse vote/report limits)                                                                                                          |
| Redis      | wishlist-service                 | `@repo/redis` (ioredis)       | `wishlist:v1:*` (share token cache, link verification)                                                                                                                            |
| Redis      | promotion-service                | `@repo/redis` (ioredis)       | `promotion:v1:*` (active promotion cache, coupon fast-lookup, rate-limiting)                                                                                                      |
| Redis      | tax-service                      | `@repo/redis` (ioredis)       | `tax:v1:*` (rule cache, jurisdiction lookup fast-path)                                                                                                                            |
| Redis      | return-service                   | `@repo/redis` (ioredis)       | `return:v1:*` (policy cache, return window cache, anti-abuse rate limits)                                                                                                         |
| Redis      | pricing-service                  | `@repo/redis` (ioredis)       | `pricing:v1:*` (exchange rate cache, active quote cache, rate-limiting)                                                                                                           |
| Redis      | vendor-service                   | `@repo/redis` (ioredis)       | `vendor:v1:*` (vendor profile cache, verification status cache, rate limits)                                                                                                      |
| Redis      | seller-service                   | `@repo/redis` (ioredis)       | `seller:v1:*` (storefront profile cache, staff permission cache, rate limits), `marketplace:system_settings` (governance cache)                                                   |
| Redis      | commission-service               | `@repo/redis` (ioredis)       | `commission:v1:*` (rule version cache, active plan cache, rate limits)                                                                                                            |
| Redis      | payout-service                   | `@repo/redis` (ioredis)       | `payout:v1:*` (seller balance cache, idempotency lock, statement cache, rate limits)                                                                                              |
| Redis      | fraud-service                    | `redis-py` async              | `fraud:v1:*` (sliding window velocity counters, rule cache, model version cache)                                                                                                  |
| Redis      | support-service                  | `@repo/redis` (ioredis)       | `support:v1:*` (ticket active caches, category lookups, rate limits)                                                                                                              |
| Redis      | chat-service                     | `ioredis`                     | `chat:v1:*` (Socket.IO adapter pub/sub, presence tracking, idempotency leases)                                                                                                    |
| OpenSearch | search-service                   | `@repo/opensearch`            | `products-v1` index (alias `products`) — denormalized search document                                                                                                             |
| MongoDB    | order-service                    | `@repo/order-db` (Mongoose)   | `Order`                                                                                                                                                                           |
| MongoDB    | cart-service                     | `@repo/cart-db` (Mongoose)    | `Cart`, `ProcessedEvent`                                                                                                                                                          |
| Clerk      | auth-service (and all frontends) | Clerk SDKs                    | users, session claims                                                                                                                                                             |
| Stripe     | payment-service                  | `stripe` SDK                  | products, prices, sessions                                                                                                                                                        |
| PostgreSQL | payment-service                  | `pg` (`payment_db`)           | `payment_reconciliation_records`, `cod_collections` (idempotent keys + `FOR UPDATE` locking)                                                                                      |

`@repo/types` re-exports the persistence-derived types (`Product`, `Category`, `Order`, `Shipment`, `ShippingRate`)
so consumers can type against the catalog/order shapes without importing the DB clients
directly into their runtime.

### PostgreSQL Connection Pooling Layer (PgBouncer)

To prevent PostgreSQL connection pool exhaustion across 18 relational microservices during high-concurrency flash sales (Daraz scale), connections are proxied through an upstream **PgBouncer** container running on port `6432` with `pool_mode = transaction`.

PgBouncer enforces domain pool size guarantees so background or non-critical write traffic cannot exhaust database connections needed by core checkout services:

- **Tier 1 — Core Commerce & Checkout (High Priority)**: `inventory_db` (pool 35), `product_db` (pool 30), `catalog_db` (pool 25), `pricing_db` (pool 25), `payment_db` (pool 20), `commission_db` (pool 15), `payout_db` (pool 15), `vendor_db` (pool 15), `seller_db` (pool 15), `shipping_db` (pool 15), `user_db` (pool 15), `promotion_db` (pool 15).
- **Tier 2 — Search, Risk & Notifications**: `recommendation_db` (pool 10), `fraud_db` (pool 10), `notification_db` (pool 10).
- **Tier 3 — Engagement & Secondary Services (Capped)**: `review_db` (pool 8), `media_db` (pool 8), `wishlist_db` (pool 8), `analytics_db` (pool 10).

## Key request flows

### Distributed Multi-DB Dual-ACK Checkout Saga (MongoDB, PostgreSQL, MySQL)

```
client        payment-service       Stripe          order-service (Mongo)    inventory-service (PG)     tax-service (MySQL)     cart-service (Mongo)
  │ POST /sessions/create-checkout ──▶│                        │                        │                        │                        │
  │ (validates lease & vendor)        │ create session ───────▶│                        │                        │                        │
  │◀── client_secret ─────────────────│                        │                        │                        │                        │
  │ confirm() ────────────────────────────────────────────────▶│                        │                        │                        │
  │                                   │◀ checkout.session.completed                     │                        │                        │
  │                                   │ verify signature       │                        │                        │                        │
  │                                   │── payment.successful ─▶│ (PENDING_CONFIRMATION) │                        │                        │
  │                                   │── payment.successful ──────────────────────────▶│ (commit reservation)   │                        │
  │                                   │                        │── order.created ───────────────────────────────▶│ (snapshot audit tax)   │
  │                                   │                        │                        │                        │                        │
  │                                   │                        │◀── inventory.stock.sold│ (ACK 1: Stock Sold)    │                        │
  │                                   │                        │◀── tax.calculation.completed (ACK 2: Tax Done) ─│                        │
  │                                   │                        │                                                                          │
  │                                   │                        │ [Dual-ACK Received: Transition status to CONFIRMED]                      │
  │                                   │                        │── order.confirmed ──────────────────────────────────────────────────────▶│ (clear cart)
  │                                   │                        │── order.confirmed ──▶ shipping-service & notification-service             │
  │                                   │                        │                                                                          │
  │                                   │                        │ [Compensating Flow on Stock or Tax Failure]:                             │
  │                                   │                        │── payment.refund.requested (order-service) ──▶ payment-service           │
  │                                   │                        │── inventory.reservation.cancelled ──▶ inventory-service                  │
  │                                   │                        │── tax.calculation.voided ──▶ tax-service                                 │
  │                                   │                        │── order.cancelled ──▶ customer notifications & shipping                  │
  │                                   │                        │                                                                          │
```

### Product → Stripe + Search index

```
admin ── POST /products ──▶ product-service ── write Prisma
                                 │
                                 ├── product.created ──▶ payment-service ── stripe.products.create
                                 └── product.created ──▶ search-service  ── OpenSearch index upsert
```

### Search index backfill

```
admin (Rebuild search index) ── POST /products/backfill-search ──▶ product-service
   │                                                                    │
   └── repeated with afterId while hasMore ──────────────────────────────┤
                                                                        └── product.updated ×N ──▶ search-service ──▶ OpenSearch upsert
```

Heals documents indexed before `product.created` carried the full product, which are
missing `images`, `sizes`, and `colors` — and therefore their thumbnails and color/size
facets. product-service only **replays** events; search-service still owns the index write,
so the ownership rule above holds. The same sweep is available as the
`pnpm --filter product-service backfill:search` CLI for larger catalogs.

### Storefront search → product index

```
client (SearchBar / Categories / Filter) ── /products?search=&category=&sort=
        │
        ├─ SearchBar (client) ── GET /api/v1/search/suggestions ──▶ search-service ──▶ OpenSearch
        │
        ▼
ProductList (server component) ── GET /products/search ──▶ product-service ── @repo/opensearch ──▶ OpenSearch
                              └─ fallback: GET /products ──▶ Prisma ──▶ PostgreSQL
```

### User creation → welcome email

```
admin ── POST /users ──▶ auth-service ── clerkClient.users.createUser
                              └── user.created ──▶ email-service ── sendMail
```

### Return & Refund SAGA Lifecycle

```
client (Request Return) ── POST /api/v1/returns/orders/:orderId ──▶ return-service ── MySQL (returns)
                                                                            │
                                                                            └── return.requested ──▶ email-service / notification-service
admin (Approve / Reject) ── POST /api/v1/admin/returns/:id/approve ──▶ return-service
                                                                            │
                                                                            ├── return.approved ──▶ email-service
                                                                            └── return.shipment.requested ──▶ shipping-service ──▶ return.shipment.created
warehouse (Inspect Items) ── POST /api/v1/admin/returns/:id/inspect ──▶ return-service
                                                                            │
                                                                            ├── return.inspection.completed ──▶ inventory-service ──▶ inventory.restocked
                                                                            └── return.refund.requested ──▶ payment-service (Stripe Refund)
                                                                                                                   │
                                                                                                                   ├── payment.refund.succeeded
                                                                                                                   │         │
                                                                                                                   │         ▼
                                                                                                                   │   return-service (mark COMPLETED)
                                                                                                                   │         │
                                                                                                                   │         ├── return.completed ──▶ order-service (mark REFUNDED)
                                                                                                                   │         └── return.completed ──▶ analytic-service & email-service
                                                                                                                   └── payment.refund.failed ──▶ return-service (mark REFUND_FAILED)
```

### Merchant Onboarding, KYB Verification & Seller Storefront Flow

```
client (Become a Seller) ── POST /api/v1/vendors ──▶ vendor-service ── Prisma ──▶ PostgreSQL (vendor_db)
       │                                                    │
       ├── Presigned doc upload ──▶ media-service           └── vendor.created ──▶ notification-service & email-service
       │                                  │
       │                                  └── media.uploaded ──▶ vendor-service ──▶ vendor.verification_submitted
admin (Review & Approve KYB) ── POST /api/v1/admin/vendors/:id/approve ──▶ vendor-service
                                                                                │
                                                                                └── vendor.verified ──▶ seller-service (unlock seller creation)
seller (Create Storefront) ── POST /api/v1/sellers ──▶ seller-service ── Drizzle ──▶ PostgreSQL (seller_db)
       │                                                   │
       │                                                   └── seller.created ──▶ analytic-service & notification-service
buyer (Browse Seller Store) ── GET /api/v1/sellers/slug/:slug ──▶ seller-service ── Redis (seller:v1:*) / DB
```

## Cross-cutting concerns

- **Auth:** Clerk everywhere. Backends guard with `shouldBeUser`/`shouldBeAdmin`;
  authorization is enforced server-side, with the admin middleware as UX defense.
  Gateway-proxied requests carry verified claims under `x-internal-secret`; the internal
  secret authenticates the transport, never grants admin to a proxied user. Direct Bearer
  tokens are verified as Clerk RS256 JWTs against `CLERK_JWT_KEY` with `exp`/`nbf` checks
  (an explicit `CLERK_JWT_HMAC_KEY` fixture is test-only). The Clerk secret key is never
  used as an HMAC key. Local identity bypasses require explicit
  `ANALYTIC_DEV_AUTH_BYPASS` / `NOTIFICATION_DEV_AUTH_BYPASS` /
  `RECOMMENDATION_DEV_AUTH_BYPASS` flags and are disabled in production.
- **Configuration:** environment variables per workspace; `.env.example` is the contract.
- **Distributed Tracing & Unified Observability Suite:** structured logging, health checks, metrics, and end-to-end distributed tracing across all workspaces powered by `@repo/monitoring`.
  - **Zero-Code Tracer Auto-Bootstrapping:** `createLogger(serviceName)` automatically registers service identity with `Tracer.getInstance().init({ serviceName })`, immediately connecting all 28 microservices to OpenTelemetry and streaming OTLP spans to Tempo (`http://localhost:4318/v1/traces`) without manual boilerplate.
  - **Adaptive Error/Saga Prioritized Sampling:** Captures 100% of all traces encountering HTTP 5xx errors, saga compensations, exceptions, or Kafka DLQ poison pills, while applying 5% probabilistic head sampling to high-velocity catalog/search read traffic in production to eliminate collector saturation under 50,000+ RPS.
  - **W3C Trace Context & Outbox Continuity:** Standard W3C `traceparent` headers (`00-<traceId>-<spanId>-01`) are captured or synthesized at the Fastify API Gateway ingress, propagated across all HTTP reverse-proxy routes, persisted in database outbox records (`OutboxEvent.headers`), and seamlessly carried across all 186 Kafka topics via `@repo/kafka` producer record headers and consumer hooks.
  - **Context-Aware Async Tracing:** In-process context tracking is handled by Node's `AsyncLocalStorage` (`runWithTraceContext`, `getTraceContext`, `withSpan`), enabling asynchronous background sweepers, workers, and consumer chains to automatically preserve span lineage and parent IDs.
  - **Automated Log-to-Trace Linking:** `@repo/monitoring` automatically stamps active `traceId` and `spanId` onto every structured JSON and console log entry (`[trace:<id>]`), allowing Grafana Loki to render direct 1-click drill-downs into Grafana Tempo trace waterfalls.
  - **OTel Collector & Grafana Tempo Storage:** Standalone observability infrastructure deployed via `docker-compose.observability.yml` running OpenTelemetry Collector (ports `4317` gRPC / `4318` HTTP), Grafana Tempo 2.6.1 (local Parquet block storage on port `3200`), Prometheus (`:9090`), Grafana Loki (`:3100`), and Grafana (`:3000`). Pre-provisioned dashboards include `Distributed Tracing & Sagas` (waterfall latency, checkout saga spans, p95/p99 histograms) and `Kafka & DLQ Lag Monitoring`.
- **Search infrastructure:** all OpenSearch SDK usage, index mappings, query DSL builders,
  search execution, single/bulk document operations, and reindex/alias helpers live in
  `@repo/opensearch` — import from there, never add the SDK or DSL to individual services
  directly. search-service owns index **writes** (via Kafka); other services may only **read**
  the index through the same package.
- **Cache infrastructure:** all Redis access goes through `@repo/redis`. Each service declares a single
  handle with `createRedisService({ url, keyPrefix, serviceName, logger })`, which binds the connection,
  the key namespace, `ping()` for health checks, and `close()` for shutdown — services never wire the
  client themselves. Keys are namespaced per service by the handle's `keys` builder (`search:v1:`,
  `product:v1:`, `analytics:v1:`), so one shared Redis instance stays partitioned. Reads go through
  `cacheRead`, which reports `hit`, `miss`, or `error`, and `@repo/monitoring`'s `createCacheMetrics`
  counts those three outcomes separately as `cache_hits_total` / `cache_misses_total` /
  `cache_errors_total` (labelled by `cache_type`) at `/metrics` — an unreachable Redis is an `error`,
  not a miss, so an outage cannot masquerade as a 0% hit rate. The admin dashboard's **Cache
  Performance** page (`/cache`) scrapes them from every service and reports a **hit rate and an error
  rate** per service (plus a per-cache breakdown). The error rate is the share of read attempts that
  failed because Redis was unreachable — it is shown next to the hit rate rather than folded into it,
  so a service with a poor hit rate and a healthy cache is distinguishable from one that cannot reach
  Redis at all. Cards are ranked by error rate (highest first) so a failing cache is the first thing
  displayed. Redis is treated as **optional everywhere**: every read
  falls through to the source of truth on a miss, and a Redis outage reports `degraded`, never
  `unhealthy`, in `/health`.
- **Event Resilience & Dead-Letter Queue (DLQ):** `@repo/kafka` incorporates intelligent poison-pill isolation. Malformed payloads or deterministic schema violations (`SyntaxError`, `ZodError`) fast-fail immediately to `<topic>.dlq` on attempt 1 without retry loops. Transient errors (database lock contention, connection failovers) retry with exponential backoff (1s, 2s, 4s) before routing to DLQ with comprehensive metadata headers (`x-original-topic`, `x-error-message`, `x-is-poison-pill`, `x-attempt-count`). Offsets commit cleanly, preventing consumer partition stalls.
- **Transactional Outbox Pattern & Pipelined Sweepers:** Services performing dual writes (e.g. `order-service` saving an order in MongoDB and publishing `order.created` to Kafka, `return-service` in MySQL) persist the event to an outbox collection/table within the same ACID transaction. An optimistic fast-path publishes immediately, while background sweepers reclaim unpublished events via atomic lease locks (`lockedUntil`) and monotonic fencing tokens. Sweepers execute chunked concurrent pipelining (`CHUNK_SIZE = 10` via `Promise.allSettled`) with pre-chunk leader heartbeat verification, accelerating backlog drain rates from 50 to 2,000+ msgs/sec during broker recoveries. Unbounded storage bloat is eliminated via automated 7-day retention: a native MongoDB partial TTL index on `publishedAt` (`partialFilterExpression: { status: 'PUBLISHED' }`) in `order-service`, and an hourly leader-locked chunked deletion sweeper in `return-service`.
- **Payment Webhook Idempotency & Resilient Ingestion:** To prevent duplicate event dispatches when Stripe retries webhooks, `payment-service` acquires an atomic idempotency lease in State Redis (`stripe:event:{id}`, 24h TTL, `SET NX EX`) before dispatching `payment.successful`. Duplicate events are immediately acknowledged with `200 OK` (`{ received: true, duplicate: true }`) without emitting duplicate Kafka messages, and transient broker errors release the lease to support Stripe exponential retries.
- **Thundering-Herd Shielding (`SingleFlightGroup`) across Read Models:** High-velocity storefront queries in `catalog-service` (`featured`, `best-sellers`, `new-arrivals`, `categoryTree`, `productCard`), `pricing-service` (product prices), `review-service` (ratings), and `api-gateway` wrap cache lookups with in-process `SingleFlightGroup` request coalescing. On cache miss or TTL expiration, simultaneous concurrent client requests share a single execution of the underlying database query, completely eliminating database connection pool exhaustion and query stampedes.
- **Inventory Reservation Expiry Pipelining:** The automated checkout reservation sweeper in `inventory-service` sweeps expired checkouts in bounded concurrent chunks (`CHUNK_SIZE = 20` via `Promise.allSettled`), pipelining Redis stock counter increments and Kafka `inventory.reservation.expired` emissions with deterministic product partition keys. This drops sweep execution duration by >90% during abandoned cart surges and prevents leader lock lease expirations.
- **Distributed Leader Election & Real-Time Clustered Sync:** Background outbox sweepers (`order-service`), cart reapers (`cart-service`), reservation expirations (`inventory-service`), and saga timeouts acquire single-active cluster ownership via `DistributedLeaderElector` or `withClusterLock` over `@repo/redis`. Real-time WebSocket services (`support-service`, `chat-service`, `notification-service`) synchronize socket rooms horizontally across Kubernetes replicas using dedicated Redis Pub/Sub backplanes (`support:realtime:events`) and hybrid room scoping (`conv:${conversationId}`), preventing cluster split-brain while eliminating $O(N^2)$ socket broadcast fanout.
- **Materialized Financial Ledgers & Asynchronous Fraud Pipelines:** The append-only double-entry financial journal (`payout-service`) maintains materialized account balances on `ledger_accounts.current_balance`, atomically incremented/decremented inside balanced journal transactions to ensure $O(1)$ indexed balance reads. The real-time risk assessment engine (`fraud-service`) employs bounded asynchronous worker pools via `asyncio.gather` and `asyncio.Semaphore(10)` to process high-velocity Kafka batches concurrently, eliminating consumer partition lag during flash-sale spikes.
- **Hyperscale Data Architecture & Sharding Rules:** To prevent storage I/O and RAM bottlenecks, read-heavy storefront projections (`catalog-service`) route read queries to PostgreSQL read-replicas (`readPrisma` via PgBouncer port 6432) while Kafka projection writes persist to primary (`prisma`). To eliminate replication lag anomalies (<50ms WAL latency), an atomic 500ms Read-Your-Writes lease is set in Redis (`markReadYourWrites`) upon mutations, forcing edge requests from mutating clients to query `prisma` directly and bypass stale Redis caches. PostgreSQL-backed writers additionally return `x-db-lsn` (`pg_current_wal_lsn()`), which the gateway caches per client session; `catalog-service` compares that LSN with the replica's `pg_last_wal_replay_lsn()` and falls back to the primary while the replica lags. High-volume MongoDB collections (`order-service`) enforce horizontal hashed sharding (`{ userId: "hashed" }`) with compound scatter-gather mitigation indexes for seller and saga queries. Redis cluster keys enforce `{tenant_id:warehouse_id}` multi-tenant hash tags for CRC16 slot pinning.
- **Dual-Redis State vs Cache Isolation:** To safeguard inventory stock counters, distributed locks, idempotency leases, outbox leader election, fraud replay guards, and buffered payment events from eviction under memory pressure, Redis architecture is bifurcated into **State Redis** (`:6380`, `maxmemory-policy noeviction`, AOF appendonly, provisioned in Kubernetes via `infrastructure/kubernetes/base/data/redis-state.yaml` and `REDIS_STATE_URL`) and **Cache Redis** (`:6379`, `allkeys-lru`, `REDIS_CACHE_URL` / `REDIS_URL`) for volatile API Gateway rate limits, singleflight coalescing, and catalog/product read caches. All lock/idempotency-bearing services (`cart`, `inventory`, `order`, `payment`, `pricing`, `product`, `promotion`, `return`, `review`, `support`, `tax`, `fraud`) isolate stateful keys onto State Redis. Zero production paths call blocking Redis `KEYS *` — `pricing-service` and `tax-service` use O(1) namespace version counters (`INCR`), and `fraud-service` uses non-blocking `SCAN COUNT 100` + `UNLINK`.
- **Bounded Gateway Telemetry & Scoped Read-Your-Writes:** `api-gateway` normalizes Prometheus route labels (`normalizeGatewayRoute`) by stripping query strings and collapsing UUIDs, Mongo ObjectIds, and numeric path IDs to `:id`, preventing unbounded metric cardinality. Edge Read-Your-Writes Redis lookups (`resolveScopedRywClientId`) run exclusively on `GET`/`HEAD` requests to replica-backed services (`catalog-service`, `product-service`) for explicitly identified sessions (`authUserId`, `x-client-session-id`, `x-guest-token`), avoiding per-request Redis overhead for mutations and anonymous traffic.
- **Cross-Pod Probabilistic Filter Synchronization:** `product-service` (`product:bloom:sync`) and `catalog-service` (`catalog:bloom:sync`) fan out newly created entity keys across replicas over Redis Pub/Sub so local in-memory Bloom filters never return cross-pod 404 false negatives. `fraud-service` enforces cluster-wide replay detection via atomic State Redis `SET NX EX` (`DistributedReplayGuard`) with local CuckooFilter fallback when Redis is unreachable.
- **Tiered Kafka Partitioning & Dynamic Replication Durability:** Topics are partitioned dynamically based on throughput velocity (Tier 1 & Tier 2: 16 partitions; Tier 3: 8; Tier 4: 4). `packages/kafka/src/init-topics.ts` inspects live cluster size via `admin.describeCluster()` and auto-scales `replicationFactor` up to `3` with `min.insync.replicas=2` on 3+ broker clusters (overridable via `KAFKA_REPLICATION_FACTOR` / `KAFKA_MIN_INSYNC_REPLICAS`) while staying RF=1 on single-broker local environments.
- **Inventory & Payment Outbox Durability:** `inventory-service` persists failed direct Kafka publishes to `inventory_db.outbox_events` and runs a leader-fenced relay worker (`startInventoryOutboxRelay`, CDC-aware via `INVENTORY_OUTBOX_CDC_MODE`). `payment-service` persists COD collections, remittances, and reconciliation batches durably in PostgreSQL (`payment_db`) and buffers failed Kafka webhook/refund dispatches in State Redis (`payment:outbox:pending` with dead-letter parking at `payment:outbox:dead`) drained FIFO by `startPaymentOutboxSweeper`.
- **Chaos Engineering & In-Flight Concurrency Bulkheads:** Multi-database checkout Saga resilience is verified continuously via CNCF Chaos Mesh manifests (`infrastructure/chaos/`). The API Gateway enforces in-flight concurrency bulkheads (clamping concurrent checkout requests from 50 to 5) and adaptive rate-limiting (clamping from 30 to 5 req/min) during downstream degradation, fast-shedding with HTTP 503 and `Retry-After: 15` to protect database pools. The **mixed-traffic drill** (`infrastructure/chaos/flash-sale-mixed-traffic.yaml`) runs order-plane latency and catalog replica lag in a `Parallel` branch during flash-sale checkout, then a 60s `Suspend` observes recovery; success requires both checkout fast-shed and LSN-guarded storefront reads with no stale-product regressions.
- **Real-Time CDC (Change Data Capture via Debezium Server):** For high-velocity relational transactional databases (`inventory_db`, `payout_db`), transactional outbox events (`outbox_events` table) are streamed directly from PostgreSQL WAL logical replication (`pgoutput`) via standalone Quarkus Debezium Server (`docker-compose.cdc.yml`). The Debezium Outbox Event Router Single Message Transform (SMT) maps the outbox table's `type` field to the destination Kafka topic, `aggregateid` to the Kafka record key, and delivers the clean JSON payload sub-5ms without database polling overhead or lock contention.
- **Kafka Schema Registry & Contract Governance (Karapace):** Event contract integrity across all 28 services is enforced by Karapace Schema Registry (`docker-compose.schema-registry.yml`, host :8082 / container :8081). Serializers encode message payloads in Confluent Wire Format (`0x00` magic byte + 4-byte Schema ID), and `@repo/kafka` consumers automatically detect and deserialize registered schemas or transparently fall back to plain JSON. Backward and full compatibility checks prevent breaking payload modifications, with real-time subject schema inspection exposed via `kafka-ui`.
- **Full-Stack Distributed Tracing (Tempo + OTel Collector):** End-to-end W3C Trace Context (`traceparent` / `tracestate`) spans the complete request journey: Client/Storefront → API Gateway → Backend microservices → Kafka event producers and consumers. Spans are batched by OpenTelemetry Collector via gRPC (:4317) / HTTP (:4318) and stored in Grafana Tempo (:3200). Grafana links Prometheus metrics, Tempo traces, and Loki logs through reciprocal drill-downs (`uid: tempo`, `uid: loki`, `uid: prometheus`), enabling one-click jump from a latency spike or 5xx metric exemplar directly into the distributed trace and associated service logs.
- **Automated Synthetic Canary & E2E Health Prober:** Proactively validates real user journeys before customers encounter outages. Runs fast read probes every 60s (Home Aggregation, OpenSearch Autocomplete, Edge Stock Cache) and transactional checkout probes every 180s (Stock Check $\rightarrow$ Fast-Path Reservation $\rightarrow$ Draft Order $\rightarrow$ Mock Pay $\rightarrow$ Auto-Cleanup Compensation). Side-effects are completely neutralized downstream via dedicated canary identifiers (`CANARY_USER_ID = "usr_synthetic_canary_daemon"`, `CANARY_SKU_ID = 99901`) and `x-synthetic-probe: true` header tagging; `email-service` suppresses emails, `analytic-service` skips KPI/GMV recording, `fraud-service` bypasses velocity/anomaly scoring, and `payout-service` skips seller ledger accruals. API Gateway enforces zero-trust perimeter sanitization by stripping untrusted client-supplied `x-synthetic-probe` headers. Prometheus alert rules fire Critical P1 notifications upon $\ge 2$ consecutive failures, visualized in the Admin Dashboard at `/system-health` with interactive waterfall latency breakdowns.
- **Synthetic Uptime Probes & First-Party Client Error Tracking:** The Blackbox Exporter (`infrastructure/observability/blackbox/blackbox.yml`) probes HTTP targets (`api-gateway`, `client`, `admin`, `product-service`) and TCP dependencies (`postgres`, `redis`, `kafka`, `mongo`) locally, and runs as a hardened `observability` namespace Deployment with Prometheus Operator `Probe` CRDs for external hostnames and in-cluster Services in Kubernetes. Browser error boundaries in the storefront and admin apps report deduplicated, truncated exceptions to `POST /api/v1/telemetry/client-errors` (public, 30 req/min per IP, 32 KB limit, strict Zod schema); the gateway redacts bearer tokens/JWTs, logs structured `Client runtime error reported` events, and increments `gateway_client_errors_total{app,kind}`. Alerts: `UptimeProbeFailed`, `UptimeProbeDegraded`, `UptimeProbeLatencyHigh`, `UptimeTlsCertificateExpiring`, and `ClientErrorRateHigh`. See `docs/OBSERVABILITY.md`.
- **Tier-1 Flash-Sale PostgreSQL Datastore Isolation (`docker-compose.tier1-db.yml`):** Physically isolates high-frequency transactional and financial ledger databases (`inventory_db`, `pricing_db`, `payout_db`) into dedicated PostgreSQL containers with independent CPU/RAM limits, dedicated storage volumes, and isolated logical WAL streaming slots. PgBouncer (`:6432`) dynamically multiplexes application traffic with zero client refactoring, eliminating single-container disk IOPS saturation and WAL bottlenecking during flash-sale events.
- **Continuous Penetration Testing with Strix (`.github/workflows/strix-penetration-test.yml`):** Runs automated AI-driven security scans on pull requests and manual triggers, analyzing changed files and API perimeter attack surfaces against OWASP API Top 10 vulnerabilities, unauthorized privilege escalation, and security regression before code merges.
- **CORS:** each service allow-lists the specific frontend origins it serves

  (`client` :3002, `admin` :3003, `seller` :3004) via `resolveCorsOrigins`/explicit callbacks. Wildcards are
  rejected when credentials are enabled.

- **Error shape:** `{ message }` JSON with correct status codes; a global error handler
  exists in the Express services.

## Known constraints

- Kafka bootstrap servers are configured via `KAFKA_BROKERS` (with `KAFKA_BROKER` kept
  as a legacy alias); `@repo/kafka` reads them from the environment, so local, clustered
  and managed Kafka clusters are supported without a hardcoded broker list.
- `email-service` is a worker-only process with no HTTP server or health endpoint.

## Hyperscale Topology (M1–M6)

The single-region platform scales out through layered milestones documented in dedicated guides:

- **Data plane** — `docs/DATA-PLANE-SCALING.md`: sharded Redis stock gatekeeper (`REDIS_STOCK_SHARD_URLS`, `REDIS_STOCK_SHARD_WEIGHTS`, `INVENTORY_BUCKET_COUNT`, claim TTLs), Redis cache/state split with Sentinel options (`REDIS_STATE_SENTINELS`), PostgreSQL read replicas + PgBouncer connection budgets, inventory table partitioning, MongoDB sharding with the seller-order projection (`ORDER_SELLER_PROJECTION_ENABLED`), and Kafka tiered retention (`KAFKA_DEFAULT_RETENTION_MS`, `KAFKA_TIER1/2/3_RETENTION_MS`, `KAFKA_DLQ_RETENTION_MS`).
- **Reliability** — `docs/SLO.md`: browsing/search/inventory/checkout SLOs, multi-window burn-rate alerts, error-budget policy, and scheduled Chaos Mesh drills.
- **Delivery** — `docs/PROGRESSIVE-DELIVERY.md` and `docs/BENCHMARK-HARNESS.md`: gated Argo Rollouts canary for `api-gateway`, `scripts/rollback-deployment.sh`, and staged benchmarks with honest evidence collection under `infrastructure/evidence/`.
- **Cells** — `docs/CELL-ARCHITECTURE.md`: cell overlays/namespaces, gateway cell routing (`CELLS_ENABLED`, `CELL_ID`, `CELL_ROUTING_TABLE` / `CELL_ROUTING_TABLE_PATH`), weighted rendezvous placement, cross-cell reconciliation, and Argo CD app-of-apps.
- **Multi-region DR** — `docs/MULTI-REGION-DR.md`: active-passive `us-east-1` (cell-a) and `eu-west-1` (cell-b) with gateway region routing (`REGIONS_ENABLED`, `REGION_ID`, `REGION_ROUTING_TABLE` / `REGION_ROUTING_TABLE_PATH`), cross-region Kafka MirrorMaker 2 (`infrastructure/kubernetes/multi-region/mirror`), an EU data-residency routing example, per-cell PostgreSQL/MongoDB backups, `scripts/region-failover.sh`, and `scripts/backup-restore-drill.sh`.
- **Edge, infrastructure & cost** — `infrastructure/terraform/modules/{cdn,dns,s3,security}` (opt-in CloudFront, Route53 failover DNS, S3 media with cross-region replication, CloudFront WAF), per-cell budgets and tagging in `docs/FINOPS.md`, and the zero-trust workload identity proposal in `docs/adr/0008-zero-trust-workload-identity.md`.
- **Evidence & gates** — `docs/HYPERSCALE-VALIDATION-EVIDENCE.md`: static gates `verify-karpenter.sh`, `verify-capacity-budgets.mjs`, `verify-scaling-policies.mjs`, `verify-slo-and-chaos.mjs`, `verify-progressive-delivery.mjs`, `verify-benchmark-harness.mjs`, `verify-cells.mjs`, `verify-multi-region.mjs`, `verify-hyperscale-evidence.mjs`, and `verify-ci-governance.mjs`. Unexecuted runtime checks are reported as `runtime-validation-required`.
