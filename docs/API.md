# API Registry & Service Endpoints

Comprehensive catalog of all HTTP endpoints exposed by Larekmart backend services.

API style: synchronous client traffic uses REST endpoints behind `api-gateway` (validated with Zod, documented below), while all cross-service integration is asynchronous via Kafka events. GraphQL is intentionally not used — see `docs/adr/0009-rest-and-kafka-over-graphql.md`.

## Service Ports & Protocols

| Service                  | Port   | Framework              | Auth Guard                         | Owner                                                                     |
| ------------------------ | ------ | ---------------------- | ---------------------------------- | ------------------------------------------------------------------------- |
| `product-service`        | `8000` | Express 5              | `shouldBeUser` / `shouldBeAdmin`   | Product & Category Catalog                                                |
| `order-service`          | `8001` | Fastify 5              | `shouldBeUser` / `shouldBeAdmin`   | Order Management & Analytics                                              |
| `payment-service`        | `8002` | Hono 4                 | `shouldBeUser` / Webhook Signature | Stripe Checkout & Webhooks                                                |
| `auth-service`           | `8003` | Express 5              | `shouldBeAdmin`                    | Admin User Management Proxy                                               |
| `analytic-service`       | `8004` | Go 1.27 / Chi          | `shouldBeAdmin` / Internal Secret  | Analytics & KPI Aggregations                                              |
| `notification-service`   | `8005` | Go / Chi               | User token / public probes         | Notifications, WebSockets & delivery                                      |
| `search-service`         | `8006` | Fastify 5              | Public search / `shouldBeAdmin`    | Product search, indexing & autocomplete                                   |
| `user-service`           | `8012` | Fastify 5              | `shouldBeUser` / `shouldBeAdmin`   | Customer accounts, profiles, addresses, preferences, settings & export    |
| `inventory-service`      | `8007` | Hono 4                 | `shouldBeUser` / `shouldBeAdmin`   | Stock, reservations & warehouse inventory                                 |
| `recommendation-service` | `8008` | Python 3.12+ / FastAPI | Public / User telemetry            | AI recommendations, embeddings & interactions                             |
| `media-service`          | `8013` | Hono 4                 | `shouldBeUser` / `shouldBeAdmin`   | Media uploads, storage, variants & lifecycle                              |
| `review-service`         | `8014` | Fastify 5              | `shouldBeUser` / `shouldBeAdmin`   | Customer reviews, ratings, verified gating, moderation                    |
| `wishlist-service`       | `8015` | Fastify 5              | `shouldBeUser` / Public link token | Wishlists, saved products, guest merge, price-drop                        |
| `promotion-service`      | `8016` | Hono 4                 | `shouldBeUser` / `shouldBeAdmin`   | Campaigns, coupons, discount eligibility, budgets & checkout reservations |
| `vendor-service`         | `8020` | NestJS 10 (Fastify)    | `shouldBeUser` / `shouldBeAdmin`   | Legal business entities, KYB, documents & verifications                   |
| `seller-service`         | `8021` | Fastify 5              | `shouldBeUser` / `shouldBeAdmin`   | Marketplace storefronts, staff, delegations & governance                  |
| `commission-service`     | `8022` | Fastify 5              | `requireInternalSecret` / Admin    | Marketplace commission plans, rules, line item calculations & quotes      |
| `payout-service`         | `8023` | NestJS 11 (Fastify)    | `shouldBeUser` / Admin / Internal  | Seller payouts, append-only double-entry ledger & settlement batches      |
| `fraud-service`          | `8024` | Python 3.12+ / FastAPI | `requireInternalSecret` / Admin    | Real-time risk assessment, velocity abuse, ML anomaly scoring & cases     |
| `email-service`          | —      | Node.js Worker         | None (Kafka only)                  | Transactional Email Dispatch                                              |

---

## 1. Product Service (`:8000`)

### `GET /products`

- **Auth**: Public
- **Query Params**: `category` (slug), `search` (name query), `sort` (`asc` | `desc`), `page`, `limit`
- **Response**: `{ products: ProductType[], total: number }`

### `GET /products/search`

- **Auth**: Public
- **Query Params**: search/filter params validated by `SearchQueryParamsSchema` (`q`, `page`, `limit`, `sort`, `category`, `categorySlug`, `brand`, `min_price`, `max_price`, `color`, `size`, `inStock`, `rating`, `seller`, `tags`)
- **Response**: `SearchResponse` — `{ data: SearchProductDocument[], meta, facets }` read from the shared OpenSearch index via `@repo/opensearch`

### `GET /products/:id`

- **Auth**: Public
- **Response**: `ProductType`

### `POST /products`

- **Auth**: Seller or Admin (`shouldBeSellerOrAdmin`)
- **Body**: `ProductFormSchema`
- **Side Effect**: Emits `product.created` Kafka event, assigns creator `sellerId: req.userId`, and emits `x-db-lsn` response header
- **Response**: `ProductType`

### `PUT /products/:id` and `PATCH /products/:id`

- **Auth**: Seller Owner or Admin (`shouldBeSellerOrAdmin`)
- **Body**: Partial `ProductFormSchema`
- **Ownership**: Strictly verifies `product.sellerId === req.userId` for sellers; non-owners receive `403 Forbidden`
- **Side Effect**: Emits `product.updated` Kafka event and `x-db-lsn` response header
- **Response**: Updated `ProductType`

### `DELETE /products/:id`

- **Auth**: Seller Owner or Admin (`shouldBeSellerOrAdmin`)
- **Ownership**: Strictly verifies `product.sellerId === req.userId` for sellers; non-owners receive `403 Forbidden`
- **Side Effect**: Emits `product.deleted` Kafka event and `x-db-lsn` response header
- **Response**: `{ message: "Product deleted" }`

### `POST /products/backfill-search`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `SearchBackfillRequestSchema` (`batchSize` ≤ 1000, `limit`, `afterId`, `timeBudgetMs` ≤ 120000, `dryRun`)
- **Response**: `SearchBackfillResponse` — `{ processed, published, failed, nextAfterId?, hasMore, durationMs }`
- **Side Effect**: Republishes catalog products as `product.updated` Kafka events so search-service rebuilds index documents that predate the full `product.created` payload (missing `images`, `sizes`, `colors` → missing thumbnails and color/size facets).
- **Note**: Windowed. One call processes up to its time budget, then returns `hasMore` + `nextAfterId`; repeat with `afterId=nextAfterId` until `hasMore` is false. Nothing is indexed by product-service itself — the events travel the normal Kafka write path into search-service.

### `DELETE /products/:id`

- **Auth**: Admin (`shouldBeAdmin`)
- **Side Effect**: Emits `product.deleted` Kafka event

### `GET /categories`

- **Auth**: Public
- **Response**: `CategoryType[]`

### `POST /categories`, `PUT /categories/:id`, `DELETE /categories/:id`

- **Auth**: Admin (`shouldBeAdmin`)

### `GET /health`

- **Auth**: Public
- **Response**: Comprehensive multi-dependency health report:

```json
{
  "service": "product-service",
  "status": "healthy",
  "uptimeSeconds": 42,
  "timestamp": "2026-09-12T04:08:00.000Z",
  "checks": {
    "memory": {
      "status": "healthy",
      "latencyMs": 0,
      "message": "Heap: 24.50 MB / 512.00 MB"
    },
    "postgres": {
      "status": "healthy",
      "latencyMs": 4,
      "message": "PostgreSQL ping successful (4ms)"
    }
  },
  "summary": { "total": 2, "healthy": 2, "degraded": 0, "unhealthy": 0 }
}
```

### `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: OpenMetrics / Prometheus text exposition (`Content-Type: text/plain; version=0.0.4`) containing request counts, latencies (p50/p90/p99), and error counters.

---

## 2. Order Service (`:8001`)

### `GET /user-orders`

- **Auth**: Authenticated User (`shouldBeUser`)
- **Response**: `OrderType[]` for logged-in user

### `GET /orders`

- **Auth**: Seller or Admin (`shouldBeSeller`)
- **Query Params**: `limit` (number), `sellerId` (string, admin only)
- **Response**: `OrderType[]` (scoped to authenticated seller or admin)

### `GET /seller-orders`

- **Auth**: Seller or Admin (`shouldBeSeller`)
- **Query Params**: `limit` (number), `sellerId` (string, admin only)
- **Response**: `OrderType[]` (IDOR-protected seller orders list)

### `PATCH /orders/:id`

- **Auth**: Seller or Admin (`shouldBeSeller`)
- **Body**: `{ status?: string, trackingNumber?: string, carrier?: string }`
- **Response**: Updated `OrderType` with outbox event dispatch

### `GET /order-chart`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `OrderChartType[]` (6-month sales and revenue trends)

### `GET /api/v1/admin/orders/reconciliation/status` (`GET /reconciliation/status`)

- **Auth**: Admin (`shouldBeAdmin` via API Gateway `requireAdmin: true`)
- **Response**: `{ timestamp, stuckPendingConfirmationOrders, confirmedMissingOutboxOrders, stuckRefundRequestedOrders, expiredEarlyAckClaims, orphanEarlyAcks, healthy }`

### `POST /api/v1/admin/orders/reconciliation/sweep` (`POST /reconciliation/sweep`)

- **Auth**: Admin (`shouldBeAdmin` via API Gateway `requireAdmin: true`)
- **Response**: Executes an on-demand financial & checkout saga reconciliation sweep, returning `{ timestamp, repairedConfirmedOutboxCount, reconciledPendingOrdersCount, releasedExpiredAckClaimsCount, repairedStuckRefundsCount, orphanEarlyAcksDetected }`

### `GET /health`

- **Auth**: Public
- **Response**: Multi-dependency health report (Memory + MongoDB connection state)

### `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Prometheus text exposition format

---

## 3. Payment Service (`:8002`)

### `POST /sessions/create-checkout-session`

- **Auth**: Authenticated User (`shouldBeUser`)
- **Body**: `{ cart: CartItemType[] }`
- **Response**: `{ clientSecret: string }`

### `GET /sessions/:id`

- **Auth**: Authenticated User (`shouldBeUser`)
- **Response**: `{ status: string, customer_email: string }`

### `POST /webhooks/stripe`

- **Auth**: Stripe Webhook Signature (`stripe-signature` header)
- **Side Effect**: Emits `payment.successful` Kafka event on `checkout.session.completed`

### `GET /health`

- **Auth**: Public
- **Response**: Multi-dependency health report (Memory)

### `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Prometheus text exposition format

---

## 4. Auth Service (`:8003`)

### `GET /users`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: Clerk user list array

### `GET /users/:id`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: Clerk user object

### `POST /users`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `UserFormSchema`
- **Side Effect**: Emits `user.created` Kafka event

### `DELETE /users/:id`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ message: "User deleted" }`

### `GET /health`

- **Auth**: Public
- **Response**: Multi-dependency health report (Memory)

### `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Prometheus text exposition format

---

## 5. Analytic Service (`:8004`)

### `GET /analytics/public`

- **Auth**: Public (Unauthenticated / Public Storefront)
- **Response**: `PublicTrustMetricsType` (`activeSellersCount`, `verifiedKybVendorsCount`, `listedProductsCount`, `deliveredShipmentsCount`, `deliverySuccessRate`)

### `GET /analytics/summary`

- **Auth**: Admin (`shouldBeAdmin` / `X-Internal-Secret`)
- **Response**: `AnalyticsSummaryType` (gross revenue, processed orders, signups, products created/deleted, shipments delivered, delivery success rate, returns completed, discounts applied)

### `GET /analytics/merchants`

- **Auth**: Admin (`shouldBeAdmin` / `X-Internal-Secret`)
- **Response**: `AnalyticsMerchantsType` (total merchants, active merchants, pending verifications, total merchant revenue)

### `GET /analytics/operations`

- **Auth**: Admin (`shouldBeAdmin` / `X-Internal-Secret`)
- **Response**: `OperationsAnalyticsMetricsType` (dispatched shipments, delivered shipments, delivery success rate, return requests, returns completed, active disputes, dispute resolution rate, average fulfillment hours)

### `GET /analytics/commerce`

- **Auth**: Admin (`shouldBeAdmin` / `X-Internal-Secret`)
- **Response**: `CommerceAnalyticsMetricsType` (total tax collected, promotional discounts applied, coupon redemptions count, vendor escrows locked/released, vendor payouts processed, AOV in paisa)

### `GET /analytics/daily-chart`

- **Auth**: Admin (`shouldBeAdmin` / `X-Internal-Secret`)
- **Query Params**: `days` (number, default: 30)
- **Response**: `AnalyticsDailyChartType[]` (Redis cached 60s)

### `GET /analytics/events`

- **Auth**: Admin (`shouldBeAdmin` / `X-Internal-Secret`)
- **Query Params**: `limit` (number, default: 20)
- **Response**: `AnalyticsEventType[]` (Redis cached 15s)

### `GET /health`

- **Auth**: Public
- **Response**: Multi-dependency health report (Service uptime, PostgreSQL pool status, Redis status)

### `GET /health/live` & `GET /health/ready`

- **Auth**: Public
- **Response**: Kubernetes liveness and readiness probe status

### `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Prometheus text exposition format (counters, latencies, queue depths, batch metrics)

---

## 6. Search Service (`:8006`)

### `GET /api/v1/search`

- **Auth**: Public
- **Query Params**: `q`, `page`, `limit`, `sort`, `categorySlug`, `brand`, `min_price`, `max_price`, `color`, `size`, `inStock`, `rating`
- **Response**: Search results with `data`, pagination `meta`, and multi-select-aware `facets`
- **Cache**: Redis read-through cache under the `search:v1:` namespace

### `GET /api/v1/search/suggestions`

- **Auth**: Public
- **Query Params**: `q` (required), `limit` (maximum 20)
- **Response**: Rich product suggestions suitable for autocomplete and product deep links

### `POST /api/v1/index/reindex`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `{ batchSize?: number, recreateAlias?: boolean }`
- **Side Effect**: Reindexes OpenSearch documents and optionally swaps the `products` alias

### `GET /health`, `GET /ready`, `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Liveness, OpenSearch/Redis readiness, and Prometheus metrics respectively

## 7. Inventory Service (`:8007`)

### `GET /api/v1/inventory` and `GET /api/v1/inventory/items`

- **Auth**: Seller or Admin (`shouldBeSellerOrAdmin`)
- **Query Params**: `productId?`, `variantId?`, `warehouseId?`, `status?`, `limit?`
- **Response**: `{ data: InventoryItem[] }` stock authority items

### `GET /api/v1/inventory/:productId` and `GET /api/v1/inventory/:productId/availability`

- **Auth**: Authenticated user
- **Query Params**: `variantId`, `warehouseId`
- **Response**: Warehouse availability with available, reserved, sold, and aggregate available quantities

### `POST /api/v1/inventory/reservations`

- **Auth**: Authenticated user
- **Body**: `{ productId, variantId, warehouseId, quantity, referenceType, referenceId, expiresAt }`
- **Response**: `201` `{ data: reservation }` when it runs synchronously (`?sync=true` or `ASYNC_INVENTORY_RESERVATIONS=false`); `202` `{ status: "ACCEPTED", referenceId, ... }` when the Redis claim is queued for the Kafka worker
- **Side Effect**: Atomically moves available stock to reserved stock and emits `inventory.reserved`; `202` only claims stock in Redis and publishes `inventory.reservation.requested`

### `POST /api/v1/inventory/reservations/:id/confirm`

- **Auth**: Reservation owner
- **Side Effect**: Moves reserved stock to sold stock and emits `inventory.reservation.confirmed`

### `POST /api/v1/inventory/reservations/:id/release` and `/expire`

- **Auth**: Reservation owner
- **Side Effect**: Returns reserved stock to available stock and emits the corresponding inventory event

### Admin inventory routes

- `POST /api/v1/inventory/items` — create a warehouse inventory item
- `POST /api/v1/inventory/restock` — add available stock
- `POST /api/v1/inventory/adjustments` — apply an adjustment or damage movement
- `GET /api/v1/inventory/admin/low-stock` — list low/out-of-stock items
- `GET /api/v1/inventory/admin/movements/:productId` — inspect the movement ledger

All mutation routes use PostgreSQL transactions through `@repo/inventory-db`; Redis is
only a best-effort availability cache.

## 8. Notification Service (`:8005`)

### `GET /health`

- **Auth**: Public
- **Response**: Multi-dependency health report (`postgres`, `redis`, `uptimeSeconds`, `summary`)

### `GET /ready`

- **Auth**: Public
- **Response**: `{ "status": "ready" }`

### `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Prometheus text exposition format

### `GET /ws`

- **Auth**: User (`?user_id=` or `Authorization: Bearer <token>`)
- **Protocol**: WebSocket upgrade for real-time in-app notification streaming

### `GET /notifications`

- **Auth**: User
- **Query Params**: `limit` (number, default: 20), `offset` (number, default: 0)
- **Response**: `{ "notifications": Notification[], "count": number }`

### `GET /notifications/unread`

- **Auth**: User
- **Query Params**: `limit` (number, default: 50)
- **Response**: `{ "notifications": Notification[], "unread_count": number }`

### `PATCH /notifications/:id/read`

- **Auth**: User
- **Response**: `{ "success": true, "updated": boolean }`

### `PATCH /notifications/read-all`

- **Auth**: User
- **Response**: `{ "success": true, "rows_affected": number }`

### `POST /notifications/devices`

- **Auth**: User
- **Body**: `{ "device_token": string, "platform": "ios" | "android" | "web" }`
- **Response**: `{ "success": true, "message": string }`

### `GET /notifications/preferences`

- **Auth**: User
- **Response**: `{ "user_id": string, "preferences": Record<string, NotificationPreference> }`

### `PUT /notifications/preferences`

- **Auth**: User
- **Body**: `{ "notification_type": string, "email_enabled": boolean, "sms_enabled": boolean, "push_enabled": boolean, "inapp_enabled": boolean }`
- **Response**: `{ "success": true, "preference": NotificationPreference }`

### `GET /notifications/templates`

- **Auth**: User / Admin
- **Response**: `{ "templates": NotificationTemplate[], "count": number }`

---

## 9. Recommendation Service (`:8008`)

### `GET /api/v1/recommendations/home`

- **Auth**: Public / Authenticated user
- **Query Params**: `userId` (optional), `limit` (default: 10)
- **Response**: `HomeRecommendationsResponseType` — `{ trending: RecommendationType[], popular: RecommendationType[], personalized?: RecommendationType[], recentlyViewed?: RecommendationType[], userId?: string }`
- **Cache**: Redis read-through cache under `recommendations:home:*` namespace

### `GET /api/v1/recommendations/personalized`

- **Auth**: Authenticated user
- **Query Params**: `userId` (required), `limit` (default: 10)
- **Response**: `RecommendationResponseType`

### `GET /api/v1/recommendations/trending`

- **Auth**: Public
- **Query Params**: `limit` (default: 10), `windowHours` (default: 48), `categorySlug` (optional)
- **Response**: `RecommendationResponseType`

### `GET /api/v1/recommendations/popular`

- **Auth**: Public
- **Query Params**: `limit` (default: 10), `categorySlug` (optional)
- **Response**: `RecommendationResponseType`

### `GET /api/v1/recommendations/category/:categoryId`

- **Auth**: Public
- **Query Params**: `limit` (default: 10)
- **Response**: `RecommendationResponseType`

### `GET /api/v1/recommendations/recently-viewed`

- **Auth**: Authenticated user
- **Query Params**: `userId` (required), `limit` (default: 10)
- **Response**: `RecommendationResponseType`

### `GET /api/v1/recommendations/similar/:productId` and `/product/:productId`

- **Auth**: Public
- **Query Params**: `limit` (default: 10)
- **Response**: `RecommendationResponseType`

### `GET /api/v1/recommendations/frequently-bought-together/:productId`

- **Auth**: Public
- **Query Params**: `limit` (default: 5)
- **Response**: `RecommendationResponseType`

### `POST /api/v1/interactions`

- **Auth**: Public / User telemetry
- **Body**: `{ userId?: string, sessionId?: string, productId: string, interactionType: "VIEW" | "ADD_TO_CART" | "WISHLIST" | "SEARCH" | "ORDER_COMPLETED", metadata?: object }`
- **Side Effect**: Records interaction into PostgreSQL `user_interactions` and invalidates user cache.

### `POST /api/v1/analytics/events`

- **Auth**: Public / Telemetry
- **Body**: `{ eventType: "IMPRESSION" | "CLICK" | "ADD_TO_CART" | "PURCHASE", userId?: string, productId: string, strategy: string, shelf?: string, position?: number }`
- **Side Effect**: Logs event for strategy performance aggregation.

### `GET /api/v1/analytics/metrics`

- **Auth**: Admin / Scraper
- **Response**: Array of `StrategyMetricType` (`strategy`, `impressions`, `clicks`, `conversions`, `ctr`, `conversionRate`)

### `GET /health`, `GET /health/live`, `GET /health/ready`, `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Health status, liveness probe, readiness probe (PostgreSQL + Redis + Kafka), and Prometheus metric exposition format.

---

## 10. Cart Service (`:8009`)

### `GET /api/v1/cart`

- **Auth**: Authenticated user (Clerk JWT) or Guest (`x-guest-token` header / `guest_token` cookie)
- **Response**: `CartResponseType` — Complete cart object with items, estimated pricing totals, coupons, adjustments, and TTL.
- **Cache**: Redis active cart cache with write-through invalidation.

### `POST /api/v1/cart/items`

- **Auth**: Authenticated user or Guest
- **Body**: `{ "productId": string, "variantId"?: string, "quantity": number, "metadata"?: object }` (quantity 1–10)
- **Response**: `CartResponseType`
- **Side Effect**: Validates product/variant and stock via `product-service` & `inventory-service`, recalculates estimated totals, updates optimistic `version`, and publishes `cart.item_added`.

### `PATCH /api/v1/cart/items/:itemId`

- **Auth**: Authenticated user or Guest
- **Body**: `{ "quantity": number }` (quantity 1–10)
- **Response**: `CartResponseType`
- **Side Effect**: Updates item quantity atomically, recalculates estimated totals, and publishes `cart.item_updated`.

### `DELETE /api/v1/cart/items/:itemId`

- **Auth**: Authenticated user or Guest
- **Response**: `CartResponseType`
- **Side Effect**: Removes item from cart, recalculates estimated totals, and publishes `cart.item_removed`.

### `POST /api/v1/cart/merge`

- **Auth**: Authenticated user (Clerk JWT required)
- **Body**: `{ "guestToken": string }`
- **Response**: `CartResponseType`
- **Side Effect**: Transactionally combines guest cart items into authenticated user cart. Merges quantities for identical `productId` + `variantId`, caps at `MAX_ITEM_QUANTITY` (10) recording adjustment entries in `adjustments`, marks guest cart as `merged`, invalidates Redis caches, and publishes `cart.merged`.

### `DELETE /api/v1/cart`

- **Auth**: Authenticated user or Guest
- **Response**: `{ "success": true, "message": "Cart cleared successfully" }`
- **Side Effect**: Clears all items, coupons, and adjustments from cart, resets totals to 0, and publishes `cart.cleared`.

### `POST /api/v1/cart/coupons`

- **Auth**: Authenticated user or Guest
- **Body**: `{ "code": string }`
- **Response**: `CartResponseType`
- **Side Effect**: Evaluates coupon against minimum subtotal rules, records coupon into cart, recalculates estimated totals, and publishes `cart.coupon_added`.

### `DELETE /api/v1/cart/coupons/:code`

- **Auth**: Authenticated user or Guest
- **Response**: `CartResponseType`
- **Side Effect**: Removes applied coupon, recalculates estimated totals, and publishes `cart.coupon_removed`.

### `POST /api/v1/cart/refresh-pricing`

- **Auth**: Authenticated user or Guest
- **Response**: `CartResponseType`
- **Side Effect**: Re-validates current product prices and recalculates estimated totals, creating a new immutable pricing snapshot.

### `GET /api/v1/cart/summary`

- **Auth**: Authenticated user or Guest
- **Response**: `CartSummaryResponseType` — `{ "id": string, "itemCount": number, "subtotal": number, "grandTotal": number, "currency": string }`
- **Optimized**: Lightweight read for navbar badges and cart drawers without heavy population.

### `GET /health`, `GET /health/live`, `GET /health/ready`, `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Health status, MongoDB connection probe, Redis probe, Kafka probe, and Prometheus metrics exposition.

---

## 11. Media Service (`:8013`)

### `POST /api/v1/media/uploads`

- **Auth**: User (`shouldBeUser`)
- **Body**: `UploadRequestSchema` — `{ ownerType, ownerId, filename, contentType, size, category?, visibility? }`
- **Response**: `201` — `{ mediaId, uploadUrl, objectKey, bucket, expiresAt, media }` (`uploadUrl` is a short-lived presigned PUT)
- **Side Effect**: Creates the `PENDING` metadata row + upload session; binaries upload **directly** to S3/MinIO — never through this API
- **Errors**: `MediaTooLargeError` (per-category limits), `MediaTypeNotSupportedError` (MIME allowlist), `ForbiddenError` (cross-owner), `ValidationError`

### `POST /api/v1/media/:mediaId/complete`

- **Auth**: User (owner)
- **Response**: `MediaResponseType` — media now in `PROCESSING`
- **Side Effect**: Verifies the stored object (existence, size re-read from storage, extension/MIME consistency), transitions `PENDING → UPLOADING → PROCESSING`, publishes `media.uploaded`, enqueues the Sharp job
- **Errors**: `ConflictError` (session missing/expired/completed), `UploadError` (object absent), `MediaTooLargeError`, `MediaTypeNotSupportedError` (quarantines the media)

### `POST /api/v1/media/:mediaId/abort`

- **Auth**: User (owner) or Admin
- **Response**: `{ success: true, message: "Upload session aborted" }`
- **Side Effect**: Marks upload session aborted and transitions media status to `FAILED`, preventing subsequent completion
- **Errors**: `NotFoundError` (session or media not found), `ForbiddenError` (caller is not owner or admin)

### `GET /api/v1/media/:mediaId`

- **Auth**: Public (PRIVATE requires owner/admin, enforced in the service)
- **Response**: `MediaResponseType`

### `GET /api/v1/media/:mediaId/url?variant=`

- **Auth**: User
- **Query Params**: `variant` (optional; generated set per upload category)
- **Response**: `{ mediaId, variant, url, expiresIn }` — unsigned public URL for PUBLIC media, presigned for PRIVATE
- **Errors**: `MediaNotReadyError` (media not `READY`), `NotFoundError`

### `GET /api/v1/media/owner/:ownerType/:ownerId`

- **Auth**: Public (PRIVATE entries filtered by actor)
- **Query Params**: `limit` (≤ 200, default 50), `offset`
- **Response**: `{ items: MediaResponseType[], total: number }` — READY media for an owner

### `POST /api/v1/media/resolve`

- **Auth**: Public (rate-limited)
- **Body**: `MediaResolveRequestSchema` — `{ ids: string[] }`
- **Response**: `{ items: Array<{ id, url, ... }> }` — batch-resolves media references to URLs; unknown ids and raw URLs pass through unchanged; unresolved ids negative-cached
- **Cache**: Redis batch + per-entry keys, TTL-bounded, invalidated on READY/quarantine/soft-delete/restore/owner-reassignment/purge

### `DELETE /api/v1/media/:mediaId`

- **Auth**: User (owner)
- **Response**: `{ message: "Media deleted" }` — soft delete; binaries survive the 7-day recovery window
- **Side Effect**: Publishes `media.deleted`, invalidates resolve cache

### `GET /api/v1/admin/media`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `status`, `ownerType`, `ownerId`, `limit`, `offset`
- **Response**: `{ items, total }` — media across all owners

### `POST /api/v1/admin/media/:mediaId/reprocess`

- **Auth**: Admin
- **Response**: `202` — `{ message: "Reprocessing queued", jobId }` — re-enqueues the Sharp variant job

### `POST /api/v1/admin/media/:mediaId/restore`

- **Auth**: Admin
- **Response**: `{ message: "Media restored" }` — undo soft delete (status back to `READY`)
- **Errors**: `NotFoundError`

### `DELETE /api/v1/admin/media/:mediaId/purge`

- **Auth**: Admin
- **Response**: `{ message: "Media purged" }` — permanent binary + variant + metadata removal

### `GET /health`, `GET /health/live`, `GET /health/ready`, `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Health status, PostgreSQL probe, Redis probe, storage (S3/MinIO) connectivity probe, and Prometheus metrics exposition.
- **Note**: `media-worker` (Sharp variants) and `media-cleanup` (session expiry, stale-job requeue, purge GC) run as separate containers with no HTTP surface.

---

## 12. Review Service (`:8014`)

### `GET /api/v1/products/:productId/reviews`

- **Auth**: Public
- **Query Params**: `page` (default 1), `limit` (default 10), `sort` (`newest`, `highest_rating`, `lowest_rating`, `most_helpful`), `rating` (1-5 filter), `verifiedOnly` (`true`/`false`), `hasMedia` (`true`/`false`)
- **Response**: `{ reviews: ReviewType[], total: number, page: number, totalPages: number }`

### `GET /api/v1/products/:productId/rating-summary`

- **Auth**: Public
- **Response**: `ProductRatingSummaryType` — `{ productId, averageRating, totalReviews, verifiedPurchasesCount, distribution: { [1..5]: number } }`
- **Cache**: Redis read-through cache (`review:summary:<productId>`) with write-through invalidation and Kafka broadcast.

### `GET /api/v1/reviews/:reviewId`

- **Auth**: Public
- **Response**: Single review object including author info, verified purchase badge, media list, and seller response thread.

### `POST /api/v1/products/:productId/reviews`

- **Auth**: User (`shouldBeUser`)
- **Body**: `{ rating: number (1-5), title?: string, content: string, mediaIds?: string[] }`
- **Response**: `201 Created` — `{ review: ReviewType }`
- **Enforcement**: Checks database `purchase_eligibility` table derived from consumed `order.delivered` / `shipment.delivered` events. If customer has not purchased or already reviewed this product, rejects with `403 Forbidden` / `409 Conflict`.
- **Side Effect**: Publishes `review.created` Kafka event, triggers rating summary recalculation, and publishes `product.rating-summary.updated`.

### `GET /api/v1/me/reviews`

- **Auth**: User (`shouldBeUser`)
- **Response**: `{ reviews: ReviewType[] }` — all reviews submitted by the authenticated user.

### `PATCH /api/v1/reviews/:reviewId`

- **Auth**: User (owner)
- **Body**: `{ rating?: number, title?: string, content?: string }`
- **Response**: `{ review: ReviewType }`
- **Side Effect**: Publishes `review.updated` Kafka event and updates rating summary.

### `DELETE /api/v1/reviews/:reviewId`

- **Auth**: User (owner) or Admin (`shouldBeAdmin`)
- **Response**: `{ success: true, message: "Review deleted" }`
- **Side Effect**: Publishes `review.deleted` Kafka event, recalculates product rating summary, and invalidates Redis cache.

### `POST /api/v1/reviews/:reviewId/votes`

- **Auth**: User (`shouldBeUser`)
- **Body**: `{ isHelpful: boolean }`
- **Response**: `{ success: true, helpfulCount: number, unhelpfulCount: number }`
- **Anti-Abuse**: Prevents author self-voting; atomic transitions if changing from helpful to unhelpful.

### `POST /api/v1/reviews/:reviewId/reports`

- **Auth**: User (`shouldBeUser`)
- **Body**: `{ reason: string, details?: string }`
- **Response**: `201 Created` — `{ message: "Review reported" }`
- **Side Effect**: Publishes `review.reported` event. Automatically flags reviews with 5+ distinct reports for moderation.

### `POST /api/v1/reviews/:reviewId/response`

- **Auth**: Seller / Admin (`shouldBeAdmin` or authorized seller)
- **Body**: `{ content: string }`
- **Response**: `201 Created` — `{ response: SellerResponseType }`

### `GET /api/v1/admin/reviews/pending`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `page`, `limit`
- **Response**: Moderation queue of flagged and pending reviews.

### `POST /api/v1/admin/reviews/:reviewId/moderate`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `{ action: "APPROVE" | "REJECT", notes?: string }`
- **Response**: `{ success: true, status: string }`
- **Side Effect**: Publishes `review.approved` or `review.rejected` event.

### `GET /health`, `GET /ready`, `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Health liveness, PostgreSQL + Redis readiness probes, and Prometheus metrics exposition.

---

## 17. Wishlist Service (`:8015`)

### `GET /api/v1/me/wishlists`

- **Auth**: User (`shouldBeUser`) or Guest token (`x-guest-token`)
- **Response**: `{ wishlists: Wishlist[] }` — retrieves customer wishlists; automatically initializes default wishlist if none exists.

### `POST /api/v1/me/wishlists`

- **Auth**: User (`shouldBeUser`)
- **Body**: `{ name: string, visibility?: "PUBLIC" | "PRIVATE" | "SHARED" }`
- **Response**: `201 Created` — `{ wishlist: Wishlist }`
- **Side Effect**: Publishes `wishlist.created` Kafka event.

### `GET /api/v1/me/wishlists/:wishlistId`

- **Auth**: User (`shouldBeUser`) or Guest token (`x-guest-token`)
- **Response**: `{ wishlist: Wishlist, items: WishlistItem[] }`

### `PATCH /api/v1/me/wishlists/:wishlistId`

- **Auth**: User (`shouldBeUser`)
- **Body**: `{ name?: string, visibility?: "PUBLIC" | "PRIVATE" | "SHARED" }`
- **Response**: `{ wishlist: Wishlist }`
- **Side Effect**: Publishes `wishlist.updated` Kafka event.

### `DELETE /api/v1/me/wishlists/:wishlistId`

- **Auth**: User (`shouldBeUser`)
- **Response**: `{ success: true, message: "Wishlist deleted" }`
- **Side Effect**: Cascades item deletions and publishes `wishlist.deleted` Kafka event.

### `POST /api/v1/me/wishlists/:wishlistId/items`

- **Auth**: User (`shouldBeUser`) or Guest token (`x-guest-token`)
- **Body**: `{ productId: number, variantId?: string, addedPrice?: number, inStock?: boolean }`
- **Response**: `201 Created` — `{ item: WishlistItem }`
- **Duplicate Prevention**: Rejects duplicate additions within the same wishlist.
- **Side Effect**: Publishes `wishlist.item.added` and `wishlist.product_added` (recommendation score weight 4.0) Kafka events.

### `DELETE /api/v1/me/wishlists/:wishlistId/items/:itemId`

- **Auth**: User (`shouldBeUser`) or Guest token (`x-guest-token`)
- **Response**: `{ success: true, message: "Item removed" }`
- **Side Effect**: Publishes `wishlist.item.removed` Kafka event.

### `DELETE /api/v1/me/wishlists/:wishlistId/items` (Bulk Removal)

- **Auth**: User (`shouldBeUser`) or Guest token (`x-guest-token`)
- **Body**: `{ itemIds?: string[] }` (omitting `itemIds` clears the entire wishlist)
- **Response**: `{ success: true, removedCount: number }`

### `POST /api/v1/me/wishlists/:wishlistId/items/move`

- **Auth**: User (`shouldBeUser`)
- **Body**: `{ itemId: string, targetWishlistId: string }`
- **Response**: `{ success: true, movedItem: WishlistItem }`
- **Side Effect**: Publishes `wishlist.item.moved` Kafka event.

### `POST /api/v1/me/wishlists/merge`

- **Auth**: User (`shouldBeUser`) with guest token header (`x-guest-token`)
- **Body**: `{ guestId: string }`
- **Response**: `{ success: true, mergedCount: number, wishlistId: string }`
- **Side Effect**: Merges guest items into authenticated account's default wishlist; publishes `wishlist.merged` Kafka event.

### `POST /api/v1/me/wishlists/:wishlistId/share`

- **Auth**: User (`shouldBeUser`)
- **Body**: `{ permission?: "VIEW" | "EDIT", expiresInDays?: number }`
- **Response**: `{ shareToken: string, shareUrl: string, permission: string, expiresAt?: string }`
- **Security**: Generates 64-character unguessable crypto token cached in Redis for fast access control.

### `GET /api/v1/shared-wishlists/:shareToken`

- **Auth**: Public (Unguessable token)
- **Response**: `{ wishlist: PublicWishlist, items: WishlistItem[], permission: string }`
- **Access Control**: Validates token validity and expiration without exposing internal private wishlist IDs.

### `GET /api/v1/admin/wishlists/overview`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ totalWishlists: number, totalItems: number, priceDropAlerts: number, restockAlerts: number, topProducts: Array<{ productId: number, count: number }> }`

### `GET /api/v1/admin/wishlists`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `page` (default 1), `limit` (default 20, max 100), `search` (optional)
- **Response**: `{ wishlists: Array<Wishlist & { itemsCount: number }>, pagination: { page: number, limit: number, total: number, totalPages: number } }`

### `GET /health`, `GET /ready`, `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Liveness probe, readiness probe (verifies PostgreSQL `larekmart_wishlist_db` and Redis connectivity), and Prometheus metrics exposition.

---

## 13. Promotion Service (`:8016`)

### `GET /api/v1/promotions/active`

- **Auth**: Public / Optional User or Guest
- **Query Params**: `type` (`CAMPAIGN` | `COUPON` | `FLASH_SALE` | `AUTOMATIC`), `scope` (`ORDER` | `PRODUCT` | `CATEGORY` | `SHIPPING`)
- **Response**: `{ promotions: PromotionWithDetails[] }`
- **Caching**: Cached in Redis (`promotion:v1:active:*`) with 60-second TTL.

### `POST /api/v1/promotions/quote`

- **Auth**: Optional User or Guest
- **Body**: `PromotionEvaluationContextSchema` (`cartItems`, `subtotal`, `shippingFee`, `couponCode?`, `customerSegment?`, `currency?`)
- **Response**: `PromotionQuoteResult` (`eligiblePromotions`, `totalDiscount`, `netSubtotal`, `shippingDiscount`, `freeShipping`, `appliedCouponCode`, `breakdown`)
- **Evaluation**: Validates minimum order amounts, target product/category matching, coupon validity, usage limits, and stacking rules.

### `POST /api/v1/promotions/validate-coupon`

- **Auth**: Optional User or Guest
- **Body**: `{ code: string, cartTotal?: number }`
- **Response**: `{ valid: boolean, message?: string, coupon?: CouponCode, promotion?: PromotionWithDetails }`

### `POST /api/v1/promotions/reserve`

- **Auth**: Authenticated User or Internal Service (`shouldBeUser`)
- **Body**: `ReservePromotionInputSchema` (`orderId`, `promotionId`, `couponCode?`, `discountAmount`, `currency?`, `ttlSeconds?`)
- **Response**: `201 Created` — `{ success: true, reservation: PromotionReservation }`
- **Lifecycle**: Creates a transactional 15-minute `PENDING` hold on campaign budget and customer redemption limit. Idempotent by `orderId`.

### `POST /api/v1/promotions/commit`

- **Auth**: Authenticated User or Internal Service (`shouldBeUser`)
- **Body**: `CommitPromotionInputSchema` (`orderId`, `finalDiscountAmount?`)
- **Response**: `{ success: true, redemptions: PromotionRedemption[] }`
- **Lifecycle**: Transitions `PENDING` reservations to `COMMITTED`, records immutable redemption audit logs, and increments lifetime campaign redemptions.

### `POST /api/v1/promotions/release`

- **Auth**: Authenticated User or Internal Service (`shouldBeUser`)
- **Body**: `ReleasePromotionInputSchema` (`orderId`, `reason?`)
- **Response**: `{ success: true, message: "Promotion reservations released" }`
- **Lifecycle**: Marks reservations `RELEASED`, releasing budget holds and customer usage counters.

### `GET /api/v1/admin/promotions`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `page`, `limit`, `status`, `type`
- **Response**: `{ promotions: PromotionWithDetails[], pagination: PaginationMeta }`

### `POST /api/v1/admin/promotions`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `CreatePromotionInputSchema` (`name`, `description`, `type`, `discountType`, `discountValue`, `scope`, `rules`, `targets`, `budget`, `startDate`, `endDate`)
- **Response**: `201 Created` — `{ promotion: PromotionWithDetails }`
- **Side Effect**: Emits `promotion.created` Kafka event and invalidates active promotions cache.

### `GET /api/v1/admin/promotions/:id`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ promotion: PromotionWithDetails }`

### `PATCH /api/v1/admin/promotions/:id`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `UpdatePromotionInputSchema`
- **Response**: `{ promotion: PromotionWithDetails }`
- **Side Effect**: Emits `promotion.activated` / updated events and updates cache.

### `POST /api/v1/admin/promotions/:id/deactivate`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ success: true, promotion: PromotionWithDetails }`
- **Side Effect**: Sets status to `DEACTIVATED`, emits `promotion.deactivated` Kafka event.

### `POST /api/v1/admin/promotions/:id/coupons`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `CreateCouponInputSchema` (`code`, `maxUsesPerCustomer?`, `maxTotalUses?`, `expiresAt?`)
- **Response**: `201 Created` — `{ coupon: CouponCode }`

### `GET /api/v1/admin/promotions/:id/redemptions`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `page`, `limit`
- **Response**: `{ redemptions: PromotionRedemption[], pagination: PaginationMeta }`

### `GET /api/v1/admin/promotions/overview`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ totalActivePromotions: number, totalCouponsIssued: number, totalDiscountsAwarded: number, totalRedemptions: number }`

### `GET /health`, `GET /health/live`, `GET /health/ready`, `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Liveness probe, readiness probe (verifying PostgreSQL `promotion_db` and Redis connectivity), and Prometheus metrics exposition.

---

## tax-service (:8017)

### `POST /api/v1/tax/quote`

- **Auth**: Public / Guest or Authenticated User
- **Body**: `TaxQuoteRequestSchema` (`jurisdiction`, `items`: `[{ id, categoryId, amount, quantity }]`, `customerId?`)
- **Response**: `{ subtotal: string, taxTotal: string, grandTotal: string, lines: TaxLineQuote[] }` — estimated sales tax / VAT without persisting calculation snapshot

### `POST /api/v1/tax/calculate`

- **Auth**: User or Internal Service (`order.created` consumer or direct call)
- **Body**: `TaxCalculateRequestSchema` (`orderId`, `jurisdiction`, `items`, `customerId?`, `exemptionCertificateId?`)
- **Response**: `201 Created` — `{ calculationId: string, orderId: string, taxTotal: string, status: "COMMITTED" }` — immutable calculation snapshot persisted in MySQL `tax_db`
- **Side Effect**: Emits `tax.calculation.completed` Kafka event

### `GET /api/v1/tax/calculations/:calculationId`

- **Auth**: User (order owner) or Admin
- **Response**: Full auditable tax calculation record with rule version and jurisdiction breakdown

### `POST /api/v1/tax/returns/quote`

- **Auth**: Authenticated User or Internal Service (`return-service`)
- **Body**: `{ calculationId: string, returnedItems: [{ itemId: string, quantity: number }] }`
- **Response**: `{ proportionalTaxRefund: string, lines: TaxReturnLineQuote[] }` — exact decimal proportional tax adjustment for partial returns

### `GET /api/v1/tax/jurisdictions`

- **Auth**: Public
- **Response**: Supported jurisdictions (e.g., `US-CA`, `US-NY`, `PK-ISB`, `GB`)

### `GET /api/v1/tax/categories`

- **Auth**: Public
- **Response**: Configured product tax categories (standard, apparel, digital, food, exempt)

### `POST /api/v1/admin/tax/rules`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `CreateTaxRuleSchema` (`jurisdictionId`, `categoryId`, `rate`, `effectiveFrom`, `effectiveTo?`, `description`)
- **Response**: `201 Created` — `{ rule: TaxRule }`
- **Side Effect**: Emits `tax.rules.updated` Kafka event and invalidates Redis rule cache

### `PATCH /api/v1/admin/tax/rules/:ruleId`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `UpdateTaxRuleSchema`
- **Response**: `{ rule: TaxRule }`

### `POST /api/v1/admin/tax/exemptions`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `CreateTaxExemptionSchema` (`customerId`, `jurisdictionId`, `certificateNumber`, `expiresAt`)
- **Response**: `201 Created` — `{ exemption: TaxExemption }`

---

## return-service (:8018)

All requests route through `api-gateway` on port `8080`.

### `POST /api/v1/returns/orders/:orderId`

- **Auth**: Authenticated User (`shouldBeUser`)
- **Body**: `CreateReturnRequestSchema` (`items`: `[{ orderItemId, quantity, reason, condition? }]`, `customerNotes?`, `evidenceMediaIds?`)
- **Response**: `201 Created` — `{ success: true, return: ReturnWithDetails }`
- **Verification**: Enforces 14-day return window from `order.delivered`, validates delivered quantities, checks final-sale exclusions, and calculates prorated refund estimates
- **Side Effect**: Emits `return.requested` via transactional outbox

### `GET /api/v1/returns`

- **Auth**: Authenticated User (`shouldBeUser`)
- **Query Params**: `page` (default 1), `limit` (default 20), `status?`
- **Response**: `{ items: ReturnSummary[], pagination: PaginationMeta }` — caller's returns scoped strictly by `x-user-id`

### `GET /api/v1/returns/:returnId`

- **Auth**: Authenticated User (owner) or Admin
- **Response**: `{ return: ReturnWithDetails }` — comprehensive return details including items, tracking, inspections, and refund status

### `DELETE /api/v1/returns/:returnId`

- **Auth**: Authenticated User (owner)
- **Response**: `{ success: true, message: "Return cancelled" }`
- **Condition**: Only returns in `REQUESTED` status can be cancelled by customers
- **Side Effect**: Emits `return.cancelled` via transactional outbox

### `POST /api/v1/returns/:returnId/evidence`

- **Auth**: Authenticated User (owner)
- **Body**: `AttachEvidenceSchema` (`mediaId`: string, `mediaUrl`: string, `mediaType`: "IMAGE" | "VIDEO", `description?`: string)
- **Response**: `201 Created` — `{ success: true, evidence: ReturnMedia }`

### `POST /api/v1/returns/:returnId/tracking`

- **Auth**: Authenticated User (owner)
- **Body**: `SubmitTrackingSchema` (`carrier`: string, `trackingNumber`: string, `shippedAt?`: string)
- **Response**: `{ success: true, shipment: ReturnShipment }`
- **Side Effect**: Transitions return status to `IN_TRANSIT`

### `GET /api/v1/admin/returns`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `page`, `limit`, `status`, `orderId`, `customerId`, `startDate`, `endDate`
- **Response**: `{ items: ReturnWithDetails[], pagination: PaginationMeta, statistics: ReturnKPIs }`

### `GET /api/v1/admin/returns/:returnId`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ return: ReturnWithDetails }`

### `POST /api/v1/admin/returns/:returnId/approve`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `ApproveReturnSchema` (`rmaNumber?`, `instructions?`, `estimatedRefundAmount?`)
- **Response**: `{ success: true, return: ReturnWithDetails }`
- **Side Effect**: Generates formal RMA, transitions to `APPROVED`, emits `return.approved` and `return.shipment.requested` (triggering `shipping-service` return label)

### `POST /api/v1/admin/returns/:returnId/reject`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `RejectReturnSchema` (`reason`: string, `notes?`: string)
- **Response**: `{ success: true, return: ReturnWithDetails }`
- **Side Effect**: Transitions to `REJECTED`, emits `return.rejected` (triggering customer notification email)

### `POST /api/v1/admin/returns/:returnId/inspect`

- **Auth**: Admin or Warehouse Inspector (`shouldBeAdmin`)
- **Body**: `RecordInspectionSchema` (`items`: `[{ returnItemId, condition, disposition, restockQuantity, scrapQuantity, notes? }]`)
- **Response**: `{ success: true, return: ReturnWithDetails, inspection: ReturnInspection }`
- **Disposition Options**: `RESTOCK_SELLABLE`, `RESTOCK_REFURBISHED`, `DAMAGED_SCRAP`, `RETURN_TO_VENDOR`
- **Side Effect**: Emits `return.inspection.completed` (restocking in `inventory-service`) and `return.refund.requested` (triggering Stripe refund SAGA in `payment-service`)

### `POST /api/v1/admin/returns/:returnId/refund/retry`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ success: true, message: "Refund retry initiated", return: ReturnWithDetails }`
- **Condition**: Permitted when return status is `REFUND_FAILED`
- **Side Effect**: Re-emits `return.refund.requested` to re-execute Stripe refund SAGA

### `GET /health`, `GET /ready`, `GET /metrics`

- **Auth**: Public / Scraper
- **Response**: Liveness probe, readiness probe (verifying MySQL `return_db` and Redis connectivity), and Prometheus metrics exposition.

---

## 15. Vendor Service (`:8020`)

### `POST /api/v1/vendors`

- **Auth**: User (`shouldBeUser`)
- **Body**: `CreateVendorSchema` (`legalName`, `tradeName?`, `country`, `registrationNumber?`, `taxIdentificationNumber?`)
- **Response**: `{ vendor: VendorWithProfile }`
- **Side Effect**: Emits `vendor.registered` Kafka event

### `GET /api/v1/vendors/me`

- **Auth**: User (`shouldBeUser`)
- **Response**: `{ vendor: VendorWithProfile | null }`

### `GET /api/v1/vendors/:id`

- **Auth**: User (`shouldBeUser`)
- **Response**: `{ vendor: VendorWithProfile }`

### `PATCH /api/v1/vendors/:id`

- **Auth**: User (`shouldBeUser`)
- **Body**: `UpdateVendorSchema` (`tradeName?`, `contactEmail?`, `contactPhone?`)
- **Response**: `{ vendor: VendorWithProfile }`

### `GET /api/v1/vendors/:id/business-profile`

- **Auth**: User (`shouldBeUser`)
- **Response**: `{ businessProfile: VendorBusinessProfile }`

### `PUT /api/v1/vendors/:id/business-profile`

- **Auth**: User (`shouldBeUser`)
- **Body**: `UpsertVendorBusinessProfileSchema` (`website?`, `businessAddress`, `supportEmail?`, `bankDetails?`)
- **Response**: `{ businessProfile: VendorBusinessProfile }`

### `POST /api/v1/vendors/:id/documents`

- **Auth**: User (`shouldBeUser`)
- **Body**: `UploadVendorDocumentSchema` (`documentType`, `mediaId`, `fileName?`, `metadata?`)
- **Response**: `{ document: VendorDocument }`
- **Side Effect**: Emits `vendor.document_uploaded` Kafka event

### `GET /api/v1/vendors/:id/documents`

- **Auth**: User (`shouldBeUser`)
- **Response**: `{ documents: VendorDocument[] }`

### `POST /api/v1/vendors/:id/verifications`

- **Auth**: User (`shouldBeUser`)
- **Body**: `RequestVerificationSchema` (`workflowType?`)
- **Response**: `{ verification: VendorVerification }`
- **Side Effect**: Transitions status to `PENDING_VERIFICATION`, emits `vendor.verification.requested`

### `GET /api/v1/admin/vendors`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `page`, `limit`, `status`, `search`
- **Response**: `{ items: VendorListItem[], total: number, page: number, totalPages: number }`

### `GET /api/v1/admin/vendors/verifications/pending`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ pending: VendorVerificationListItem[] }`

### `POST /api/v1/admin/vendors/:id/verify`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `AdminVerifyVendorSchema` (`decision`: `"APPROVE"` | `"REJECT"`, `rejectionReason?`, `reviewerNotes?`)
- **Response**: `{ success: true, vendor: VendorWithProfile }`
- **Side Effect**: Emits `vendor.verified` or `vendor.rejected` Kafka event (triggering `user-service` to promote `isSeller: true` on approval)

### `POST /api/v1/admin/vendors/:id/status`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `AdminUpdateVendorStatusSchema` (`status`: `"ACTIVE"` | `"SUSPENDED"` | `"BANNED"`, `reason?`)
- **Response**: `{ success: true, vendor: VendorWithProfile }`
- **Side Effect**: Emits `vendor.suspended` or `vendor.reactivated` Kafka event

---

## 16. Seller Service (`:8021`)

### `GET /api/v1/system-settings`

- **Auth**: Public
- **Response**: `{ isSellerEnabled: boolean, platformFeePercentage: number, requireVendorVerification: boolean, allowDirectStoreRegistration: boolean }`

### `GET /api/v1/admin/system-settings`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ settings: SystemSettings }`

### `PATCH /api/v1/admin/system-settings`

- **Auth**: Super Admin (`shouldBeAdmin`, verifies role `super_admin` or `isSuperAdmin: true`)
- **Body**: `UpdateSystemSettingsSchema` (`isSellerEnabled?`, `platformFeePercentage?`, `requireVendorVerification?`, `allowDirectStoreRegistration?`)
- **Response**: `{ success: true, settings: SystemSettings }`
- **Side Effect**: Updates database and invalidates Redis key `marketplace:system_settings`

### `GET /api/v1/admin/delegations`

- **Auth**: Super Admin or Manage Admin (`shouldBeAdmin`, verifies `super_admin` or `x-user-can-manage-sellers: true`)
- **Response**: `{ delegations: AdminDelegationItem[] }`

### `POST /api/v1/admin/delegations`

- **Auth**: Super Admin (`shouldBeAdmin`, strictly requires `super_admin` or `isSuperAdmin: true`)
- **Body**: `GrantDelegationSchema` (`adminUserId`, `scope`: `"manage_sellers"`, `notes?`)
- **Response**: `{ success: true, delegation: AdminDelegationItem }`

### `DELETE /api/v1/admin/delegations/:adminUserId/:scope`

- **Auth**: Super Admin (`shouldBeAdmin`, strictly requires `super_admin` or `isSuperAdmin: true`)
- **Response**: `{ success: true, message: "Delegation revoked" }`

### `POST /api/v1/sellers/login`

- **Auth**: Public
- **Body**: `{ email: string, password: string, rememberMe?: boolean }`
- **Response**: `{ success: true, token: string, userId: string, seller: { id, vendorId, storeName, slug, status }, user: { id, email, fullName, role } }`
- **Description**: Authenticates merchant store owners and delegated sub-account staff members across single or multi-store organizations. Issues an HS256 HMAC-SHA256 session token verified timing-safely by API Gateway and sets SSR session cookies.

### `POST /api/v1/sellers`

- **Auth**: User (`shouldBeUser`)
- **Body**: `CreateSellerSchema` (`vendorId`, `storeName`, `slug`, `contactEmail`, `contactPhone?`)
- **Response**: `{ seller: SellerWithStore }`
- **Side Effect**: Emits `seller.created` Kafka event (triggering `user-service` to promote `isSeller: true`)

### `GET /api/v1/sellers/me`

- **Auth**: User (`shouldBeUser`)
- **Response**: `{ sellers: SellerWithStore[] }`

### `GET /api/v1/sellers/:id/storefront` and `PATCH /api/v1/sellers/:id/storefront`

- **Auth**: Seller Staff or Admin (`requireSellerStaffOrAdmin`)
- **Body** (PATCH): `UpdateStorefrontSchema` (`name?`, `slug?`, `headline?`, `description?`, `vacationMode?`)
- **Response**: Storefront profile with associated public policies

### `GET /api/v1/sellers/:id/settings` and `PATCH /api/v1/sellers/:id/settings`

- **Auth**: Seller Staff or Admin (`requireSellerStaffOrAdmin`)
- **Body** (PATCH): `UpdateSellerSettingsSchema` (`autoFulfillOrders?`, `notifyOnLowStock?`, `vacationMode?`)
- **Response**: Updated `sellerSettings` configuration

### `GET /api/v1/sellers/:id/policies` and `PUT /api/v1/sellers/:id/policies`

- **Auth**: Seller Staff or Admin (`requireSellerStaffOrAdmin`)
- **Body** (PUT): `UpsertPolicySchema` (`policyType`, `title`, `content`)
- **Response**: List or updated policy record

### `GET /api/v1/sellers/:id/staff` and `POST /api/v1/sellers/:id/staff`

- **Auth**: Seller Staff or Admin (`requireSellerStaffOrAdmin`)
- **Body** (POST): `AddStaffSchema` (`userId`, `role`, `permissions?`)
- **Response**: List of staff members or created member

### `GET /api/v1/sellers/:id/performance`

- **Auth**: Seller Staff or Admin (`requireSellerStaffOrAdmin`)
- **Response**: `SellerPerformanceSnapshot` (ratings, fulfillments, cancellations, response rates)

### `GET /api/v1/storefronts/:slug`

- **Auth**: Public
- **Response**: `{ storefront: StorefrontPublicProfile }` (Served read-through cached via Redis `seller:v1:*`)

### `GET /api/v1/admin/sellers`

- **Auth**: Admin or Delegated Manage Admin (`shouldBeAdmin`, accepts Super Admin or `x-user-can-manage-sellers: true`)
- **Query Params**: `page`, `limit`, `status`, `search`
- **Response**: `{ items: SellerListItem[], total: number, page: number, totalPages: number }`

### `POST /api/v1/admin/sellers/:id/status`

- **Auth**: Admin or Delegated Manage Admin (`shouldBeAdmin`, accepts Super Admin or `x-user-can-manage-sellers: true`)
- **Body**: `AdminUpdateSellerStatusSchema` (`status`: `"ACTIVE"` | `"SUSPENDED"` | `"PENDING"` | `"TERMINATED"`, `reason?`)
- **Response**: `{ success: true, seller: SellerWithStore }`
- **Side Effect**: Emits `seller.activated` or `seller.suspended` Kafka event

---

## 23. Commission Service (`:8022`)

### `POST /api/v1/internal/commissions/quote`

- **Auth**: Zero-Trust Internal Secret (`x-internal-secret`)
- **Body**: `CommissionQuoteRequestSchema` (`orderId`, `currency`, `items: [{ itemId, sellerId, categoryId?, productId?, amount, quantity }]`)
- **Response**: `{ quoteId: string, orderId: string, currency: string, totalGross: number, totalCommission: number, netSellerAmount: number, lines: CommissionLineQuote[] }`
- **Side Effect**: Evaluates versioned tiered rules and publishes `commission.calculated` Kafka event.

### `GET /api/v1/internal/commissions/orders/:orderId`

- **Auth**: Zero-Trust Internal Secret (`x-internal-secret`)
- **Response**: `{ calculations: CommissionCalculationRecord[] }`

### `GET /api/v1/admin/commissions/plans`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ plans: CommissionPlanWithRules[] }`

### `POST /api/v1/admin/commissions/plans`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `CreateCommissionPlanSchema` (`name`, `description?`, `isDefault?`, `rules: [...]`)
- **Response**: `{ plan: CommissionPlanWithRules }`

### `PATCH /api/v1/admin/commissions/rules/:ruleId`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `UpdateCommissionRuleSchema` (`percentageFee?`, `fixedFee?`, `minCommission?`, `maxCommission?`, `isActive?`)
- **Response**: `{ rule: CommissionRule, newVersion: number }`
- **Side Effect**: Creates an immutable `commission_rule_versions` record for auditability.

### `GET /api/v1/admin/commissions/reports`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `startDate?`, `endDate?`, `sellerId?`
- **Response**: `{ totalGross: number, totalCommission: number, netPayable: number, count: number }`

---

## 24. Payout Service (`:8023`)

### `GET /api/v1/sellers/me/payouts`

- **Auth**: User / Seller (`shouldBeUser`, verified `sellerId`)
- **Query Params**: `page?`, `limit?`, `status?`
- **Response**: `{ payouts: PayoutRecord[], total: number }`

### `GET /api/v1/sellers/me/balance`

- **Auth**: User / Seller (`shouldBeUser`, verified `sellerId`)
- **Response**: `{ sellerId: string, availableBalance: number, pendingBalance: number, escrowBalance: number, reserveBalance: number, lifetimePaid: number, currency: string }`
- **Guarantee**: Authoritatively computed from balanced append-only double-entry ledger entries.

### `GET /api/v1/sellers/me/statements`

- **Auth**: User / Seller (`shouldBeUser`, verified `sellerId`)
- **Query Params**: `year?`, `month?`
- **Response**: `{ statements: SellerStatement[] }`

### `POST /api/v1/internal/payouts/schedule`

- **Auth**: Zero-Trust Internal Secret (`x-internal-secret`)
- **Body**: `SchedulePayoutBatchSchema` (`cutoffDate`, `currency`)
- **Response**: `{ batchId: string, payoutsScheduled: number, totalAmount: number }`
- **Side Effect**: Creates batch, generates ledger debit entries, and emits `payout.scheduled` Kafka events.

### `POST /api/v1/internal/payouts/reconcile`

- **Auth**: Zero-Trust Internal Secret (`x-internal-secret`)
- **Body**: `ReconcilePayoutRequestSchema` (`batchId?`, `payoutId?`, `providerTransactionId`, `providerStatus`, `reconciledAt`)
- **Response**: `{ success: true, status: string }`
- **Side Effect**: Emits `payout.reconciled` and `payout.completed` or `payout.failed` Kafka events.

### `GET /api/v1/admin/payouts`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `page?`, `limit?`, `status?`, `sellerId?`
- **Response**: `{ payouts: PayoutRecord[], total: number, page: number, totalPages: number }`

### `POST /api/v1/admin/payouts/:payoutId/retry`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ success: true, payout: PayoutRecord }`

---

## 26. Fraud Service (`:8024`)

### `POST /api/v1/internal/fraud/assess`

- **Auth**: Zero-Trust Internal Secret (`x-internal-secret`)
- **Body**: `AssessRiskRequestSchema` (`workflow`, `entityType`, `entityId`, `userId?`, `sellerId?`, `amount?`, `currency?`, `ipAddress?`, `userAgent?`, `deviceFingerprint?`, `metadata?`)
- **Response**: `AssessRiskResponseSchema` (`assessmentId`, `workflow`, `entityId`, `riskScore`, `decision`, `triggeredRules`, `signals`, `caseId?`, `failModeUsed`, `latencyMs`, `createdAt`)
- **Side Effect**: Emits `fraud.assessment.completed`, and if risk threshold breached, emits `fraud.risk.detected` and `fraud.case.created`.

### `GET /api/v1/internal/fraud/assessments/:id`

- **Auth**: Zero-Trust Internal Secret (`x-internal-secret`)
- **Response**: Full `RiskAssessmentRecord` with linked signals and evaluation logs.

### `GET /api/v1/admin/fraud/cases`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `status?`, `priority?`, `workflow?`, `limit?`, `offset?`
- **Response**: `{ cases: FraudCaseRecord[], total: number }`

### `POST /api/v1/admin/fraud/cases/:id/review`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `ReviewFraudCaseSchema` (`decision`: `APPROVE` | `BLOCK` | `DISMISS`, `notes`, `analystId`)
- **Response**: `{ success: true, case: FraudCaseRecord }`
- **Side Effect**: Emits `fraud.case.resolved` Kafka event.

### `GET /api/v1/admin/fraud/rules`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `workflow?`, `isActive?`
- **Response**: `{ rules: FraudRuleRecord[], total: number }`

### `POST /api/v1/admin/fraud/rules`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `CreateFraudRuleSchema` (`ruleCode`, `name`, `description?`, `workflow`, `scoreDelta`, `action`, `conditions`, `failMode`)
- **Response**: `{ success: true, rule: FraudRuleRecord }`

### `PATCH /api/v1/admin/fraud/rules/:id/toggle`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `{ isActive: boolean }`
- **Response**: `{ success: true, rule: FraudRuleRecord }`

### `GET /api/v1/admin/fraud/metrics`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: Aggregated fraud KPIs (`totalAssessments`, `totalCases`, `openCases`, `blockRate`, `reviewRate`, `averageLatencyMs`).

---

## Support Service (`support-service`, `:8025`)

### `POST /api/v1/support/tickets`

- **Auth**: User (`shouldBeUser`)
- **Body**: `CreateTicketSchema` (`subject`, `description`, `categoryCode`, `priority?`, `orderId?`, `returnId?`, `attachments?`)
- **Response**: `{ success: true, data: Ticket }`
- **Side Effect**: Emits `support.ticket.created` Kafka event, registers SLA deadlines, broadcasts via Socket.IO.

### `GET /api/v1/support/tickets`

- **Auth**: User (`shouldBeUser`)
- **Query Params**: `status?`, `priority?`, `search?`, `limit?`, `offset?`
- **Response**: `{ success: true, total: number, items: Ticket[] }`
- **Scope**: Scoped strictly to authenticated user's tickets.

### `GET /api/v1/support/tickets/:id`

- **Auth**: User (`shouldBeUser`)
- **Response**: `{ success: true, data: Ticket }`
- **Note**: Redacts `isInternalNote: true` messages for customer privacy and security.

### `POST /api/v1/support/tickets/:id/messages`

- **Auth**: User (`shouldBeUser`)
- **Body**: `AddTicketMessageSchema` (`content`, `attachments?`)
- **Response**: `{ success: true, data: TicketMessage }`
- **Side Effect**: Sets ticket status to `WAITING_ON_AGENT` and broadcasts message via Socket.IO.

### `PATCH /api/v1/support/tickets/:id`

- **Auth**: User (`shouldBeUser`)
- **Body**: `UpdateTicketSchema` (`status?`, `priority?`)
- **Response**: `{ success: true, data: Ticket }`

### `GET /api/v1/support/categories`

- **Auth**: Optional / Authenticated
- **Response**: `{ success: true, data: TicketCategory[] }`

### `GET /api/v1/admin/support/tickets`

- **Auth**: Admin (`shouldBeAdmin`)
- **Query Params**: `status?`, `priority?`, `categoryCode?`, `assignedTeam?`, `assignedAgentId?`, `search?`, `limit?`, `offset?`
- **Response**: `{ success: true, total: number, items: Ticket[] }`

### `GET /api/v1/admin/support/tickets/:id`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ success: true, data: Ticket }`
- **Note**: Includes staff-only internal notes, assignment logs, and audit history.

### `POST /api/v1/admin/support/tickets/:id/assign`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `AssignTicketSchema` (`assignedTo`, `assignedTeam?`, `notes?`)
- **Response**: `{ success: true, data: { ticket: Ticket, assignment: TicketAssignment } }`
- **Side Effect**: Emits `support.ticket.assigned` Kafka event, broadcasts to agent queue.

### `POST /api/v1/admin/support/tickets/:id/escalate`

- **Auth**: Admin (`shouldBeAdmin`)
- **Body**: `EscalateTicketSchema` (`escalationReason`, `targetTeam?`, `priority?`)
- **Response**: `{ success: true, data: Ticket }`
- **Side Effect**: Emits `support.ticket.updated` Kafka event.

### `GET /api/v1/admin/support/sla-policies`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ success: true, data: TicketSlaPolicy[] }`

### `GET /api/v1/admin/support/analytics`

- **Auth**: Admin (`shouldBeAdmin`)
- **Response**: `{ success: true, data: SupportAnalytics }` (total tickets, status/priority breakdown, team breakdown, SLA breach rate, resolution duration, agent workloads).

### `POST /api/v1/support/ai/chat`

- **Auth**: Public (rate-limited per identity at the gateway and in-service)
- **Body**: `AiSupportMessageSchema` (`message`, `history?`, `orderId?`, `context?`, `conversationId?`)
- **Response**: `{ success: true, data: AiSupportResponse }` (`answer`, `intent`, `confidence`, `sources?`, `canEscalate`, `suggestedAction?`, `provider?`, `model?`, `cached?`, `degraded?`, `promptVersion?`, `conversationId?`, `usage?`)
- **Errors**: `429 AI_RATE_LIMITED` / `AI_QUOTA_EXCEEDED` with `Retry-After` header; `400 VALIDATION_ERROR` for schema violations.
- **Behavior**: Safety screening (prompt-injection block) → KB retrieval → cache/single-flight → multi-provider LLM with fallback → output sanitization → graceful degradation to the deterministic knowledge base on any provider failure.

### `POST /api/v1/support/ai/chat/stream`

- **Auth**: Public (same limits as `/chat`)
- **Body**: `AiSupportMessageSchema`
- **Response**: `text/event-stream` with `data: <AiSupportStreamEvent>` frames:
  - `{ type: "meta", conversationId, provider, model, intent, promptVersion }`
  - `{ type: "delta", text }`
  - `{ type: "done", response: AiSupportResponse }`
  - `{ type: "error", code, message, retryAfterSeconds? }`
- **Errors**: `429` JSON with `Retry-After` (or SSE `error` event if headers already flushed).

### `GET /api/v1/admin/support/ai/metrics`

- **Auth**: Admin (`AuthGuard` + `AdminGuard`; admin JWT at gateway)
- **Response**: `{ success: true, data: AiSupportMetrics }` (totalInquiries, autoResolved, escalatedToTicket, autoResolutionRate, averageConfidence, intentBreakdown, providerBreakdown, totalTokens, estimatedCostUsd, recentInquiries with redacted queries).

### `GET /api/v1/admin/support/ai/mlops/status`

- **Auth**: Admin (`AuthGuard` + `AdminGuard`; admin JWT at gateway)
- **Response**: `{ success: true, data: AiSupportMlopsStatus }` (service, modelVersion, driftStatus, totalInferences, averageLatencyMs, baselineConfidence, activeProviders, promptVersion, totalTokens, estimatedCostUsd, cacheHits).

---

## Chat Service (`apps/chat-service` :8026)

### `POST /api/v1/chat/conversations`

- **Auth**: User (`requireAuth`)
- **Headers**: `Idempotency-Key` (recommended)
- **Body**: `CreateConversationSchema` (`type`, `title?`, `sellerId?`, `orderId?`, `ticketId?`, `participantUserIds`, `initialMessage?`, `metadata?`)
- **Response**: `201 Created` with `ChatConversation`
- **Side Effect**: Emits `chat.conversation.created` Kafka event, notifies participants.

### `GET /api/v1/chat/conversations`

- **Auth**: User / Admin (`requireAuth`)
- **Query Params**: `type?`, `status?`, `sellerId?`, `ticketId?`, `orderId?`, `search?`, `limit?`, `offset?`
- **Response**: `200 OK` with `{ total: number, items: ChatConversation[] }`
- **Security**: Regular users only see conversations where they are participants; admins with `isAdmin` flag can inspect system conversations.

### `GET /api/v1/chat/conversations/:id`

- **Auth**: User / Admin (`requireAuth`)
- **Response**: `200 OK` with `ChatConversation` (including participants)
- **Security**: Strict participant check (`HTTP 403 Forbidden` if user is not in thread).

### `GET /api/v1/chat/conversations/:id/messages`

- **Auth**: User / Admin (`requireAuth`)
- **Query Params**: `limit?`, `beforeMessageId?`, `afterMessageId?`
- **Response**: `200 OK` with `{ total: number, items: ChatMessage[] }`
- **Security**: Enforces conversation membership.

### `POST /api/v1/chat/conversations/:id/messages`

- **Auth**: User / Admin (`requireAuth`)
- **Headers**: `Idempotency-Key` (recommended)
- **Body**: `SendMessageSchema` (`content`, `messageType?`, `replyToMessageId?`, `attachments?`, `metadata?`)
- **Response**: `201 Created` with `ChatMessage`
- **Side Effect**: Broadcasts to Socket.IO room `conv:{id}`, emits `chat.message.created` Kafka event.

### `POST /api/v1/chat/conversations/:id/messages/read`

- **Auth**: User (`requireAuth`)
- **Body**: `MarkReadSchema` (`messageId?`)
- **Response**: `200 OK` with `{ success: true, unreadCount: number }`
- **Side Effect**: Updates participant `lastReadAt` and resets `unreadCount`.

### `POST /api/v1/chat/messages/:messageId/report`

- **Auth**: User (`requireAuth`)
- **Body**: `ReportMessageSchema` (`reason`, `category`)
- **Response**: `201 Created` with `{ success: true, reportId: string }`
- **Side Effect**: Flags message in DB, emits `chat.message.reported` Kafka event.

### `POST /api/v1/chat/users/:userId/block`

- **Auth**: User / Admin (`requireAuth`)
- **Body**: `BlockUserSchema` (`reason?`)
- **Response**: `201 Created` with `{ success: true, blockId: string }`
- **Side Effect**: Prevents future messages between the two parties.

### `GET /api/v1/chat/presence/:userId`

- **Auth**: User / Admin (`requireAuth`)
- **Response**: `200 OK` with `{ userId: string, status: "ONLINE" | "OFFLINE" | "AWAY", lastSeenAt: string }`
- **Description**: Fast on-demand cached presence query against Redis, avoiding WebSocket broadcast polling.

### Socket.IO Real-Time Gateway (`ws://localhost:8026`)

- **Events Emitted by Client**:
  - `conversation:join` (`{ conversationId }`)
  - `conversation:leave` (`{ conversationId }`)
  - `message:send` (`SocketSendMessagePayload`)
  - `typing:start` (`{ conversationId }`)
  - `typing:stop` (`{ conversationId }`)
  - `presence:update` (`{ status }`)
- **Events Broadcast by Server**:
  - `message:created` (`ChatMessage`)
  - `typing:indicator` (`{ conversationId, userId, isTyping }`)
  - `message:read` (`SocketMessageReadPayload`)
  - `presence:updated` (`SocketPresencePayload`)

---

## 20. User Service (`:8012`)

Gateway prefix: `/api/v1/users` (all `/me` routes require a verified Clerk user token; `/admin/*` requires admin).

### `GET /api/v1/users/me/export`

- **Auth**: User (`shouldBeUser`)
- **Response**: `200 OK` JSON attachment (`Content-Disposition: attachment; filename="larekmart-data-export-<authUserId>.json"`, `Cache-Control: no-store`) containing `exportedAt`, `regulation`, `format`, `scope` (`included` / `excluded` / `note`), `account`, `profile`, `addresses`, `preferences`, and `settings`. `404` when the account does not exist.
- **Description**: GDPR Art. 15 (access) / Art. 20 (portability) self-service export of user-service-owned data. Fields are picked explicitly so internal-only columns never leak. Data owned by other services (orders, payments, cart, wishlist, reviews, support, chat, returns, analytics) is available via those services' authenticated APIs.

### Account, Profile & Preferences

- `GET | PATCH | DELETE /api/v1/users/me` — read/update account or request deletion (`DEACTIVATED` + `user.deletion_requested`).
- `GET | PATCH /api/v1/users/me/profile` — customer profile.
- `GET | POST /api/v1/users/me/addresses`, `GET | PATCH | DELETE /api/v1/users/me/addresses/:addressId` — saved addresses.
- `GET | PATCH /api/v1/users/me/preferences` — locale, currency, marketing and notification preferences.
- `GET | PATCH /api/v1/users/me/settings` — privacy and notification settings.
- `GET /api/v1/users/admin/users`, `GET /api/v1/users/admin/users/:id`, `PATCH /api/v1/users/admin/users/:id/status` — admin user management.
- `GET /health`, `GET /ready`, `GET /metrics` — probes and Prometheus metrics.

---

## 21. API Gateway Administration (`:8080`)

Centralized edge routing, operations, and dynamic runtime governance endpoints.

### `GET /api/v1/admin/feature-flags`

- **Auth**: Admin (`requireAdmin`)
- **Response**: `{ success: true, count: number, data: FeatureFlagDefinition[] }`
- **Description**: Lists all dynamic feature flags stored in Redis.

### `GET /api/v1/admin/feature-flags/:key`

- **Auth**: Admin (`requireAdmin`)
- **Response**: `{ success: true, data: FeatureFlagDefinition }`
- **Description**: Retrieves single feature flag definition by key.

### `POST /api/v1/admin/feature-flags`

- **Auth**: Admin (`requireAdmin`)
- **Body**: `FeatureFlagDefinition` (`key`, `enabled`, `defaultValue`, `variations?`, `rules?`, `rollout?`, `description?`)
- **Response**: `200 OK` with `{ success: true, message: string, data: FeatureFlagDefinition }`
- **Side Effect**: Persists flag to Redis and broadcasts invalidation over `ff:global:events:invalidation`.

### `PATCH /api/v1/admin/feature-flags/:key/toggle`

- **Auth**: Admin (`requireAdmin`)
- **Body**: `{ enabled: boolean }`
- **Response**: `200 OK` with `{ success: true, message: string, enabled: boolean }`

### `PATCH /api/v1/admin/feature-flags/:key/rollout`

- **Auth**: Admin (`requireAdmin`)
- **Body**: `{ percentage: number }` (0 to 100)
- **Response**: `200 OK` with `{ success: true, message: string, percentage: number }`

### `DELETE /api/v1/admin/feature-flags/:key`

- **Auth**: Admin (`requireAdmin`)
- **Response**: `200 OK` with `{ success: true, message: string }`

### `POST /api/v1/admin/feature-flags/:key/evaluate`

- **Auth**: Admin (`requireAdmin`)
- **Body**: `{ context?: EvaluationContext, defaultValue?: any }`
- **Response**: `200 OK` with `{ success: true, data: EvaluationResult }`
- **Description**: Simulates/tests how a feature flag evaluates under arbitrary user/attribute contexts.

### `GET /api/v1/admin/dlq/topics`

- **Auth**: Admin (`requireAdmin`)
- **Response**: `{ success: true, topics: DlqTopicSummary[] }`
- **Description**: Returns all dead-letter topics with live backlog counts.

### `POST /api/v1/admin/dlq/replay`

- **Auth**: Admin (`requireAdmin`)
- **Body**: `{ recordId, dlqTopic, partition, offset, targetTopic?, modifiedPayload? }`
- **Response**: `200 OK` with `{ success: true, message: string }`
- **Description**: Safely replays a dead-letter message with provenance tracking headers.

### `GET /api/v1/admin/canary/runs`

- **Auth**: Admin (`requireAdmin`)
- **Query**: `scenario` (`read` | `checkout`), `limit` (default: 50)
- **Response**: `200 OK` with `{ success: true, count: number, data: CanaryProbeRun[] }`
- **Description**: Fetches recent synthetic health probe runs and step waterfalls from Redis.

### `GET /api/v1/admin/canary/sla`

- **Auth**: Admin (`requireAdmin`)
- **Response**: `200 OK` with `{ success: true, data: { read: CanarySlaStats, checkout: CanarySlaStats } }`
- **Description**: Returns rolling SLA uptime percentages, average/P95 latencies, and consecutive failure counts.

### `POST /api/v1/admin/canary/trigger`

- **Auth**: Admin (`requireAdmin`)
- **Body**: `{ scenario?: "read" | "checkout" }`
- **Response**: `200 OK` with `{ success: true, message: string, data: CanaryProbeRun }`
- **Description**: Triggers an immediate on-demand synthetic canary journey verification.

### `POST /api/v1/telemetry/client-errors`

- **Auth**: Public (rate limit: 30 requests/min per client IP)
- **Body** (strict JSON, max 32 KB): `{ app: "client" | "admin" | "seller", message: string (1-1000), name?, stack?, componentStack?, digest?, path?, release?, occurredAt? }`
- **Response**: `202 Accepted` with `{ success: true, requestId }`; `400 Bad Request` on schema violation; `413` when over 32 KB
- **Side Effect**: Redacts bearer tokens/JWTs, logs structured `Client runtime error reported`, increments `gateway_client_errors_total{app,kind}`
- **Description**: First-party browser error ingest used by storefront and admin error boundaries. See `docs/OBSERVABILITY.md` and `docs/runbooks/client-error-telemetry.md`.

---

## 14-Service Operational & Intelligence Extensions (v2.1)

| Service                  | New Endpoints / Capabilities                                                                                                                                                                                                                   |
| :----------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `order-service`          | `POST /orders/:id/split`, `POST /orders/:id/partial-fulfillment`, `GET /orders/:id/fulfillments`, `POST/GET /orders/:id/backorders`, `POST/GET /orders/:id/amendments`                                                                         |
| `payment-service`        | `POST /api/v1/payments/providers/intent` (Stripe/JazzCash/EasyPaisa/COD), `POST /api/v1/payments/reconcile`, `GET /api/v1/payments/reconcile/summary`, `POST /api/v1/payments/cod/{collect,remit}`, `GET /api/v1/payments/cod/:orderId`        |
| `inventory-service`      | `POST/GET /api/v1/inventory/transfers`, `POST/GET /api/v1/inventory/cycle-counts`, `PUT /api/v1/inventory/safety-stock`, `GET /api/v1/inventory/safety-stock/:productId`                                                                       |
| `shipping-service`       | `POST/GET /api/v1/shipping/shipments/:id/attempts`, `GET /api/v1/shipping/couriers/performance`, `POST /api/v1/shipping/return-pickups`, `PATCH /api/v1/shipping/return-pickups/:id`                                                           |
| `pricing-service`        | `PUT /api/v1/prices/floors`, `POST /api/v1/prices/floors/validate`, `POST /api/v1/prices/experiments`, `GET /api/v1/prices/experiments/:id/assign`, `POST /api/v1/prices/approvals/bulk`, `POST /api/v1/prices/approvals/:id/review`           |
| `promotion-service`      | `POST /api/v1/promotions/attribution`, `GET /api/v1/promotions/:campaignId/analytics`, `PUT/GET /api/v1/promotions/:campaignId/stacking-policy`, `POST /api/v1/promotions/:campaignId/forecast`                                                |
| `seller-service`         | `POST /api/v1/sellers/:sellerId/sla-scorecard`, `POST/GET /api/v1/sellers/:sellerId/staff-audit`                                                                                                                                               |
| `vendor-service`         | `GET /api/v1/vendors/:vendorId/kyb/expiration`, `POST/GET /api/v1/vendors/:vendorId/kyb/renewals`                                                                                                                                              |
| `fraud-service`          | `POST /api/v1/internal/fraud/ato/assess`, `GET /api/v1/internal/fraud/devices/{fingerprint}`                                                                                                                                                   |
| `review-service`         | `POST /api/v1/reviews/quality/evaluate`, `POST /api/v1/reviews/moderation/image`                                                                                                                                                               |
| `search-service`         | `PUT/GET /api/v1/search/merchandising/rules`, `POST/GET /api/v1/search/analytics/zero-results`                                                                                                                                                 |
| `recommendation-service` | `POST /api/v1/recommendations/experiments`, `GET /api/v1/recommendations/experiments/{id}/assign`, `POST /api/v1/recommendations/experiments/{id}/attribution`, `GET /api/v1/recommendations/experiments/{id}/results`                         |
| `notification-service`   | `FrequencyDigestManager` (hourly/daily caps, digest queue, retry visibility) in `internal/services/digest_frequency.go`                                                                                                                        |
| `analytic-service`       | `GET /analytics/insights` (cohort retention, funnel conversion, seller profitability) in `internal/handlers/insights.go`; `GET/POST /analytics/unique-views` (Redis HyperLogLog unique viewer tracking) in `internal/handlers/unique_views.go` |

## Gateway Topology Headers (Cells & Multi-Region)

`api-gateway` resolves region routing before cell routing and strips all client-supplied topology headers (`x-cell-id`, `x-region`) on ingress. Downstream services receive only gateway-resolved values:

- **`x-cell-id`** — injected when `CELLS_ENABLED=true` from the validated `CELL_ROUTING_TABLE` / `CELL_ROUTING_TABLE_PATH`; Prometheus records `gateway_cell_routed_requests_total{cell,service}` and cross-cell operations reconcile through the cell reconciler. See `docs/CELL-ARCHITECTURE.md`.
- **`x-region`** — injected from the validated `REGION_ROUTING_TABLE` / `REGION_ROUTING_TABLE_PATH` (active-passive or opt-in active-active); Prometheus records `gateway_region_routed_requests_total{region,service,role,failover}`. See `docs/MULTI-REGION-DR.md`.
- **Safety headers** — existing gateway headers (`x-request-id`, `x-force-primary` for LSN read-your-writes, verified identity headers) are unchanged; cell/region headers are never trusted from clients.
