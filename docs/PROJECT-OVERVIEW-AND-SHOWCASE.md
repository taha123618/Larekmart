# Larekmart — Detailed Project Overview, Visual Showcase & Resilience Guide

> This document preserves the full visual storefront walkthrough, 15 high-concurrency Daraz-scale resilience patterns, detailed monorepo layout, and Kubernetes/Chaos Mesh runbook from the original root README. For the concise entry point, see [README.md](../README.md).

---

**Larekmart** is a production-grade microservices e-commerce platform designed for multi-tenant marketplace scale (Amazon, AliExpress, and Daraz). It pairs a customer storefront and an admin management dashboard with a **centralized Fastify API Gateway** and **twenty-eight backend services** communicating **asynchronously over Apache Kafka** and persisting data via a **polyglot architecture** (PostgreSQL for products, inventory, catalog, shipping, users, media, analytics, notifications, reviews, wishlists, promotions, pricing, vendors, sellers, commissions, payouts, fraud, support, and chat; MongoDB for orders and carts; MySQL 8.0 with dedicated, isolated instances for tax compliance on port 3306 and returns management on port 3307).

Engineered to endure massive high-concurrency shopping festivals (e.g., 11.11 flash sales with 5,000+ req/sec on hot items), the platform features a **Distributed Multi-DB Checkout Saga (Dual-ACK)**, **Transactional Outbox** event publishing with **Defensive Monotonic Fencing Tokens**, **Distributed Leader Election for Outbox Sweepers**, **API Gateway Thundering-Herd Protection (`SingleFlight`)**, **In-Flight Concurrency Bulkheads & Adaptive Rate Limiting**, **PostgreSQL Read-Replica Projections with 500ms Read-Your-Writes (RYW) Consistency Leases**, **MongoDB Orders Horizontal Sharding**, **High-Velocity Redis Stock Gatekeeper with Cluster Hash-Tag Slot Pinning (`{tenant_id:warehouse_id}`)**, **Zero-Trust Perimeter Identity Stripping & Constant-Time Secret Verification**, **Kafka Dead-Letter Queue (DLQ) Resilience**, **PgBouncer Transaction Pooling (Port 6432)**, **Declarative Chaos Mesh Engineering (Serial + Parallel Mixed-Traffic Order/Read Drills)**, and **Telemetry Ring Buffer Micro-Batching** (reducing DB write queries by 99.8%).

The repository is organized as a **pnpm 9 + Turborepo** monorepo: Next.js frontends, polyglot Node, Go, and Python services, and shared internal packages managed with unified tooling, strict TypeScript typing, declarative Kustomize Kubernetes deployments (`infrastructure/kubernetes`), and CNCF Chaos Mesh simulations (`infrastructure/chaos`).

---

## 🖼️ Storefront Visual Showcase

<div align="center">

> **A modern, responsive, high-converting customer shopping experience built with Next.js 16 (App Router), Tailwind CSS v4, Zustand, Framer Motion, and Stripe.**

| [🏠 Homepage Tour](#-1-storefront-homepage-walkthrough-8-slides) | [🛍️ Product Detail](#-2-product-discovery--shopping-cart) | [🛒 Smart Cart](#-2-product-discovery--shopping-cart) | [💳 4-Step Checkout Flow](#-3-streamlined-4-step-checkout-flow) | [🚚 Order Tracking](#-4-post-purchase--real-time-order-tracking) |
| :--------------------------------------------------------------: | :-------------------------------------------------------: | :---------------------------------------------------: | :-------------------------------------------------------------: | :--------------------------------------------------------------: |

<br/>

<p align="center">
  <a href="../public/images/client/home/home-01.png">
    <img src="../public/images/client/home/home-01.png" alt="Larekmart Customer Storefront Homepage Preview" width="100%" />
  </a>
  <br/>
  <em>✨ High-converting customer storefront featuring responsive category discovery, dynamic hero carousels, and flash deals.</em>
</p>

</div>

<br/>

### 🏠 1. Storefront Homepage Walkthrough (8 Slides)

<details open>
<summary><b>▶ Click to expand / collapse the Homepage Walkthrough (8 sections)</b></summary>
<br/>

<table>
  <tr>
    <td align="center" width="50%">
      <b>Slide 1/8: Hero Showcase & Dynamic Categories</b><br/>
      <sub>Interactive hero banner with promotional carousels, instant search bar, and marketplace navigation.</sub><br/><br/>
      <a href="../public/images/client/home/home-01.png">
        <img src="../public/images/client/home/home-01.png" alt="Slide 1 - Storefront Hero & Top Categories" width="100%" />
      </a>
    </td>
    <td align="center" width="50%">
      <b>Slide 2/8: Flash Deals & Limited-Time Offers</b><br/>
      <sub>Real-time countdown counters, dynamic percentage-off badges, and quick-add actions.</sub><br/><br/>
      <a href="../public/images/client/home/home-02.png">
        <img src="../public/images/client/home/home-02.png" alt="Slide 2 - Flash Sales & Deal Counters" width="100%" />
      </a>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <b>Slide 3/8: Popular Categories & Trending Grid</b><br/>
      <sub>Curated category tiles, trending product grids, and catalog discovery entrypoints.</sub><br/><br/>
      <a href="../public/images/client/home/home-03.png">
        <img src="../public/images/client/home/home-03.png" alt="Slide 3 - Popular Categories & Trending Grid" width="100%" />
      </a>
    </td>
    <td align="center" width="50%">
      <b>Slide 4/8: Promotional Campaigns & Spotlight Banners</b><br/>
      <sub>Seasonal promotional highlights, coupon announcements, and partner campaigns.</sub><br/><br/>
      <a href="../public/images/client/home/home-04.png">
        <img src="../public/images/client/home/home-04.png" alt="Slide 4 - Promotional Campaigns & Marketing Highlights" width="100%" />
      </a>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <b>Slide 5/8: Personalized Recommendations & Best Sellers</b><br/>
      <sub>Recommendation engine suggestions, verified customer review ratings, and price tags.</sub><br/><br/>
      <a href="../public/images/client/home/home-05.png">
        <img src="../public/images/client/home/home-05.png" alt="Slide 5 - Recommended For You & Best Sellers" width="100%" />
      </a>
    </td>
    <td align="center" width="50%">
      <b>Slide 6/8: Official Brands & Curated Stores</b><br/>
      <sub>Marketplace brand spotlights, seller storefront links, and seasonal lookbooks.</sub><br/><br/>
      <a href="../public/images/client/home/home-06.png">
        <img src="../public/images/client/home/home-06.png" alt="Slide 6 - Official Brands & Curated Collections" width="100%" />
      </a>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <b>Slide 7/8: Value Propositions & Newsletter</b><br/>
      <sub>Buyer protection guarantees, global shipping terms, 24/7 support & VIP membership signup.</sub><br/><br/>
      <a href="../public/images/client/home/home-07.png">
        <img src="../public/images/client/home/home-07.png" alt="Slide 7 - Buyer Protection & Newsletter Subscription" width="100%" />
      </a>
    </td>
    <td align="center" width="50%">
      <b>Slide 8/8: Global Footer & Marketplace Directory</b><br/>
      <sub>Payment provider badges, legal/security policies, currency selector, and site navigation.</sub><br/><br/>
      <a href="../public/images/client/home/home-08.png">
        <img src="../public/images/client/home/home-08.png" alt="Slide 8 - Storefront Footer & Marketplace Directory" width="100%" />
      </a>
    </td>
  </tr>
</table>

</details>

<br/>

### 🛍️ 2. Product Discovery & Shopping Cart

<table>
  <tr>
    <td align="center" width="50%">
      <b>📦 Rich Product Detail Experience</b><br/>
      <sub>Multi-angle image gallery, color/variant selectors, real-time inventory checks, verified purchase reviews, and wishlist alerts.</sub><br/><br/>
      <a href="../public/images/client/product-detail.png">
        <img src="../public/images/client/product-detail.png" alt="Product Detail Page" width="100%" />
      </a>
    </td>
    <td align="center" width="50%">
      <b>🛒 Authoritative Cart & Real-Time Estimates</b><br/>
      <sub>MongoDB-backed persistent cart, promotional coupon discounts, real-time tax estimation, and estimated shipping fees.</sub><br/><br/>
      <a href="../public/images/client/cart.png">
        <img src="../public/images/client/cart.png" alt="Shopping Cart Page" width="100%" />
      </a>
    </td>
  </tr>
</table>

<br/>

### 💳 3. Streamlined 4-Step Checkout Flow

<details open>
<summary><b>▶ Click to expand / collapse the 4-Step Checkout Flow</b></summary>
<br/>

<table>
  <tr>
    <td align="center" width="50%">
      <b>Step 1: Shipping Address & Recipient Details</b><br/>
      <sub>Saved user addresses, interactive address validation, and delivery instructions.</sub><br/><br/>
      <a href="../public/images/client/checkout-01.png">
        <img src="../public/images/client/checkout-01.png" alt="Checkout Step 1 - Shipping Address" width="100%" />
      </a>
    </td>
    <td align="center" width="50%">
      <b>Step 2: Shipping Methods & Live Carrier Rates</b><br/>
      <sub>Multi-carrier delivery estimates (Standard, Express, Overnight) and carrier selection.</sub><br/><br/>
      <a href="../public/images/client/checkout-02.png">
        <img src="../public/images/client/checkout-02.png" alt="Checkout Step 2 - Shipping Method" width="100%" />
      </a>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <b>Step 3: Secure Payment Methods</b><br/>
      <sub>Stripe payment elements, credit/debit card processing, Klarna installments, and Cash on Delivery (COD).</sub><br/><br/>
      <a href="../public/images/client/checkout-03.png">
        <img src="../public/images/client/checkout-03.png" alt="Checkout Step 3 - Payment Method" width="100%" />
      </a>
    </td>
    <td align="center" width="50%">
      <b>Step 4: Final Review & Order Placement</b><br/>
      <sub>Transparent itemized totals, tax audit quotes, shipping insurance options, and one-click order confirmation.</sub><br/><br/>
      <a href="../public/images/client/checkout-04.png">
        <img src="../public/images/client/checkout-04.png" alt="Checkout Step 4 - Order Review" width="100%" />
      </a>
    </td>
  </tr>
</table>

</details>

<br/>

### 🚚 4. Post-Purchase & Real-Time Order Tracking

<table>
  <tr>
    <td align="center" width="100%">
      <b>📋 Order Confirmation & Live Checkpoint Tracking</b><br/>
      <sub>Instant invoice generation, order lifecycle states (Created ➔ Confirmed ➔ Dispatched ➔ Delivered), carrier tracking checkpoint timeline, and self-service return request initiator.</sub><br/><br/>
      <a href="../public/images/client/order.png">
        <img src="../public/images/client/order.png" alt="Order Confirmation and Tracking Page" width="90%" />
      </a>
    </td>
  </tr>
</table>

---

## System Architecture

```
                         ┌───────────────────────┐
                         │        Clerk          │  auth + session claims (role: user|admin|seller)
                         └───────────┬───────────┘
                                     │ Bearer JWT
          ┌──────────────────────────┼──────────────────────────┐
          │                          │                          │
   ┌──────▼───────┐           ┌──────▼───────┐           ┌──────▼───────┐
   │   client     │           │    seller    │           │    admin     │
   │  Next.js 16  │           │    Nuxt 3    │           │  Next.js 16  │
   │   :3002      │           │    :3004     │           │   :3003      │
   └──────┬───────┘           └──────┬───────┘           └──────┬───────┘
          │                          │                          │
          └──────────────────────────┼──────────────────────────┘
                                     │ HTTPS / REST
                                     ▼
                      ┌─────────────────────────────┐
                      │         api-gateway         │  Fastify 5 (:8080 / :8090)
                      │ • Clerk session & headers   │  Reverse proxy, rate limiting,
                      │ • Internal secret signing   │  circuit breaker, retries,
                      │ • Home agg (/api/v1/home)   │  and request correlation
                      └──────────────┬──────────────┘
                                     │ x-user-id, x-user-role, x-internal-secret
      ┌──────────────────────────────┼──────────────────────────────┬──────────────────────────────┐
      │                              │                              │                              │
┌─────▼──────────┐            ┌──────▼───────┐               ┌──────▼───────┐               ┌──────▼───────┐
│ product-service│            │ auth-service │               │notification- │               │payment-service│
│ Express :8000  │            │ Express :8003│               │   service    │               │  Hono :8002  │
│ Prisma/Postgres│            │ Clerk proxy  │               │ Go (Chi)     │               │  Stripe      │
└─────┬──────────┘            └──────┬───────┘               │ :8005        │               └──────┬───────┘
      │ product.*                    │ user.created          └──────▲───────┘                      │ payment.*
      │                              │                              │                              │
      ▼                              ▼                              │                              ▼
┌───────────────┐             ┌──────────────┐                      │                       ┌──────────────┐
│ Kafka cluster │◄────────────┤email-service │◄─────────────────────┼───────────────────────┤order-service │
│  (3 brokers)  │             │ (worker)     │                      │                       │Fastify :8001 │
└───────┬───────┘             └──────────────┘                      │                       │MongoDB       │
        │                                                           │                       └──────────────┘
        │ all domain event streams                                  │
        ▼                                                           │
┌───────────────────────┐                                           │
│   analytic-service    │                                           │
│   Go (Chi) :8004      │                                           │
│ ClickHouse & Postgres │                                           │
└───────────────────────┘                                           │
        ▲                                                           │
        └───────────────────────────────────────────────────────────┘
```

#### Real-Time Communications & Omnichannel Support Topology

```text
       ┌──────────────────────────────┐
       │     apps/client (:3002)      │  Customer Storefront (LiveChatDrawer, /account/chat, Order actions)
       │     apps/seller (:3004)      │  Seller Dashboard (/chat, /support, Order fulfillment actions)
       │     apps/admin  (:3003)      │  Admin Moderation & Support Center (/chat, /support)
       └──────────────┬───────────────┘
                      │ HTTPS & WebSockets (WSS)
                      ▼
       ┌──────────────────────────────┐
       │         api-gateway          │  Fastify 5 (:8080 / :8090)
       │  • Strips untrusted headers  │  Reverse proxy & WebSocket pass-through
       │  • Injects verified claims   │  Zero-trust cryptographic secret signing
       └──────┬────────────────┬──────┘
              │                │
              │ /socket.io/*   │ /api/v1/support/*
              │ /api/v1/chat/* │
              ▼                ▼
┌──────────────────────────┐  ┌──────────────────────────┐
│       chat-service       │  │     support-service      │
│ Fastify 5 + Socket.IO    │  │ NestJS 11 + Fastify 5    │
│ Port: 8026               │  │ Port: 8025               │
│ DB: chat_db    │  │ DB: support_db │
│ (Drizzle ORM / Postgres) │  │ (Prisma / Postgres)      │
└─────────────┬────────────┘  └─────────────┬────────────┘
              │                             │
              ├───────────┬─────────────────┤
              │           │                 │
              ▼           ▼                 ▼
     ┌──────────────┐ ┌───────────────┐ ┌───────────────┐
     │ Redis PubSub │ │ Apache Kafka  │ │ notification- │
     │ chat:v1:*    │ │ (3 Brokers)   │ │ service       │
     │ Socket Clust.│ │ chat.*        │ │ Go Chi :8005  │
     └──────────────┘ └───────────────┘ └───────────────┘
```

> **Edge Ingress & Unified Gateway Routing**: Public internet traffic terminates TLS at **Traefik v3** (`docker-compose.traefik.yml`), which enforces strict router priorities (`priority=100` on API gateway vs `priority=50` on storefront) so Next.js catch-all routes never shadow API endpoints or WebSockets. Both frontends compile against a unified gateway variable (`NEXT_PUBLIC_API_GATEWAY_URL: http://localhost:8090`), treating individual microservice URLs as optional overrides to eliminate static build redeployments on routing changes.

> **Zero Trust Perimeter & Event-Driven Core**: Cross-service communication is strictly asynchronous through Kafka events; backend services never make synchronous HTTP calls to one another. All public traffic enters through `api-gateway`, which enforces rate limits, validates Clerk sessions, scrubs spoofed headers, and injects verified identity claims signed with `x-internal-secret`. The gateway boots independently of downstream services, leveraging Opossum circuit breakers for graceful degradation (returning degraded stub payloads for non-critical reads such as reviews, wishlists, and recommendations during outages) while strictly failing closed with structured 503 responses on transactional endpoints. Downstream services verify transport authenticity in constant time and strictly decouple gateway transport secrets from administrative end-user privileges. For deep architectural specifications, see [`docs/EVENT-DRIVEN-ARCHITECTURE.md`](./EVENT-DRIVEN-ARCHITECTURE.md) (event schemas), [`SECURITY.md`](../SECURITY.md) (perimeter & cryptographic standards), and [`docs/SECURITY-AUDIT-REPORT.md`](./SECURITY-AUDIT-REPORT.md) (vulnerability analysis & remediation log).

> **Deterministic Anti-Starvation Resource Boundaries**: All 44 service containers in `docker-compose.yml` (28 microservices, 3 Kafka KRaft brokers, OpenSearch, PostgreSQL, and MySQL) enforce granular CPU and RAM limits and reservations (`deploy.resources.limits` & `reservations`) using 6 standardized profiles, preventing host memory starvation and Linux OOM killer termination under peak marketplace loads.

### ⚡ Daraz-Scale High-Concurrency Architecture & Resilience Engineering

To sustain **tens of thousands of concurrent users** and prevent cascading system failures during 11.11 shopping festivals and high-velocity flash sales (5,000+ req/sec on hot items), Larekmart incorporates fifteen enterprise distributed systems patterns:

1. **Distributed Multi-DB Checkout Saga (Dual-ACK & Automated Refunds)**:
   - When a payment completes, three physically distinct database engines must achieve consistency without 2PC locking: `order-db` (MongoDB), `inventory-db` (PostgreSQL), and `tax_db` (MySQL).
   - Order confirmation requires a **Dual-ACK**: `inventory.stock.sold` (inventory settlement) + `tax.calculation.completed` (tax snapshot & liability).
   - If either stock or tax calculation fails, `order-service` aborts confirmation, trips the compensation flow, emits `payment.refund.requested` (triggering automated Stripe refunds in `payment-service`), and cancels reservations.
   - An active background sweeper runs every 30s to cancel any order trapped in `pending_confirmation` longer than 60s.
2. **Transactional Outbox Pattern & Adaptive Continuous Drain (`order-service`)**:
   - Eliminates dual-write inconsistencies between MongoDB and Kafka.
   - Orders and `OutboxEvent` documents (status `PENDING`) are written within the same atomic database transaction.
   - Optimistic non-blocking fast-path dispatch publishes immediately, marking the outbox event `PUBLISHED`.
   - **Adaptive High-Throughput Continuous Drain**: Replaces naive polling with an adaptive continuous `while (hasMore)` sweeper draining batches of 200 events in parallel chunks of 50 without event-loop sleep starvation, clearing flash-sale backlogs at 1,500+ events/sec.
   - **W3C Trace Context Continuity**: Persists transport headers (`headers: { traceparent, x-correlation-id }`) in MongoDB `OutboxEvent` documents. Fast-path and sweeper publishing runs within `runWithTraceContext` and forwards headers into Kafka, ensuring downstream consumers (`payment-service`, `inventory-service`, `tax-service`, `analytic-service`) link directly to the shopper's original checkout HTTP span in Grafana Tempo.
   - Sweeper lease renewals operate inside decoupled, high-priority asynchronous background loops using defensive monotonically increasing fencing tokens that prevent overlapping execution and duplicate Kafka dispatches during runtime thread blocks or I/O locks.
   - Native MongoDB TTL indexes automatically purge published events after 7 days, maintaining an immutable audit log without unbounded storage growth.
3. **API Gateway Thundering-Herd Protection (`SingleFlightGroup`)**:
   - High-velocity read routes (e.g. `GET /api/v1/inventory/:productId/availability` and home aggregation `GET /api/v1/home`) coalesce concurrent requests for identical cache keys onto a single in-flight Promise.
   - When 5,000 concurrent shoppers request product stock on a cache miss, **exactly 1 request** hits downstream PostgreSQL/Redis, with the result broadcast to all waiting callers, completely shielding backends from cache stampedes.
4. **Distributed Mutation Idempotency Key Engine (`@repo/redis`)**:
   - State-mutating routes (e.g., `POST /orders/cod`) enforce IETF-standard `Idempotency-Key` headers.
   - Redis atomic leases (`acquireIdempotencyLock`) grant mutual exclusion:
     - First attempt: acquires lock and processes order.
     - Concurrent attempt: returns `409 Conflict` ("Mutation currently in-flight").
     - Replayed attempt: transparently serves cached response with header `Idempotent-Replayed: true` with 0 database or Kafka interaction.
5. **High-Velocity Redis Stock Gatekeeper & Sub-Bucket Partitioning (Flash Sale Engine)**:
   - Evaluates stock availability directly in Redis using atomic Lua decrement scripts (`stock:available:{tenant_id:warehouse_id}:productId:variantId`).
   - **Distributed Stock Bucket Partitioning**: Distributes flash-sale inventory across $N$ sub-buckets (`:b0..:b3`) with randomized client hashing, eliminating single-core Redis CPU saturation under 50,000+ RPS peak traffic.
   - Strictly enforces dual-token `{tenant_id:warehouse_id}` CRC16 slot-tagging conventions and runtime bracket hash-tag validation guards (`CrossSlotValidationError`, `InvalidHashTagError`) to prevent multi-key `CROSSSLOT` exceptions across distributed Redis clusters.
   - Fast-fails requests under 0 stock in <1ms without touching PostgreSQL connection pools or acquiring table row locks.
   - In-memory claim tokens (`stock:claim:{tenant_id:warehouse_id}:referenceId`) hold reservations during checkout; failures automatically invoke compensation rollbacks (`INCRBY`).
6. **Zero-DB Cryptographic Price Verification (`order-service` ↔ `pricing-service`)**:
   - Eliminates cross-database queries between `order-service` and PostgreSQL `product_db` on checkout.
   - `pricing-service` signs promotional and cart price snapshots using HMAC-SHA256 (`signedQuoteToken`).
   - `order-service` verifies quote authenticity and non-expiration cryptographically with constant-time comparisons (`crypto.timingSafeEqual`) in **0 database roundtrips**, preventing relational connection pool exhaustion during flash sales.
7. **Kafka Consumer Poison-Pill Isolation & Dead-Letter Queue (DLQ)**:
   - Malformed payloads, corrupted bytes, and schema violations (`SyntaxError`, `ZodError`) fast-fail immediately to `<topic>.dlq` on attempt 1 without retry delays.
   - Transient errors (DB connection blips, lock contention) retry with exponential backoff (1s, 2s, 4s) before routing to DLQ with comprehensive audit headers (`x-original-topic`, `x-error-message`, `x-is-poison-pill`, `x-attempt-count`).
   - Consumer partitions commit offsets cleanly and never stall.
   - **DLQ Operations Platform & Replay Engine (`@repo/kafka/src/dlq`, `@repo/opensearch/src/dlq`)**:
     - **Interactive Terminal CLI (`pnpm dlq`)**: Cluster-wide partition watermark scanning (`pnpm dlq list`), unread backlog tracking, payload inspection (`pnpm dlq inspect`), and guarded replaying (`pnpm dlq replay`) with automatic loop-prevention diversion to `*.dlq.parked` when replay counts exceed threshold.
     - **Real-Time OpenSearch Indexing**: Telemetry indexer mirrors dead-letter events into `larekmart-dlq-records` for instantaneous full-text error message search, stack trace diagnostics, and consumer group filtering.
     - **Admin Control Center (`apps/admin/src/app/(dashboard)/kafka-dlq`)**: Production web UI with live metrics cards, searchable audit tables, JSON diff payload viewer, and in-flight payload editing & replay.
     - **Gateway API Routes (`/api/v1/admin/dlq/*`)**: Authenticated Fastify proxy endpoints protected by Clerk RBAC.
8. **PostgreSQL Connection Isolation & PgBouncer Pooling (Port 6432)**:
   - Multiplexes up to 1,000 incoming client connections into dedicated physical pools (`pool_mode = transaction`).
   - Guaranteed pool quotas prevent non-critical background traffic from starving Tier-1 commerce databases (`product_db`, `inventory_db`, `catalog_db`, `pricing_db`, `payout_db`, `fraud_db`).
   - Prisma, Drizzle, and AsyncPG (with `prepared_statement_cache_size=0` and `statement_cache_size=0`) route runtime traffic safely through PgBouncer while migrations use direct connections on port 5432.
9. **Decoupled Telemetry Pipeline & Go Ingestion Engine (`analytic-service`)**:
   - High-throughput **Go 1.27 (Chi)** microservice consuming 80+ platform Kafka event streams across all 28 microservices with dedicated goroutines, fully decoupling Kafka message reading from database persistence to eliminate event-loop starvation and prevent Kafka heartbeat timeouts (`session.timeout.ms`).
   - Single-responsibility dual-target telemetry pipeline: streams raw, unaggregated high-velocity event frames directly into **ClickHouse** columnar storage for high-compression time-series analytics, while writing only pre-aggregated, low-velocity daily KPI summaries into **PostgreSQL** (`postgres-analytics`), eliminating write-amplification and Go heap lock contention under peak shopping bursts.
   - Lock-free atomic counters (`sync/atomic` with CAS bit casting for float64 metrics) provide `<1ms` KPI snapshot queries, backed by Redis TTL read-through caching.
   - Graceful shutdown drains in-flight channels and flushes pending micro-batches on `SIGTERM`/`SIGINT` to guarantee zero event loss.
10. **Distributed Leader Election & Sweeper Cluster Isolation (`@repo/redis`)**:
    - `DistributedLeaderElector` coordinates continuous leader ownership via lightweight Redis heartbeats (3s interval, 10s lease TTL) with automatic follower promotion upon termination.
    - Lease renewals are decoupled from synchronous application request threads, backed by defensive monotonically increasing fencing tokens verified before transactional operations to eliminate heartbeat drift race conditions.
    - Guarantees that when `order-service` scales horizontally to handle peak checkout traffic, exactly **one replica** executes background outbox sweeping, preventing duplicate Kafka message dispatches and redundant MongoDB queries.
    - Higher-order lock wrappers (`withClusterLock` and `withRedlockConsensus`) isolate checkout saga timeouts, cart expiration workers, and inventory reservation reapers.
11. **PostgreSQL Read-Replicas & Read-Your-Writes (RYW) Consistency (`@repo/catalog-db`, `@repo/redis`)**:
    - Separates operational write transactions from high-volume storefront browsing reads: `readPrisma` routes read-heavy traffic (`catalog`, `category`, `brand`, `collection`) through PgBouncer read-replica pools (`catalog_db_replica` on port 6432), while `prisma` routes Kafka projection writes to the primary writer (`catalog_db`).
    - Eliminates replication lag anomalies (<50ms WAL latency) via an atomic 500ms Read-Your-Writes lease set in Redis (`markReadYourWrites`) upon mutations, forcing edge requests from mutating clients to query `prisma` directly and bypass stale replica caches until replication catches up.
    - Adds an **LSN-aware lag guard** for traffic that outlives the 500ms lease: the gateway checkpoints each mutation's `x-db-lsn`, and `catalog-service` compares it with the standby's `pg_last_wal_replay_lsn()`. Sessions ahead of replay stay on `primary-master`; unavailable or malformed replay positions fail safe to primary; reads return to the replica automatically once replay catches up.
    - Provides seamless fallback to primary when replica URLs are omitted.
12. **MongoDB Orders Horizontal Sharding & Storage I/O Rules (`@repo/order-db`)**:
    - Distributes high-velocity order history across MongoDB cluster shards using an MD5-hashed shard key (`{ userId: "hashed" }`), eliminating monotonic insertion bottlenecks.
    - Single-shard targeted routing for customer queries (`GET /user-orders`) and compound scatter-gather mitigation indexes (`{ sellerId: 1, createdAt: -1 }`, `{ "products.sellerId": 1, createdAt: -1 }`, `{ status: 1, createdAt: -1 }`) for sub-millisecond cross-shard range scans.
13. **Chaos Engineering & In-Flight Concurrency Bulkheads (`infrastructure/chaos`, `api-gateway`)**:
    - Declarative CNCF Chaos Mesh experiments (`NetworkChaos`, `PodChaos`, `Workflow`) systematically simulate MySQL tax latency (3500ms), MongoDB network partitions, Kafka broker kills, PostgreSQL packet loss, and standby replication lag.
    - `flash-sale-chaos-workflow.yaml` runs the serial tax → MongoDB → Kafka failure pipeline, while `flash-sale-mixed-traffic.yaml` degrades the **order write/read plane** (`order-service` ↔ sharded MongoDB) and the **catalog read plane** (`catalog-service` → PostgreSQL replica) **in parallel** during the same checkout storm.
    - Mixed-traffic invariants: acknowledged checkout writes stay durable and idempotent across `{ userId: "hashed" }` shards, buyer reads carry `x-consistency-plane: primary-master` while the replica lags, anonymous bystander reads stay on the replica, and every session returns to the replica plane once replay catches up.
    - API Gateway enforces **In-Flight Concurrency Bulkheads** (clamping concurrent checkout requests from 50 to 5) and adaptive rate limiting (clamping from 30 to 5 req/min) during downstream degradation, fast-rejecting with **HTTP 503** and `Retry-After: 15` to protect database pools.
14. **Zero-Trust Perimeter Authorization & Transport Secret Decoupling**:
    - API Gateway unconditionally strips client-supplied identity and transport headers (`x-user-id`, `x-user-role`, `x-internal-secret`) before forwarding traffic downstream.
    - All 28 microservices enforce constant-time cryptographic verification (`crypto.timingSafeEqual` with SHA-256 pre-hashing) on internal transport secrets, eliminating timing-oracle attack surfaces.
    - Downstream services strictly decouple gateway transport secrets from end-user authorization: proxied user requests require explicit `userRole === "admin"` claims; internal transport secrets alone never grant administrative access on behalf of an end user.
15. **Enterprise Supply-Chain & Runtime Vulnerability Hardening**:
    - Upgraded `vendor-service` to **NestJS 11 on Fastify 5**, eliminating four high-severity middleware bypass advisories (`GHSA-r4wm-x892-vjmx`, `GHSA-wf42-42fg-fg84`, `GHSA-6v32-fjc9-9qf6`, `GHSA-9c5c-9qcx-q35q`).
    - Upgraded Hono services (`inventory-service`, `media-service`, `payment-service`, `promotion-service`) to `@hono/node-server: "^2.1.5"` to remediate request smuggling (`GHSA-rmxm-3fg6-px4f`).
    - Upgraded contract schemas to Zod `^4.6.7` and pinned patched overrides for `fast-uri: "^4.2.3"`, `postcss: "^8.5.32"`, `body-parser: "^2.4.0"`, and `@fastify/middie: "^9.3.6"`.
16. **Marketplace Commission Engine & Append-Only Double-Entry Ledger (`commission-service`, `payout-service`)**:
    - **Hierarchical Precedence & Version Auditing**: `commission-service` evaluates marketplace fees through a strict 4-tier precedence hierarchy (`Product -> Seller -> Category -> Global Platform Fallback`). Fees support fixed, percentage, and hybrid tiers with boundary clamping (`minFee <= fee <= maxFee <= itemPrice`). Rules are immutable and versioned (`commission_rule_versions`) to guarantee historical audit integrity.
    - **Balanced Double-Entry Financial Journal**: `payout-service` eliminates mutable balance anomalies by deriving seller balances strictly from append-only ledger entries (`SUM(credits) - SUM(debits)`). Every posted settlement transaction satisfies the fundamental zero-sum invariant (`SUM(debit) == SUM(credit)`) within serializable PostgreSQL transactions.
    - **Settlement Batches & Maturity Lifecycles**: Supports configurable settlement schedules (daily, weekly, bi-weekly, monthly) with dispute/fraud holds, automated maturity unlocks upon order delivery (`order.delivered`), reserve deductions, and automated compensation reversals (`commission.adjusted`, `commission.reversed`) upon customer returns.
    - **Zero Floating-Point Drift**: All financial arithmetic in both services uses `Decimal.js` fixed-point decimal arithmetic, preventing binary IEEE-754 floating-point inaccuracies across multi-currency conversions and sub-cent commission splits.
17. **Enterprise Real-Time Fraud & Abuse Prevention Engine (`fraud-service`)**:
    - **Multi-Workflow Risk Assessment**: Evaluates incoming transaction payloads synchronously across 6 business workflows (`PAYMENT`, `ORDER`, `ACCOUNT`, `PROMOTION`, `PAYOUT`, `SELLER`) returning `ALLOW`, `REVIEW`, or `BLOCK` decisions within strict sub-50ms latency budgets.
    - **Redis Sliding-Window Velocity Defense**: Tracks card testing bursts, coupon redemption spam, and rapid checkout velocities using atomic Redis sliding windows and IP/device fingerprint rate limiters.
    - **Machine Learning & Heuristics Fusion**: Integrates configurable, explainable rules with scikit-learn anomaly scoring, computing structured risk scores (0-100) and discrete risk signals.
    - **Analyst Investigation Case Management & Event Orchestration**: Provides `/admin/fraud/cases` workflow with automated case assignment, analyst decision overrides (`APPROVE`, `BLOCK`, `DISMISS`), and real-time Kafka event broadcasts (`fraud.risk.detected`, `fraud.case.created`, `fraud.case.resolved`) that trigger order quarantining, escrow freezes, and payout holds.
18. **Omnichannel Customer Support & SLA Resolution Engine (`support-service`)**:
    - **Multi-Role Ticket Intake**: Supports customer, seller, and administrator ticket submissions linked directly to orders, payments, returns, and sellers.
    - **Automated SLA Policies & Escalations**: Dynamic first-response and resolution deadline calculation per category and priority tier (`TIER_1` to `ESCALATIONS`) with SLA breach warnings and automated priority escalations.
    - **Role-Based Message Isolation & Media Attachments**: Encrypted and redacted staff-only internal notes (`isInternalNote: true`) combined with public conversation threads and rich media/screenshot attachments.
    - **Live Agent Queues & Workload Analytics**: Agent queue assignment, resolution velocity tracking, and real-time WebSocket event streaming via Socket.IO synchronized horizontally across replicas via a Redis Pub/Sub backplane.
19. **Real-Time Buyer-to-Seller & Live Support Chat Engine (`chat-service`)**:
    - **Bi-Directional Transport & WebSocket Clustering**: Fastify 5 + Socket.IO microservice running on port `8026` with `@socket.io/redis-adapter` over Redis Pub/Sub for zero-loss horizontal multi-pod fanout. Isolated rooms (`conv:{id}`) support live typing indicators, hybrid room-scoped presence tracking, and delivery acknowledgments without inter-pod memory leakage or $O(N^2)$ socket broadcast fanout.
    - **Relational Chat Persistence & Participant Isolation (Drizzle ORM + PostgreSQL)**: Durable PostgreSQL storage via Drizzle ORM (`chat_db`) across 6 relational tables (`conversations`, `conversation_participants`, `messages`, `message_receipts`, `message_attachments`, `conversation_blocks`). Enforces strict tenant and participant isolation (403 Forbidden for non-participants; verified `ADMIN` oversight).
    - **Asynchronous Event-Driven Pipeline (Apache Kafka)**: Publishes typed domain events (`chat.conversation.created`, `chat.message.created`, `chat.message.reported`) via `@repo/kafka`. Offline message notifications are consumed by `notification-service`; report abuse events trigger Redis sliding-window velocity checks in `fraud-service` and automatically generate high-priority arbitration tickets in `support-service`.
    - **Communications Trust, Moderation & Zero-Trust Hardening**: Bi-directional participant blocking with instant messaging prohibition, message abuse reporting with category classification (`SPAM`, `HARASSMENT`, `SCAM_OR_FRAUD`), prevention of self-reporting and phantom solo rooms, and constant-time `safeTimingCompare` internal gateway secret verification. Staff intervention auto-registers administrators as active audit-trail participants.
20. **Automated Synthetic Canary & E2E Health Prober (`@repo/monitoring`, `api-gateway`, `admin`)**:
    - **Continuous Multi-Scenario Probing**: Automated daemon running fast read probes every 60s (storefront home aggregation, OpenSearch autocomplete, edge inventory cache) and transactional checkout probes every 180s (stock check $\rightarrow$ fast-path reservation $\rightarrow$ draft order $\rightarrow$ mock pay $\rightarrow$ auto-cleanup compensation).
    - **Zero-Impact Synthetic Isolation**: Dedicated canary identifiers (`CANARY_USER_ID = "usr_synthetic_canary_daemon"`, `CANARY_SKU_ID = 99901`) and `x-synthetic-probe: true` header tagging. Downstream side-effects are completely dropped: `email-service` suppresses confirmation emails, `analytic-service` skips revenue/GMV recording, `fraud-service` bypasses velocity/anomaly scoring, and `payout-service` skips seller ledger accruals.
    - **Zero-Trust Perimeter Sanitization**: API Gateway automatically strips `x-synthetic-probe` from unauthenticated or non-admin external requests, preventing attackers from injecting the flag to evade fraud monitoring or revenue tracking.
    - **Prometheus SLA Alerting & Admin Waterfall UI**: Exposes Prometheus gauges (`canary_probe_consecutive_failures`, `canary_probe_sla_percentage`, `canary_probe_duration_seconds`) with automated Alertmanager rules firing Critical P1 alerts upon $\ge 2$ consecutive checkout failures. Visualized in the Admin Dashboard at `/system-health` with rolling SLA uptime cards, interactive waterfall latency breakdowns per HTTP step, and on-demand trigger buttons.
21. **Storefront Progressive Web App (PWA) & Offline Resilience (`apps/client`)**:
    - **Mobile-App Native Experience**: Full W3C Web App Manifest metadata (`manifest.ts`), home screen installation, theme color integration, and background worker lifecycle.
    - **Service Worker Caching**: Custom Service Worker (`sw.js`) combining Cache-First asset retrieval for static bundles/images with Network-First navigation caching and a dedicated `/offline` graceful fallback page.
22. **Multi-Channel Push Notification Engine (`apps/notification-service`)**:
    - **Native FCM & APNS Delivery**: High-throughput Go engine utilizing the official Firebase Admin Go SDK (`firebase.google.com/go/v4`) for Android/web and HTTP/2 APNS (`github.com/sideshow/apns2`) for Apple devices, dynamically selectable via `PUSH_PROVIDER=fcm|apns|mock`.
23. **Semantic Vector Search & AI Customer Support Telemetry (`packages/opensearch`, `support-service`, `client`, `admin`)**:
    - **OpenSearch 384-Dimensional k-NN Vector Search**: HNSW cosine similarity index mappings and vector query builder alongside BM25 keyword matching for semantic product discovery.
    - **AI Customer Support Assistant & Storefront Widget**: Knowledge base intent classifier answering tracking, shipping, return, and payment queries in real-time, accompanied by a floating storefront chat widget with 1-click action triggers and ticket escalation.
    - **Admin AI Performance Dashboard (`apps/admin/src/app/(dashboard)/support/ai-performance`)**: Live deflection telemetry with auto-resolution rate KPIs, intent taxonomy distribution bars, interactive query sandbox for testing inference responses, and recent deflection audit logs.
24. **Schema Registry Contract Governance & Debezium CDC Streaming (`docker-compose.schema-registry.yml`, `docker-compose.cdc.yml`, `@repo/kafka`)**:
    - **Karapace Schema Registry (Host :8082 / Container :8081)**: Confluent-compatible Schema Registry providing strict schema governance, Avro/JSON Schema validation, and backward/full compatibility enforcement across all 28 microservices. Messages encode using Confluent Wire Format (`0x00` magic byte + 4-byte big-endian Schema ID) with transparent plain-JSON fallback.
    - **Kafka Topic Governance**: `KAFKA_AUTO_CREATE_TOPICS_ENABLE: "false"` across all 3 Kafka brokers and `KAFKA_CLUSTERS_0_TOPIC_AUTO_CREATE: "false"` in `kafka-ui`, guaranteeing that all messages route through registered topics and monitored DLQs.
    - **Debezium CDC Outbox Engine**: Real-time logical WAL replication (`pgoutput`) streaming database outbox mutations (`inventory_db`, `payout_db`) directly to Kafka topics in sub-5ms without database polling loops, with persistent volumes preserving CDC offsets across restarts.
25. **Universal Distributed Tracing & W3C TraceContext Propagation (`@repo/monitoring`)**:
    - **Automatic Span Emission**: Embedded natively into `createHttpMonitor`, `createKafkaMonitor`, and `createDatabaseMonitor`, emitting W3C-compliant OpenTelemetry spans for every incoming HTTP request (`SERVER`), Kafka message published/consumed (`PRODUCER`/`CONSUMER`), and database transaction (`CLIENT`).
    - **Standard Semantic Conventions**: Standardized attributes (`http.method`, `http.status_code`, `messaging.system`, `messaging.destination`, `db.system`, `db.operation`, `error.type`) enabling end-to-end trace waterfalls across Jaeger, Prometheus, and OpenTelemetry Collectors (:4317/:4318).
    - **Resilient Fallbacks**: Fallback to `OTEL_SERVICE_NAME` or `SERVICE_NAME` environment variables ensuring zero telemetry gaps on container startup.
26. **Tier-1 Flash-Sale PostgreSQL Datastore Isolation (`docker-compose.tier1-db.yml`)**:
    - **Physical Disk IOPS & Resource Segregation**: Splits high-velocity commerce and financial ledger databases (`inventory_db`, `pricing_db`, `payout_db`) into dedicated PostgreSQL containers with separate persistent volumes (`postgres_inventory_data`, `postgres_pricing_data`, `postgres_payout_data`), independent CPU/RAM limits, and dedicated logical WAL replication slots for Debezium CDC.
    - **PgBouncer Dynamic Pool Mapping**: Transparently multiplexes service requests through PgBouncer on port 6432 (`inventory_db -> postgres-inventory:5432`, `pricing_db -> postgres-pricing:5432`, `payout_db -> postgres-payout:5432`), ensuring zero application connection string refactoring.
    - **Zero-Downtime Dual-Mode Bridge**: Bridges standard developer workflow with high-scale production using network aliases (`postgres-inventory`, `postgres-pricing`, `postgres-payout` pointing to `postgres`), allowing seamless single-container or multi-container operations.
27. **Automated CI/CD Penetration Testing with Strix (`.github/workflows/strix-penetration-test.yml`)**:
    - **Continuous Automated Security Audits**: Executes headless Strix penetration and vulnerability scans on pull requests and manual triggers (`workflow_dispatch`), dynamically targeting modified files (`--scan-mode quick`) with full repository context.
    - **Perimeter Defense**: Scans for OWASP API Top 10 vulnerabilities, injection flaws, authentication regressions, and unintended privilege escalation vectors prior to merging.
28. **Universal Transactional Outbox Engine (`product-service`, `pricing-service`, `packages/product-db`)**:
    - **Guaranteed At-Least-Once Delivery**: Atomic Prisma and Drizzle `$transaction` writes commit domain entities (`products`, `categories`, `prices`, `priceRules`) alongside outbox events (`product_outbox`, `pricing_outbox`) in a single ACID commit, completely eliminating dual-write event loss on Kafka timeout.
    - **Distributed Background Relay Sweepers**: Background workers running on Redis cluster leader election (`product:outbox:sweeper:leader`, `pricing:outbox:sweeper:leader`) continuously sweep pending events with exponential retry backoff (up to 5 retries), partition key derivation, and automated 7-day sliding retention purge.
29. **360° Enterprise Admin Console & Real-Time Governance (`apps/admin`)**:
    - **32 Fully Dynamic Operational Modules**: Complete end-to-end administration across Executive Telemetry, Product Catalog, Read-side Projections, Multi-Warehouse Inventory, Pricing & Promotions, Orders & Payments, Carts, Logistics Dispatch, Multi-Seller Returns, KYB Vendor Verification, Seller Accounts & Storefronts, Commission Plans, Seller Payouts, Dispute Arbitration Desk, Omnichannel Support, AI Support Telemetry, Live Buyer-Seller Chat, Review Moderation, Fraud Detection, Customer Accounts, Jurisdiction Taxes, Kafka DLQ Operations, Synthetic Canary Health, Feature Flags, and Redis Cache Performance.
    - **Next.js 16 & React 19 Streaming Architecture**: Instantaneous page loads via non-blocking parallel Server Component promises streamed through granular `<Suspense fallback={<Skeleton />}>` boundaries, interactive error boundary recovery (`error.tsx`), route transition skeletons (`loading.tsx`), and branded fallback routing (`not-found.tsx`).
    - **Zero-Hydration Mismatch & Strict Perimeter Safety**: Deterministic state rendering, dev-mode cache-control headers eliminating stale Turbopack chunk evaluation, Radix forwardRef-safe composition, and strict Clerk role-based metadata access control (`sessionClaims.metadata.role === 'admin'`).
    - **Responsive Viewport Containment**: Layout boundary rules (`min-w-0 max-w-full w-full`) paired with horizontal scrolling table viewports (`overflow-x-auto min-w-full` with explicit column headers) preventing horizontal blowout across all device form factors (320px to 4K displays).
30. **Enterprise DevSecOps & Zero-Trust Cloud Architecture (`infrastructure/helm/`, `infrastructure/kubernetes/`, `scripts/devsecops-audit.sh`)**:
    - **Pod Security Standards (Restricted Profile) & Kyverno**: Hardened admission controls enforcing non-root execution (`USER node` / UID 1000), read-only root filesystems, dropping all Linux capabilities (`drop: ["ALL"]`), mandatory CPU/memory limits, and blocking unpinned `:latest` tags in production.
    - **Zero-Trust Network Microsegmentation & SSRF Defense**: Default-deny ingress/egress network policies; backend services accept traffic exclusively from `api-gateway`; outbound traffic to cloud instance metadata (`169.254.169.254/32`) is strictly blocked.
    - **Production-Ready Enterprise Helm Chart (`infrastructure/helm/larekmart/`)**: Standardized Helm release packaging with built-in PSS restricted securityContext, HPA autoscaling, Pod Disruption Budgets, and Workload Identity (AWS IRSA / GCP Workload Identity) with `automountServiceAccountToken: false`.
    - **Falco eBPF Runtime Intrusion Detection & SIEM**: Continuous kernel syscall monitoring detecting container interactive shells, binary directory writes, and credential tampering, integrated with Loki and Prometheus alertmanager notifications.
    - **Single-Command DevSecOps Audit Runner (`pnpm audit:devsecops`)**: End-to-end automated security verification script validating Kubernetes manifests, Helm lint, observability configurations, TypeScript compilation, and 8/8 OWASP API Security Top 10 categories.
31. **Enterprise MLOps, Continuous Training (CT) & Drift Observability (`infrastructure/mlops/`, `docker-compose.mlops.yml`, `scripts/mlops-audit.sh`)**:
    - **Experiment Tracking & Model Registry**: Local and Kubernetes MLflow Tracking Server (`ghcr.io/mlflow/mlflow:v2.19.0`) backed by PostgreSQL and MinIO S3-compatible artifact storage, persisting `joblib` artifacts with SHA-256 integrity digests.
    - **Dataset Validation & Quality Gates**: Automated schema/bound checks (`validate_training_dataset`), Fraud anomaly separation gates (`evaluate_model_quality_gate`), and Recommendation offline ranking evaluation (`Precision@K`, `Recall@K`, `NDCG@K`, `Catalog Coverage`) gating model promotion.
    - **Online Drift Detection & Serving**: Real-time Population Stability Index (PSI) feature drift detector (`GET /api/v1/admin/fraud/mlops/status`), Prometheus `mlops_health` alert rules, Grafana MLOps dashboard, batch scoring (`POST /api/v1/internal/fraud/assess/batch`), and Triton/GPU inference templates (`infrastructure/mlops/serving/triton-config.pbtxt`).
    - **Scheduled Continuous Training & Audit (`pnpm audit:mlops`)**: Kubernetes `CronJob`s (`02:00`/`03:00 UTC`), GitHub Actions CT pipeline (`.github/workflows/mlops-ct-pipeline.yml`), and single-command MLOps audit gate (`docs/MLOPS-ARCHITECTURE-AND-RUNBOOKS.md`).

For in-depth architectural specifications and diagrams, see [`docs/plans/README.md`](./plans/README.md).

---

## Monorepo Layout

```text
.
├── apps/
│   ├── admin/                # Next.js 16 admin dashboard (:3003)
│   ├── client/               # Next.js 16 customer storefront (:3002)
│   ├── seller/               # Nuxt 3 seller dashboard & merchant management (:3004)
│   ├── api-gateway/          # Fastify 5 API Gateway reverse proxy & aggregator (:8080 / :8090)
│   ├── auth-service/         # Express 5 + Clerk user management (:8003)
│   ├── order-service/        # Fastify 5 + MongoDB orders & analytics (:8001)
│   ├── payment-service/      # Hono + Stripe custom checkout & webhooks (:8002)
│   ├── product-service/      # Express 5 + Prisma catalog (:8000)
│   ├── email-service/        # Headless Kafka worker -> transactional email
│   ├── analytic-service/     # Go 1.27 (Chi) + PostgreSQL pgx.CopyFrom analytics API & Kafka worker (:8004)
│   ├── notification-service/ # Go (Chi) + PostgreSQL + Redis + WebSockets notification orchestration (:8005)
│   ├── search-service/       # Fastify + OpenSearch + Redis + Kafka search and indexing (:8006)
│   ├── inventory-service/    # Hono + PostgreSQL + Redis + Kafka inventory API (:8007)
│   ├── recommendation-service/ # Python 3.12+ (FastAPI) + pgvector + Redis + Celery recommendation engine (:8008)
│   ├── cart-service/          # Express 5 + MongoDB + Redis + Kafka cart management & pricing estimates (:8009)
│   ├── catalog-service/       # Fastify 5 + Prisma read-model catalog discovery, brands & collections (:8010)
│   ├── shipping-service/      # Koa + PostgreSQL + carrier adapters shipment lifecycle & tracking (:8011)
│   ├── user-service/          # Fastify 5 + Prisma customer profiles, addresses & preferences (:8012)
│   ├── media-service/         # Hono + S3/MinIO + Drizzle media uploads, variants & workers (:8013)
│   ├── review-service/        # Fastify 5 + PostgreSQL + Drizzle + Redis reviews, ratings, moderation & reputation (:8014)
│   ├── wishlist-service/      # Fastify 5 + PostgreSQL + Drizzle + Redis wishlists, guest migration & price/stock alerts (:8015)
│   ├── promotion-service/     # Hono 4 + PostgreSQL + Drizzle + Redis promotions, coupons, budget holds & discounts (:8016)
│   ├── tax-service/           # Fastify 5 + MySQL (tax_db :3306) + Drizzle + Redis tax rules, calculations, exemptions & quotes (:8017)
│   ├── return-service/        # Koa 2 + MySQL (return_db :3307) + Drizzle + Redis return requests, eligibility, inspection & refund coordination (:8018)
│   ├── pricing-service/       # Fastify 5 + PostgreSQL + Drizzle + Redis authoritative merchandise pricing, multi-currency conversion, tiered rules & quotes (:8019)
│   ├── vendor-service/        # NestJS 11 (Fastify 5) + PostgreSQL + Prisma + Redis vendor onboarding, KYB verification & documents (:8020)
│   ├── seller-service/        # Fastify 5 + PostgreSQL + Drizzle + Redis storefront configuration, staff, policies & performance (:8021)
│   ├── commission-service/    # Fastify 5 + PostgreSQL + Drizzle + Kafka + Decimal.js marketplace commission plans, rules & calculations (:8022)
│   ├── payout-service/        # NestJS 11 (Fastify 5) + PostgreSQL + Drizzle + Kafka + Decimal.js seller payouts, double-entry ledger & settlements (:8023)
│   ├── fraud-service/         # Python 3.12+ (FastAPI) + PostgreSQL + SQLAlchemy + Redis + Kafka + scikit-learn fraud engine (:8024)
│   ├── support-service/       # NestJS 11 (Fastify 5) + PostgreSQL + Prisma + Redis + Kafka + Socket.IO omnichannel support tickets & SLAs (:8025)
│   └── chat-service/          # Fastify 5 + PostgreSQL + Drizzle + Redis + Kafka + Socket.IO real-time buyer-seller & support chat (:8026)
├── packages/
│   ├── kafka/                # @repo/kafka    — kafkajs client wrapper + docker-compose
│   ├── redis/                # @repo/redis    — ioredis client, cache helpers, rate limiter + docker-compose
│   ├── opensearch/           # @repo/opensearch — OpenSearch client, mappings, query and indexing helpers
│   ├── types/                # @repo/types    — shared types, Zod schemas, event contracts
│   ├── monitoring/           # @repo/monitoring — structured logging, health checks, metrics & telemetry
│   ├── product-db/           # @repo/product-db — Prisma client & schema (PostgreSQL)
│   ├── inventory-db/         # @repo/inventory-db — Prisma inventory schema, reservations & ledger (PostgreSQL)
│   ├── order-db/             # @repo/order-db  — Mongoose connection & Order model (MongoDB)
│   ├── cart-db/              # @repo/cart-db   — Mongoose connection & Cart models (MongoDB)
│   ├── catalog-db/           # @repo/catalog-db — Prisma catalog read-model schema (PostgreSQL)
│   ├── shipping-db/          # @repo/shipping-db — Prisma shipments, tracking events & labels (PostgreSQL)
│   ├── user-db/              # @repo/user-db   — Prisma profiles, addresses & preferences (PostgreSQL)
│   ├── vendor-db/            # @repo/vendor-db — Prisma vendor schema, business profiles & KYB documents (PostgreSQL)
│   ├── support-db/           # @repo/support-db — Prisma support schema, tickets, messages, assignments & SLA policies (PostgreSQL)
│   ├── eslint-config/        # @repo/eslint-config — shared ESLint flat configs
│   ├── typescript-config/    # @repo/typescript-config — shared tsconfig bases
│   └── e2e/                  # @repo/e2e      — Playwright end-to-end testing suite & shared fixtures
├── docs/                     # Architecture, dependencies, conventions, testing, ADRs
├── .agents/skills/           # AI coding agent root skills
├── turbo.json                # Turborepo task pipeline
└── pnpm-workspace.yaml       # Workspace package definitions
```

---

## Applications

| Application           | Technology Stack                                                                                  | Port   | Purpose & Responsibilities                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`client`**          | Next.js 16, React 19, Tailwind v4, Zustand, Framer Motion, GSAP, Stripe, Clerk                    | `3002` | Customer storefront: catalog search/filter, persistent cart, Framer Motion drawers/modals, GSAP banners, Stripe checkout, order history.                                                                                                                                                                                                                                                 |
| **`admin`**           | Next.js 16, React 19, Tailwind v4, shadcn/ui, TanStack Table & Query, Recharts, Clerk             | `3003` | Admin dashboard: 360° enterprise operations across 32 dynamic modules: catalog & user management, real-time analytics KPIs, seller KYB verification (`/vendor-verification`), Kafka DLQ operational control (`/kafka-dlq`), synthetic canary prober (`/system-health`), AI support telemetry (`/support/ai-performance`), dispute arbitration, multi-seller returns, taxes, and pricing. |
| **`seller`**          | Nuxt 3, Vue 3.5, Tailwind v4, Nuxt UI 3, Pinia, TanStack Query & Table, Clerk, Socket.IO, ECharts | `3004` | Seller & Merchant dashboard: multi-seller onboarding, catalog & inventory management, order fulfillment, balance & payout statements, live chat, policies, staff permissions, and performance KPI charts.                                                                                                                                                                                |
| **`api-gateway`**     | Fastify 5, `@fastify/http-proxy`, Opossum, Redis, Clerk                                           | `8080` | Unified public reverse proxy, header sanitization, Clerk JWT validation, SingleFlight thundering-herd protection, In-Flight Concurrency Bulkheads (50 normal / 5 degraded), dynamic adaptive rate-limiting guardrails, edge stock availability cache, and `/api/v1/home` aggregation.                                                                                                    |
| **`product-service`** | Express 5, Prisma, PostgreSQL, Kafka                                                              | `8000` | Product and category catalog CRUD; publishes `product.created` and `product.deleted`.                                                                                                                                                                                                                                                                                                    |
| **`order-service`**   | Fastify 5, Mongoose, MongoDB, Kafka                                                               | `8001` | Multi-DB Dual-ACK Saga orchestrator, `DistributedLeaderElector` Transactional Outbox worker, saga timeout cluster locking, MongoDB horizontal hashed sharding, distributed idempotency, and 6-month sales analytics.                                                                                                                                                                     |

| **`payment-service`** | Hono, Stripe SDK, Kafka | `8002` | Creates Stripe checkout sessions, verifies Stripe webhooks, mirrors catalog products to Stripe, and processes automated Saga refunds; publishes `payment.successful`. |
| **`auth-service`** | Express 5, Clerk Backend SDK, Kafka | `8003` | Admin user management proxying Clerk backend; publishes `user.created`. |
| **`email-service`** | Node.js (ESM), Nodemailer (Gmail OAuth2), Kafka | — | Headless worker consuming `user.created` (welcome) and `order.created` (order receipts). |
| **`analytic-service`** | Go 1.27 (Chi), ClickHouse, PostgreSQL (`pgx/v5`), Redis, Kafka, Prometheus | `8004` | Decoupled multithreaded Kafka ingestion, ClickHouse columnar OLAP time-series streaming, pre-aggregated PostgreSQL KPI summaries, lock-free atomic counters, and REST analytics. |
| **`notification-service`** | Go 1.27 (Chi), PostgreSQL, Redis, WebSockets, Kafka, OpenTelemetry | `8005` | Multi-channel notification orchestration (Email, SMS, Push, In-App), worker pools, Redis deduplication, and real-time WebSocket hub. |
| **`search-service`** | Fastify 5, OpenSearch, Redis, Kafka, Clerk | `8006` | Product search, autocomplete, faceting, rate limiting, Kafka-driven indexing, and zero-downtime reindexing. |
| **`inventory-service`** | Hono 4, Prisma, PostgreSQL, Redis, Kafka, Clerk | `8007` | Stock availability, High-Velocity Redis Stock Gatekeeper (Lua decrement), centralized stock counters, reservations, and inventory events. |
| **`recommendation-service`** | Python 3.12+ (FastAPI), SQLAlchemy async, PostgreSQL, pgvector, Redis, Celery, Kafka | `8008` | Hybrid candidate generation (collaborative & content filtering, embeddings, trending velocity), interactive tester, and behavioral telemetry. |
| **`cart-service`** | Express 5, Mongoose, MongoDB, Redis, Kafka, Clerk | `8009` | Authoritative cart persistence, zero-hop Redis stock validation, guest-to-user merge, coupon management, and TTL expiration worker. |
| **`catalog-service`** | Fastify 5, Prisma, PostgreSQL, Redis, Kafka, Clerk | `8010` | Read-optimized product discovery: categories, brands, collections, and storefront listing projections with PostgreSQL read-replica connection routing (`readPrisma` via PgBouncer port 6432) and 500ms Read-Your-Writes consistency leases (`markReadYourWrites`) bypassing lagging replicas. |

| **`shipping-service`** | Koa (Node.js), Prisma, PostgreSQL, Redis, Kafka, Clerk | `8011` | Shipment lifecycle, rate quotes, carrier adapters (TCS/Leopards/DHL/FedEx), tracking, and labels. |
| **`user-service`** | Fastify 5, Prisma, PostgreSQL, Redis, Kafka, Clerk | `8012` | Customer profiles, saved addresses, preferences, account-domain events, and zero-trust perimeter authorization (`shouldBeInternalOrAdmin`). |
| **`media-service`** | Hono 4, Drizzle, PostgreSQL, S3/MinIO, Redis, Kafka, Clerk, Sharp | `8013` | Presigned direct uploads, media metadata, image variants, lifecycle events, and processing/cleanup workers. |
| **`review-service`** | Fastify 5, Drizzle, PostgreSQL, Redis, Kafka, Clerk | `8014` | Customer reviews, ratings, verified purchase gating, moderation queue, helpful voting, seller replies, and rating summary projections. |
| **`wishlist-service`** | Fastify 5, Drizzle, PostgreSQL, Redis, Kafka, Clerk | `8015` | Customer wishlists, multiple lists, guest-to-user migration, unguessable sharing tokens, price-drop and restock notification alerts. |
| **`promotion-service`** | Hono 4, Drizzle, PostgreSQL, Redis, Kafka, Clerk | `8016` | Centralized promotions, campaigns, coupons, discount eligibility, budgets, checkout reservations, and redemptions. |
| **`tax-service`** | Fastify 5, Drizzle, MySQL, Redis, Kafka, Clerk | `8017` | Jurisdiction-aware tax calculations, versioned tax rules, customer exemptions, checkout quotes, auditable snapshots, provider adapters, and zero-trust perimeter authorization (`requireAdminOrInternal`). |
| **`return-service`** | Koa 2, Drizzle, MySQL, Redis, Kafka, Clerk | `8018` | Complete return & refund lifecycle: eligibility checks, partial-quantity returns, evidence attachments, inspection dispositions, return-shipment tracking, and Stripe refund SAGA coordination. |
| **`pricing-service`** | Fastify 5, Drizzle, PostgreSQL, Redis, Kafka, Clerk, Decimal.js | `8019` | Authoritative merchandise pricing, seller price lists (B2B & B2C), multi-currency conversion, tiered volume rules, promotional discount composition, immutable quote snapshots, audit history, and zero-trust perimeter authorization (`requireAdminOrInternal`). |
| **`vendor-service`** | NestJS 11 (Fastify 5), Prisma, PostgreSQL, Redis, Kafka, Clerk, Zod | `8020` | Marketplace vendor registration, legal entities, KYB verification workflows, verification documents, authorized representatives, lifecycle states, and zero-trust `ManageAdminGuard`. |
| **`seller-service`** | Fastify 5, Drizzle, PostgreSQL, Redis, Kafka, Clerk, Zod | `8021` | Marketplace storefront configuration, custom slugs & branding, seller staff & permissions, marketplace operational settings, policies, performance snapshots & seller events. |
| **`commission-service`** | Fastify 5, Drizzle, PostgreSQL, Redis, Kafka, Decimal.js, Zod | `8022` | Marketplace commission plans, rule versioning, percentage & fixed fees, min/max limits, order item fee calculations, and settlement quote breakdowns. |
| **`payout-service`** | NestJS 11 (Fastify 5), Drizzle, PostgreSQL, Redis, Kafka, Decimal.js, Zod | `8023` | Seller payouts, balanced append-only double-entry ledger with O(1) materialized account balances, settlement batches, maturity holds, reserve holds & provider reconciliation. |
| **`fraud-service`** | Python 3.12+ (FastAPI), SQLAlchemy, PostgreSQL, Redis, Kafka, scikit-learn | `8024` | Real-time risk assessment, velocity abuse detection, scikit-learn anomaly scoring, promotion abuse, and concurrent bounded stream ingestion (asyncio.gather + Semaphore). |
| **`support-service`** | NestJS 11 (Fastify 5), Prisma, PostgreSQL, Redis, Kafka, Socket.IO, Zod | `8025` | Omnichannel customer & seller support tickets, categories, SLA policies, escalations, agent queues, workload analytics & real-time Socket.IO with Redis Pub/Sub backplane. |
| **`chat-service`** | Fastify 5, Drizzle, PostgreSQL, Redis, Kafka, Socket.IO, Zod | `8026` | Real-time buyer-seller messaging, live customer support conversations, Socket.IO Redis adapter cluster, hybrid room-scoped presence broadcasts, read receipts & moderation. |

---

## Shared Packages

| Package                  | Purpose & Exports                                                                                                                                                                                                                                                                                                                                                                                                                      | Primary Consumers                                                       |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **`@repo/kafka`**        | Kafka client wrapper, Dead-Letter Queue (DLQ), poison-pill fast-failing, exponential backoff retries, and local 3-broker compose.                                                                                                                                                                                                                                                                                                      | All backend services                                                    |
| **`@repo/types`**        | Central contract package: API domain types, Kafka payload interfaces, and shared Zod form schemas.                                                                                                                                                                                                                                                                                                                                     | All applications & packages                                             |
| **`@repo/monitoring`**   | Framework-agnostic structured logging, health checks, metrics, OpenTelemetry distributed tracing, W3C trace context propagation, and performance telemetry.                                                                                                                                                                                                                                                                            | All applications & packages                                             |
| **`@repo/redis`**        | Redis client factory, `DistributedLeaderElector` consensus with monotonic fencing tokens & decoupled heartbeat renewal, `withClusterLock` & `withRedlockConsensus` wrappers, Read-Your-Writes consistency helpers (`markReadYourWrites`, `isReadYourWritesActive`), distributed mutation idempotency primitives, CRC16 slot pinning with strict `{tenant_id:warehouse_id}` bracket validation, typed cache helpers, and rate limiters. | Product, order, search, analytic, inventory, catalog, and cart services |
| **`@repo/opensearch`**   | OpenSearch client factory, product mappings, query builders, indexing, search, and reindex helpers.                                                                                                                                                                                                                                                                                                                                    | Product and search services                                             |
| **`@repo/product-db`**   | PostgreSQL catalog persistence via Prisma schema and generated `prisma` client singleton with PgBouncer `directUrl`.                                                                                                                                                                                                                                                                                                                   | `product-service`, `@repo/types` (type-only)                            |
| **`@repo/inventory-db`** | PostgreSQL inventory persistence via Prisma, atomic reservations, movement ledger, and PgBouncer `directUrl`.                                                                                                                                                                                                                                                                                                                          | `inventory-service`                                                     |
| **`@repo/order-db`**     | MongoDB persistence via Mongoose `Order` (hashed sharding key `{ userId: "hashed" }` + scatter-gather mitigation indexes) and `OutboxEvent` (transactional outbox with 7-day TTL).                                                                                                                                                                                                                                                     | `order-service`, `@repo/types` (type-only)                              |
| **`@repo/cart-db`**      | MongoDB persistence via Mongoose `Cart` and `ProcessedEvent` models and connection helper.                                                                                                                                                                                                                                                                                                                                             | `cart-service`, `@repo/types` (type-only)                               |
| **`@repo/catalog-db`**   | PostgreSQL catalog read-model persistence via Prisma schema with dual client exports (`readPrisma` for read-replicas & `prisma` for primary writes).                                                                                                                                                                                                                                                                                   | `catalog-service`                                                       |

| **`@repo/shipping-db`** | PostgreSQL shipping persistence via Prisma: shipments, packages, tracking events, labels. | `shipping-service` |
| **`@repo/user-db`** | PostgreSQL user-domain persistence via Prisma: profiles, addresses, preferences, settings. | `user-service` |
| **`@repo/vendor-db`** | PostgreSQL vendor-domain persistence via Prisma: legal entities, business profiles, KYB documents & history. | `vendor-service` |
| **`@repo/support-db`** | PostgreSQL support-domain persistence via Prisma: tickets, messages, assignments, SLA policies & history. | `support-service` |
| **`@repo/eslint-config`** | Shared ESLint flat configurations (`base`, `next-js`, `react-internal`). | `admin`, `client` |
| **`@repo/typescript-config`** | Shared strict TypeScript compiler configurations (`base.json`, `nextjs.json`, `react-library.json`). | All 47 workspaces |
| **`@repo/e2e`** | Cross-browser Playwright end-to-end testing suite: checkout flows, cart persistence, product search, and seller order views. | `client`, `admin`, `seller`, CI |

---

## Technology Stack

- **Runtime & Language**: Node.js ≥ 18, TypeScript 5.9 (Strict mode enabled across all packages), ESM (`"type": "module"`)
- **Monorepo Tooling**: pnpm 9 workspaces, Turborepo 2
- **Frontend Frameworks**: Next.js 16 & 15 (App Router, Turbopack, React Server Components), Nuxt 3 (SSR + Nitro), Vue 3.5, React 19
- **UI & Design System**: Tailwind CSS v4, Nuxt UI 3, Reka UI, shadcn/ui, Radix UI primitives, Lucide React, Apache ECharts, GSAP 3, Recharts
- **State Management & Forms**: Zustand (persisted), Pinia, TanStack React/Vue Query v5, TanStack Table v8, VeeValidate 4, React Hook Form + Zod
- **Backend & Gateway Frameworks**: Fastify 5 (`@fastify/http-proxy`, `@fastify/helmet`, Opossum circuit breaker with graceful degradation for non-critical paths), NestJS 11 (Fastify 5), Express 5, Hono 4 (`@hono/node-server` 2.x), Koa, Go 1.27 (Chi), Python 3.12+ (FastAPI), Socket.IO (with `@socket.io/redis-adapter` for horizontal multi-pod WebSocket clustering)
- **Databases & Persistence**: PostgreSQL (via Prisma ORM, Drizzle ORM & pg, including `chat_db`), MongoDB (via Mongoose), MySQL 8.0 (physically isolated instances: `tax_db` on port 3306 and `return_db` on port 3307 via Drizzle ORM)
- **Message Broker & Event Mesh**: Apache Kafka (KafkaJS, 3-broker KRaft cluster with quorum voting, min ISR 2, and Kafka UI), Karapace Schema Registry (host :8082 / container :8081, Confluent wire-format JSON/Avro contract evolution), and Debezium Server (Real-Time CDC Outbox Event Router streaming PostgreSQL WAL to Kafka sub-5ms)
- **Authentication**: Clerk (`@clerk/nextjs`, `@clerk/vue`, `@clerk/express`, `@clerk/fastify`, `@hono/clerk-auth`)
- **Payments**: Stripe (Custom Checkout Element + Webhooks)
- **Observability & Distributed Tracing**: OpenTelemetry Collector, Grafana Tempo 2.6.1 (distributed tracing & saga spans), Prometheus (metrics), Grafana Loki (logs with automated trace linking), and Grafana SRE dashboards

---

## Development Workflow

### 1. Prerequisites

- **Node.js**: ≥ 18
- **pnpm**: 9.0.0 (`corepack enable && corepack prepare pnpm@9.0.0 --activate`)
- **Docker**: For running the local Kafka cluster, databases, and Redis
- **Redis**: Local or containerized on port `6379` (cache for product, order, search, analytic, and support services, plus Redis Pub/Sub adapter for `chat-service` Socket.IO cluster)
- **OpenSearch**: Local or containerized on port `9200` (search index owned by search-service)
- **PostgreSQL**: Local or containerized on port `5432` (with PgBouncer connection pooling on port `6432`, and optional Tier-1 split containers for `inventory_db` on `5434`, `pricing_db` on `5435`, and `payout_db` on `5436`)
- **Schema Registry**: Karapace Confluent-compatible Schema Registry on host port `8082` (container port `8081`)
- **MongoDB**: Local or containerized on port `27017`
- **MySQL**: Local or containerized instances: port `3306` for `tax_db` (tax compliance & snapshots owned by `tax-service`); port `3307` for `return_db` (isolated return requests, RMA tracking, inspections & refunds owned by `return-service`)

### 2. Installation & Setup

```bash
# ==============================================================================
# Option A: Full Docker Compose Environment (Recommended)
# ==============================================================================
# Spins up backing databases (Postgres with pgvector, isolated postgres-analytics, ClickHouse columnar OLAP,
# MongoDB replica set, isolated MySQL instances for tax_db & return_db, Redis cache & redis-state,
# PgBouncer connection pooling, 3-broker Kafka KRaft cluster, OpenSearch), Kafka UI, all 28 backend services,
# and all three frontends (Storefront, Admin, Seller):
docker compose up -d --build

# View logs:
docker compose logs -f

# Stop environment (preserving data volumes):
docker compose down

# ==============================================================================
# Option A1: Hot-Reload Dev Overlay (bind-mounted sources)
# ==============================================================================
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d

# ==============================================================================
# Option A2: Immutable Staging Overlay (pull images, no build)
# ==============================================================================
docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d --no-build

# ==============================================================================
# Option B: High-Throughput Flash-Sale Topology (Tier-1 Split Databases & CDC)
# ==============================================================================
# Spins up dedicated physical PostgreSQL containers for inventory_db (:5434),
# pricing_db (:5435), and payout_db (:5436) alongside Debezium CDC and Karapace Schema Registry:
docker compose \
  -f docker-compose.yml \
  -f docker-compose.tier1-db.yml \
  -f docker-compose.cdc.yml \
  -f docker-compose.schema-registry.yml \
  up -d --build

# ==============================================================================
# Option C: Local Monorepo Dev (Backing Infrastructure in Docker)
# ==============================================================================
# 1. Automated monorepo setup (dependencies, .env files, AI skills sync)
pnpm run setup

# 2. Start backing infrastructure in Docker (PostgreSQL + Tier-1 isolated Postgres instances, PgBouncer, ClickHouse, postgres-analytics, MongoDB, Mongo-Express, MySQL tax_db, MySQL return_db, Redis, redis-state, 3-broker KRaft Kafka, OpenSearch, Kafka UI)
docker compose up -d postgres postgres-inventory postgres-pricing postgres-payout pgbouncer postgres-analytics clickhouse mongo mongo-express mysql mysql-returns redis redis-state kafka kafka-broker-2 kafka-broker-3 opensearch kafka-ui

# 3. Generate Prisma Clients & apply database migrations
pnpm --filter @repo/product-db db:generate
pnpm --filter @repo/inventory-db db:generate
pnpm --filter @repo/catalog-db db:generate
pnpm --filter @repo/shipping-db db:generate
pnpm --filter @repo/user-db db:generate
pnpm --filter media-service db:migrate
pnpm --filter review-service db:migrate
pnpm --filter wishlist-service db:migrate
pnpm --filter promotion-service db:migrate
pnpm --filter tax-service db:migrate
pnpm --filter return-service db:migrate
pnpm --filter pricing-service db:migrate
pnpm --filter seller-service db:migrate
pnpm --filter commission-service db:migrate
pnpm --filter payout-service db:migrate
pnpm --filter @repo/vendor-db db:generate
pnpm --filter @repo/vendor-db db:migrate
pnpm --filter @repo/support-db db:generate
pnpm --filter @repo/support-db db:migrate
pnpm --filter chat-service db:migrate
(cd apps/fraud-service && uv run alembic upgrade head)

# 4. Start all workspaces concurrently in development mode
pnpm dev
```

### 3. Core Commands

| Task                | Command                                                     | Description                                                                          |
| ------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Development**     | `pnpm dev`                                                  | Run all applications and services concurrently via Turborepo                         |
| **Scoped Dev**      | `pnpm --filter <workspace> dev`                             | Run a specific application or service (e.g. `notification-service`)                  |
| **Redis Docker**    | `docker compose -f packages/redis/docker-compose.yml up -d` | Run local Redis for the service caches and rate limiting                             |
| **Kafka DLQ CLI**   | `pnpm dlq list` / `pnpm dlq inspect`                        | Inspect dead letters, error stack traces, and execute guarded replays                |
| **Init Topics**     | `pnpm kafka:init-topics`                                    | Provision all 186 topics on the 3-broker KRaft Kafka cluster                         |
| **Type Check**      | `pnpm check-types`                                          | Run strict TypeScript type checks across all workspaces                              |
| **Test Suites**     | `pnpm test`                                                 | Run unit and integration test suites across 31 workspaces (Node, Go, Python)         |
| **Lint**            | `pnpm lint`                                                 | Run ESLint flat checks on `admin` and `client`                                       |
| **Format**          | `pnpm format`                                               | Run Prettier across all TypeScript, TSX, and Markdown files                          |
| **Format Check**    | `pnpm format:check`                                         | Verify Prettier formatting compliance across the codebase                            |
| **Build**           | `pnpm build`                                                | Run configured builds for the Next.js apps, Node services, packages, and Go service  |
| **Prisma Generate** | `pnpm --filter @repo/product-db db:generate`                | Regenerate Prisma client                                                             |
| **Prisma Migrate**  | `pnpm --filter @repo/product-db db:migrate`                 | Create and apply development migrations                                              |
| **Observability**   | `pnpm monitoring:up` / `pnpm monitoring:down`               | Spin up Grafana Tempo, OpenTelemetry Collector, Prometheus, Loki, and SRE dashboards |
| **Sync Skills**     | `pnpm run skills:sync`                                      | Synchronize `.agents/skills/` to `.cursor/`, `.claude/`, `.gemini/`, and `.github/`  |

### 4. Running Kubernetes Staging & Development Environments

The repository includes declarative Kustomize overlays in `infrastructure/kubernetes/overlays/` (`development`, `staging`, `production`). Applying these overlays requires an active Kubernetes cluster context configured in `~/.kube/config`.

#### A. Local Cluster Setup with Minikube (Recommended)

```bash
# 1. Start a local cluster using the Docker driver
minikube start --driver=docker

# 2. Enable the NGINX Ingress controller addon
minikube addons enable ingress

# 3. Verify the cluster is active
kubectl cluster-info
```

#### B. Local Cluster Setup with Docker Desktop

1. Open **Docker Desktop Settings** → **Kubernetes**.
2. Check **"Enable Kubernetes"** and click **Apply & Restart**.
3. Verify your context:
   ```bash
   kubectl config use-context docker-desktop
   kubectl cluster-info
   ```

#### C. Remote Cloud Cluster (EKS / GKE / AKS)

Configure your local kubeconfig to point to your cloud staging or dev cluster:

```bash
# AWS EKS:
aws eks update-kubeconfig --name larekmart-staging --region <region>

# Google Cloud GKE:
gcloud container clusters get-credentials larekmart-staging --zone <zone>
```

#### D. Deploying Overlays & Verifying Ingress Traffic

```bash
# Deploy staging overlay:
pnpm run k8s:staging

# Deploy development overlay:
pnpm run k8s:dev

# Validate manifests offline without an active cluster:
pnpm run k8s:validate

# Verify deployment rollout & pods:
kubectl get pods,svc,ingress -n larekmart-staging

# Run the 20-point staging ingress & route verification suite:
bun run test:staging:traffic

# Or point the traffic suite to a custom/remote host:
bash scripts/verify-staging-traffic.sh https://staging.larekmart.com
```

#### E. Chaos Engineering & Mixed-Traffic Routing Drills

```bash
# Validate every Chaos Mesh manifest offline (no cluster required)
kubectl kustomize infrastructure/chaos/

# Serial flash-sale failure pipeline (tax latency -> Mongo partition -> Kafka kill)
kubectl apply -f infrastructure/chaos/flash-sale-chaos-workflow.yaml
kubectl get workflows.chaos-mesh.org -n larekmart -w

# Parallel mixed-traffic drill: order routing + catalog read routing under checkout load
kubectl apply -f infrastructure/chaos/flash-sale-mixed-traffic.yaml
kubectl get workflows.chaos-mesh.org -n larekmart flash-sale-mixed-traffic -w
kubectl get networkchaos -n larekmart -l larekmart.io/traffic-profile=flash-sale-mixed

# Local read-routing companion (real Redis + PostgreSQL, no cluster required)
pnpm --filter catalog-service test
```

See [`infrastructure/chaos/README.md`](../infrastructure/chaos/README.md) for the checkout/bystander traffic profile and the per-plane pass/fail invariants.

For complete ingress routing architecture, network policies, and horizontal autoscaling details, see [`infrastructure/kubernetes/README.md`](../infrastructure/kubernetes/README.md).

---

## AI-Assisted Development System

Larekmart includes a comprehensive, hierarchical AI coding-agent operating system designed for tools like Antigravity, Claude Code, GitHub Copilot, and Cursor.

```text
Root Rules (AGENTS.md)
    ↓
Global Skills (.agents/skills/*)
    ↓
Workspace Rules (apps/*/AGENTS.md, packages/*/AGENTS.md)
    ↓
Workspace Skills (<workspace>/.agents/skills/*)
```

- **Root Instructions**: [`AGENTS.md`](./AGENTS.md) defines monorepo golden rules, the 3-stage agent lifecycle (_Before_, _While_, _After Making Changes_), and repository boundaries.
- **Global Skills (`.agents/skills/`)**:
  - `root-architecture`: Monorepo architecture map and service topology.
  - `coding-standards`: TypeScript strict conventions, ESM rules, and error response standards.
  - `debugging`: Playbooks for Kafka topic inspection, Clerk authentication, database connectivity, and SSR hydration.
  - `monorepo-development`: Workflows for pnpm workspaces, dependency management, and Turborepo pipelines.
  - `security`: Zero Trust perimeter, constant-time cryptography, token signature verification, and Stripe webhook validation.
  - `testing`: Monorepo verification guidelines, Go race test coverage, Python pytest, and standalone tsx test suites.
  - `code-review`: Checklist for boundary validation, event contracts, zero-trust perimeter checks, and quality verification.
  - `documentation`: Scoped documentation rules and ADR maintenance.
  - `feature-lifecycle`: 360° Feature Delivery Standard and 6-Pillar vertical execution playbook.
  - `docker-devops`: Docker, Compose, Kubernetes, CI/CD, and production operations.
  - `security-audit`: Vulnerability review workflow for codebases, APIs, and services.
  - `monitoring`: Telemetry, structured logging, health checks, and metrics via `@repo/monitoring`.
- **Workspace-specific rules & skills**: Each app and package has a scoped `AGENTS.md`. Specialized workspace skills live in `<workspace>/.agents/skills/` (e.g. `tax-engine` in `apps/tax-service`, `review-lifecycle` in `apps/review-service`). Canonical root skills are mirrored across `.cursor/`, `.claude/`, `.gemini/`, and `.github/` via `pnpm run skills:sync`.

### 🛡️ Mandatory Feature Service Delivery Standard (The 6 Pillars)

Whenever developing, expanding, or integrating any feature service in Larekmart (e.g. `support-service`, `fraud-service`, `payout-service`, `commission-service`, etc.), developers and AI coding agents MUST strictly execute all 6 pillars before work is considered complete:

1. **Pillar 1 — Front-End Delivery (`apps/admin/*`, `apps/client/*`, `apps/seller/*`)**: Complete UI coverage across all three applications: Customer Storefront (`apps/client`), Admin Operations Dashboard (`apps/admin`), and Seller & Merchant Dashboard (`apps/seller`) with typed client services, responsive layouts, action dialogs, and design-system compliance.
2. **Pillar 2 — Cross-Service & Gateway Integration (`apps/*` all services)**: Wire reverse proxying, rate-limiting, and circuit breakers in `api-gateway`; establish asynchronous Kafka event streams with transactional outbox and DLQ isolation; connect domain relationships without cross-service HTTP calls.
3. **Pillar 3 — Documentation, Skills, Manifests & Configuration Updates (`*.md`, skills, `*.yml`)**: Update architecture docs (`docs/API.md`, `docs/ARCHITECTURE.md`, `docs/EVENT-DRIVEN-ARCHITECTURE.md`), deployment manifests (`docker-compose.yml`, Kubernetes Kustomize, Prometheus, GitHub workflows), and agent skills across all mirror folders.
4. **Pillar 4 — Deep Project Analysis & Comprehensive Testing (Unit & Integration)**: Conduct deep architectural analysis before and after changes; write comprehensive tsx/jest unit and integration test suites; enforce 100% test pass rate with zero TypeScript compile errors.
5. **Pillar 5 — Security Audit & Zero-Trust Hardening**: Remediate OWASP API Top 10 vulnerabilities; strip untrusted headers at the gateway; verify identity via verified Clerk Bearer tokens; enforce constant-time secret comparison (`crypto.timingSafeEqual`); prevent user-to-admin privilege escalation; redact internal notes and private data.
6. **Pillar 6 — Global README.md & Root Architecture Sync**: Keep `README.md` system topology, port mappings, and service documentation synchronized with all codebase changes.

---

## Documentation Index

| Document                                                                                                                | Purpose & Scope                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| [`docs/BRD.md`](./BRD.md)                                                                                               | Business Requirement Document: goals, ROI, conversion KPIs, financial compliance                                                            |
| [`docs/PRD.md`](./PRD.md)                                                                                               | Product Requirement Document: user personas, journeys, accessibility, MVP roadmap                                                           |
| [`docs/FRD.md`](./FRD.md)                                                                                               | Functional Requirement Document: API specs, state machines, Kafka event contracts                                                           |
| [`docs/TRD.md`](./TRD.md)                                                                                               | Technical Requirement Document: topology, port matrix, SLAs, strict TS standards                                                            |
| [`docs/MRD.md`](./MRD.md)                                                                                               | Model Requirement Document: DB schemas (Postgres, Mongo), @repo/types, ML models                                                            |
| [`docs/DATA-STRATEGY.md`](./DATA-STRATEGY.md)                                                                           | Data Strategy Document: polyglot governance, event consistency, PII protection                                                              |
| [`docs/AI-EVALUATION-FRAMEWORK.md`](./AI-EVALUATION-FRAMEWORK.md)                                                       | AI Evaluation Framework: agent scoring rubrics, benchmark suites, verification steps                                                        |
| [`docs/AI-ENGINEERING-STANDARDS.md`](./AI-ENGINEERING-STANDARDS.md)                                                     | AI Engineering Standards: Advanced AI Systems Architect, 5-phase workflow, 10-section response format, responsible AI & DoD                 |
| [`docs/DEVOPS-SQA-STANDARDS.md`](./DEVOPS-SQA-STANDARDS.md)                                                             | DevOps & SQA Standards: 23-step DevOps workflow & report, 15-pillar SQA blueprint, QA Assessment Report                                     |
| [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md)                                                                             | High-level system architecture, service responsibilities, and request flows                                                                 |
| [`docs/API.md`](./API.md)                                                                                               | Comprehensive API endpoint registry across all backend services                                                                             |
| [`docs/EVENT-DRIVEN-ARCHITECTURE.md`](./EVENT-DRIVEN-ARCHITECTURE.md)                                                   | Kafka topic registry, payload contracts, and event schemas                                                                                  |
| [`docs/DEPENDENCIES.md`](./DEPENDENCIES.md)                                                                             | Dependency graph, boundaries, and import constraints                                                                                        |
| [`docs/DEVELOPMENT.md`](./DEVELOPMENT.md)                                                                               | Local development setup, port registry, and environment variables matrix                                                                    |
| [`docs/RULES.md`](./RULES.md)                                                                                           | Monorepo engineering rules, dependency boundaries, event envelopes, and security gates                                                      |
| [`docs/DESIGN.md`](./DESIGN.md)                                                                                         | UI/UX design system, design tokens, responsive breakpoints, component specs & motion                                                        |
| [`docs/CONVENTIONS.md`](./CONVENTIONS.md)                                                                               | Coding style, naming patterns, and design principles                                                                                        |
| [`docs/SECURITY.md`](./SECURITY.md)                                                                                     | Security policies, Clerk authorization, and Stripe webhook verification                                                                     |
| [`docs/SECURITY-AUDIT-REPORT.md`](./SECURITY-AUDIT-REPORT.md)                                                           | Comprehensive Security Audit Report: vulnerability analysis & remediation plan                                                              |
| [`docs/DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md`](./DEVSECOPS-ARCHITECTURE-AND-COMPLIANCE.md)                           | Enterprise DevSecOps architecture, Zero-Trust threat model, Falco SIEM, Helm charts, and SOC 2 / ISO 27001 compliance matrix                |
| [`docs/TESTING.md`](./TESTING.md)                                                                                       | Testing strategy, verification commands, and automated test setup                                                                           |
| [`docs/CONTRIBUTING.md`](./CONTRIBUTING.md)                                                                             | Contribution standards, git workflow, and definition of done                                                                                |
| [`docs/adr/README.md`](./adr/README.md)                                                                                 | Architecture Decision Records (ADRs)                                                                                                        |
| [`docs/DOCKER.md`](./DOCKER.md)                                                                                         | Complete Docker operations manual, reverse-proxy ingress & network topology                                                                 |
| [`docs/ROOTPRINT.md`](./ROOTPRINT.md)                                                                                   | Rootprint, MinIO S3, and Quickwit distributed log analytics guide                                                                           |
| [`docs/comparisons/README.md`](./comparisons/README.md)                                                                 | Infrastructure decisions: DevOps stack, Ingress routers, and Observability                                                                  |
| [`docs/comparisons/DEVOPS-INFRASTRUCTURE-STACK-COMPARISON.md`](./comparisons/DEVOPS-INFRASTRUCTURE-STACK-COMPARISON.md) | Full-stack evaluation: Docker vs. K8s vs. GitHub Actions vs. Ingress                                                                        |
| [`docs/comparisons/REVERSE-PROXY-INGRESS-COMPARISON.md`](./comparisons/REVERSE-PROXY-INGRESS-COMPARISON.md)             | Reverse proxy evaluation: Caddy vs. NGINX vs. Traefik                                                                                       |
| [`docs/comparisons/OBSERVABILITY-STACK-COMPARISON.md`](./comparisons/OBSERVABILITY-STACK-COMPARISON.md)                 | Observability evaluation: Dozzle vs. Rootprint vs. CNCF Prometheus/Grafana/Loki                                                             |
| [`docs/plans/README.md`](./plans/README.md)                                                                             | High-Concurrency Daraz-Scale Architecture Plans, Multi-DB Saga, Outbox, & DLQ Index                                                         |
| [`docs/plans/chat-service-architecture.md`](./plans/chat-service-architecture.md)                                       | Real-Time Chat & Communications Engine: Socket.IO Redis adapter, Drizzle PostgreSQL schemas, and Kafka events                               |
| [`docs/plans/chat-service-implementation-plan.md`](./plans/chat-service-implementation-plan.md)                         | 6-Pillar Implementation Plan: Fastify 5 setup, gateway routes, frontend chat drawers, tests, and security audit                             |
| [`infrastructure/chaos/README.md`](../infrastructure/chaos/README.md)                                                   | Chaos Engineering Playbook: Chaos Mesh CRDs, serial & parallel mixed-traffic order/read routing drills, and automated rollback verification |
| [`infrastructure/kubernetes/README.md`](../infrastructure/kubernetes/README.md)                                         | Kubernetes Cloud Mesh Operations: Declarative Kustomize overlays, HPAs, and Pod Disruption Budgets                                          |

---

## Contributing

We welcome community contributions, bug reports, and feature proposals! Please read [`CONTRIBUTING.md`](../CONTRIBUTING.md) for local development setup, coding standards, and PR workflows.

All participants must abide by the [Code of Conduct](CODE_OF_CONDUCT.md).

---

## Hyperscale & Reliability Milestones (M1–M6)

Beyond the core microservices architecture, the platform ships the infrastructure, delivery, and evidence surfaces required for hyperscale operation:

- **Data plane & resilience (M1–M2)** — Sharded Redis stock gatekeeper, Redis cache/state split with optional Sentinel, PostgreSQL read replicas and pooled connection budgets, table partitioning, MongoDB sharding with seller-order projection, Kafka tiered retention, Karpenter/HPA/KEDA autoscaling, SLO catalog with burn-rate alerts, error-budget policy, and chaos schedules. See [DATA-PLANE-SCALING.md](DATA-PLANE-SCALING.md), [SLO.md](SLO.md), and [runbooks/INDEX.md](runbooks/INDEX.md).
- **Progressive delivery & benchmarking (M3)** — Argo Rollouts canary analysis, automated rollback (`scripts/rollback-deployment.sh`), and a staged benchmark harness with an evidence collector. See [PROGRESSIVE-DELIVERY.md](PROGRESSIVE-DELIVERY.md) and [BENCHMARK-HARNESS.md](BENCHMARK-HARNESS.md).
- **Cells (M4)** — Cell-based deployment isolation, gateway cell routing via `x-cell-id`, weighted rendezvous placement, cross-cell reconciliation, and Argo CD app-of-apps. See [CELL-ARCHITECTURE.md](CELL-ARCHITECTURE.md).
- **Multi-region DR (M5)** — Active-passive `us-east-1`/`eu-west-1` topology, per-cell backups, `scripts/region-failover.sh`, and `scripts/backup-restore-drill.sh`. See [MULTI-REGION-DR.md](MULTI-REGION-DR.md).
- **Evidence & gates (M6)** — Static verification scripts validate manifests and docs; live-cluster measurements and drills are recorded under `infrastructure/evidence/` and marked `runtime-validation-required` until executed. See [HYPERSCALE-VALIDATION-EVIDENCE.md](HYPERSCALE-VALIDATION-EVIDENCE.md).

Run the gate commands from `README.md` or `AGENTS.md § 4.7` after any infrastructure, delivery, or hyperscale documentation change.

---

## License

This project is licensed under the **[MIT License](../LICENSE)**. Free for personal, academic, and commercial use.
