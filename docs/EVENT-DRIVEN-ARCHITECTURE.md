,,,m# Event-driven architecture

Backend services in Larekmart integrate **only** through Kafka. This document is the
contract registry: every topic, its payload, who produces it, and who consumes it.
When you change a payload you must update this file, `@repo/types`, the producer, and
every consumer together.

## Infrastructure & Version Compatibility Matrix

Larekmart runs **ZooKeeper-less KRaft** Apache Kafka **3.8.0** across all environments so local development, CI, staging, and Kubernetes share the same protocol and replication semantics:

| Environment                                                                | Topology                                                                            | Image / Operator                                               | Replication & ISR               | Topic Provisioning                                                                                                                                                 |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local (`packages/kafka/docker-compose.yml`)                                | 3-node KRaft (`127.0.0.1:9094-9096`) + Kafka UI (`127.0.0.1:8080`)                  | `apache/kafka:3.8.0` + `provectuslabs/kafka-ui:v0.7.2`         | `RF=3`, `min.insync.replicas=2` | Explicit (`KAFKA_AUTO_CREATE_TOPICS_ENABLE=false`); run `pnpm --filter @repo/kafka topics:init`                                                                    |
| Root Compose (`docker-compose.yml` / `docker/kafka/Dockerfile`)            | 3-node KRaft (`kafka`, `kafka-broker-2`, `kafka-broker-3`)                          | `apache/kafka:3.8.0`                                           | `RF=3`, `min.insync.replicas=2` | Dedicated topic initializer (`init-topics.ts`)                                                                                                                     |
| Kubernetes (`infrastructure/kubernetes/base/messaging/kafka-cluster.yaml`) | 3-node Strimzi KRaft (`kafka-cluster-kafka-bootstrap.kafka.svc.cluster.local:9092`) | Strimzi Kafka `3.8.0` (`inter.broker.protocol.version: "3.8"`) | `RF=3`, `min.insync.replicas=2` | Explicit (`auto.create.topics.enable: "false"`); KEDA scales `email-service`, `notification-service`, and `analytic-service` against the Strimzi bootstrap service |

Start the standalone local cluster with:

```bash
docker compose -f packages/kafka/docker-compose.yml up -d
pnpm --filter @repo/kafka topics:init
```

The client is created with `createKafkaClient(<serviceName>)` (`packages/kafka/src/client.ts`), which resolves brokers from `KAFKA_BROKERS` (defaulting to `localhost:9094,localhost:9095,localhost:9096`) and isolates the Node 20+ KafkaJS 2.x compatibility shim in `packages/kafka/src/kafkajs-compat.ts` (version-gated to `2.x`, opt-out via `KAFKAJS_DISABLE_NODE20_PATCH=true`).

## Conventions

- **Topic naming:** `<entity>.<past-tense-event>` — `product.created`, `payment.successful`.
- **Payload envelope:** producers always send `{ value: <payload> }`. `@repo/kafka`'s
  `producer.send(topic, message)` JSON-stringifies the object, and the consumer parses it,
  so handlers receive that same object and read **`message.value`**.

  ```ts
  // producer
  producer.send("order.created", { value: { email, amount, status } });

  // consumer
  consumer.subscribe([
    {
      topicName: "order.created",
      topicHandler: async (message) => {
        const { email, amount, status } = message.value;
      },
    },
  ]);
  ```

- **Consumer groups:** one per service (`<service>-group`, or `email-service` for
  `email-service`). A topic is subscribed once per consumer instance.
- **Explicit replay policy (`fromBeginning`):** Subscriptions default to `fromBeginning: false` (overridable via `KAFKA_FROM_BEGINNING=true`, consumer-level `ConsumerRetryOptions.fromBeginning`, or per-topic `fromBeginning: true`) so new side-effecting business consumer groups do not accidentally replay retained historical payment, inventory, or order events. Read-model rebuilders and backfill workers opt in explicitly. All handlers must still be idempotent for at-least-once delivery.
- **Topic provisioning consolidation:** `autoCreateTopics` defaults to `false` in `NODE_ENV=production` so application consumers fail fast if required topics were not provisioned by `init-topics.ts` or Strimzi `KafkaTopic` manifests. In non-production dev/test environments, fallback creation queries `admin.describeCluster()` and applies the shared `getTopicReplicationFactor(brokerCount)` + `getTopicConfigEntries(rf)` policy (`RF=3`, `min.insync.replicas=2` on 3-broker clusters — never hardcoded `RF=1`).
- **Failure handling, DLQ Durability & Offset Safety:** Both single-message (`eachMessage`) and micro-batch (`eachBatch`) consumers in `@repo/kafka` enforce a strict durability invariant: **offsets NEVER advance until either the handler succeeds OR the message is durably persisted to `<topic>.dlq`**.
  - Malformed JSON (`SyntaxError`) or deterministic schema validation errors (`ZodError`, `ValidationError`) bypass retries on attempt 1 and route immediately to `<topic>.dlq` in both single and batch paths.
  - Transient errors retry with exponential backoff (1s, 2s, 4s) before routing to `<topic>.dlq` with diagnostic headers (`x-original-topic`, `x-error-message`, `x-is-poison-pill`, `x-attempt-count`).
  - If DLQ publishing fails (or `enableDlq: false`), the error propagates directly out of `eachMessage` / `eachBatch` before `resolveOffset` or `commitOffsetsIfNecessary`, preventing silent message loss.
- **Order Checkout Saga Durability & Reconciliation (`order-service` + `@repo/order-db`):**
  - `Order.paymentSessionId` enforces a MongoDB partial unique index (`{ paymentSessionId: 1 }`, `unique: true`, `partialFilterExpression: { paymentSessionId: { $type: "string" } }`) with atomic `E11000` duplicate-key recovery in `createOrder()` (allowing unlimited `null` COD orders while eliminating concurrent duplicate-order races).
  - Early `inventory.stock.sold` and `tax.calculation.completed` confirmations arriving before order creation are durably persisted to the MongoDB `SagaEarlyAck` inbox (with State Redis as a best-effort fast cache only). All saga handlers propagate retryable DB/outbox errors to Kafka so confirmations are never silently dropped.
  - Before the 60s timeout sweeper (`processPendingConfirmationTimeouts`) triggers compensation/refund, `reconcilePendingOrder()` checks durable `SagaEarlyAck` records and promotes orders whose confirmations already arrived straight to `confirmed`.
- **Real-Time CDC Outbox Streaming (Debezium Server):** In transactional relational databases (`inventory_db`, `payout_db`), events are persisted atomically to an `outbox_events` table (`aggregatetype`, `aggregateid`, `type`, `payload`) inside the primary business transaction. A lightweight, standalone Debezium Server container (`docker-compose.cdc.yml`) streams WAL changes via PostgreSQL logical replication (`pgoutput`). The Debezium Outbox Event Router SMT intercepts rows, routes the clean JSON payload to the Kafka topic designated by `type`, and partitions records by `aggregateid`, delivering sub-5ms event dispatch with zero polling overhead or database table locks.
- **Distributed Tracing (W3C Trace Context) & Outbox Trace Continuity:** Producers in `@repo/kafka` automatically inject active OpenTelemetry trace context headers (`traceparent`, `x-correlation-id`) into Kafka record headers. In transactional outbox services (`order-service`), `OutboxEvent` documents preserve these transport headers during checkout; when asynchronous background sweepers publish events to Kafka, `publishOutboxEvent` runs within `runWithTraceContext` and forwards the original headers. Consumer wrappers extract these headers and link span contexts, establishing continuous trace lineage from the customer's checkout HTTP request through the outbox, across Kafka message queues, to downstream consumer workers in Grafana Tempo.
- **Event Consumer Idempotency:** Consumers enforce deduplication using `@repo/redis`'s atomic helper `claimEventIdempotency(redisClient, eventId, ttlSeconds)`. By executing `SET idempotency:event:{eventId} 1 EX {ttl} NX`, only the first consumer invocation proceeds to process the event, neutralizing Kafka at-least-once duplicate deliveries without redundant database lookups.
- **Kafka Schema Registry & Wire-Format Serialization (Karapace):** Strict contract evolution is governed by Karapace Schema Registry (`docker-compose.schema-registry.yml`, host :8082 / container :8081). Producers encode payloads using the Confluent Wire Format (Magic Byte `0x00` + 4-byte big-endian Schema ID + JSON/Avro payload). Consumer wrappers in `@repo/kafka` detect the wire format header and deserialize payloads dynamically with fallback to plain JSON. Compatibility modes (`BACKWARD`, `FULL`) prevent breaking schema alterations, with schemas visually inspectable in `kafka-ui`.

## Topic registry

| Topic                                            | Producer                   | Consumer(s)                                                                                                                                                                | Payload (`message.value`)                                                                                                                                                                                                                                                           |
| ------------------------------------------------ | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| `product.created`                                | product-service            | payment-service, analytic-service, search-service, catalog-service                                                                                                         | `ProductCreatedPayload` (superset of `StripeProductType`)                                                                                                                                                                                                                           |
| `product.updated`                                | product-service            | search-service, catalog-service                                                                                                                                            | `ProductType`, or `ProductCreatedPayload` on a backfill replay                                                                                                                                                                                                                      |
| `product.deleted`                                | product-service            | payment-service, analytic-service, search-service, catalog-service                                                                                                         | `number` (the product id)                                                                                                                                                                                                                                                           |
| `category.created`                               | product-service            | catalog-service                                                                                                                                                            | `CategoryEventPayload` (`{ id, name, slug }`)                                                                                                                                                                                                                                       |
| `category.updated`                               | product-service            | catalog-service                                                                                                                                                            | `CategoryEventPayload` (`{ id, name, slug }`)                                                                                                                                                                                                                                       |
| `category.deleted`                               | product-service            | catalog-service                                                                                                                                                            | `number` (the category id)                                                                                                                                                                                                                                                          |
| `user.created`                                   | auth-service               | email-service, analytic-service, notification-service                                                                                                                      | `{ username: string, email: string }`                                                                                                                                                                                                                                               |
| `order.created`                                  | order-service              | email-service, analytic-service, notification-service, recommendation-service, promotion-service, tax-service, fraud-service                                               | `{ orderId: string, userId: string, email: string, amount: number, status: "pending_confirmation" \| "confirmed" \| "success" \| "failed", products: { name: string, quantity: number, price: number }[], reservationId?: string, couponCode?: string, taxCalculationId?: string }` |
| `order.confirmed`                                | order-service              | cart-service, shipping-service, notification-service, analytic-service                                                                                                     | `OrderConfirmedPayload` (`{ orderId, userId, email, amount, paymentSessionId, reservationId, products, confirmedAt }`)                                                                                                                                                              |
| `order.cancelled`                                | order-service              | shipping-service, promotion-service, notification-service, analytic-service, tax-service, inventory-service                                                                | `OrderCancelledPayload` (`{ orderId, userId, reason, cancelledAt }`)                                                                                                                                                                                                                |
| `payment.successful`                             | payment-service            | order-service, analytic-service, notification-service, inventory-service, recommendation-service, fraud-service                                                            | `{ sessionId, referenceId, reservationId, userId, email, amount, status, products: { name, quantity, price }[] }`                                                                                                                                                                   |
| `payment.failed`                                 | payment-service            | inventory-service, order-service, analytic-service, fraud-service                                                                                                          | `PaymentFailedPayload` (`{ sessionId?, paymentIntentId?, referenceId?, cartId?, reservationId?, userId?, reason, timestamp }`)                                                                                                                                                      |
| `payment.refund.requested`                       | order-service              | payment-service                                                                                                                                                            | `PaymentRefundRequestedPayload` (`{ orderId, paymentSessionId, amount, reason, userId, requestedAt }`)                                                                                                                                                                              |
| `payment.refund.completed`                       | payment-service            | order-service                                                                                                                                                              | `PaymentRefundCompletedPayload` (`{ orderId, refundId, paymentSessionId, amount, status, completedAt }`)                                                                                                                                                                            |
| `notification.dispatch`                          | any backend service        | notification-service                                                                                                                                                       | `{ userId, type, title, body, email, phone, metadata }`                                                                                                                                                                                                                             |
| `email.dispatch`                                 | notification-service       | email-service                                                                                                                                                              | `{ email, subject, text, html, context }`                                                                                                                                                                                                                                           |
| `inventory.created`                              | inventory-service          | none yet                                                                                                                                                                   | `InventoryChangedPayload`                                                                                                                                                                                                                                                           |
| `inventory.reservation.requested`                | inventory-service          | inventory-service (batch worker)                                                                                                                                           | `InventoryReservationRequestedPayload` (`{ productId, variantId, warehouseId, quantity, referenceType, referenceId, userId, expiresAt, requestedAt }`)                                                                                                                              |
| `inventory.reserved`                             | inventory-service          | none yet                                                                                                                                                                   | `InventoryChangedPayload` + reservation fields                                                                                                                                                                                                                                      |
| `inventory.reservation.confirmed`                | inventory-service          | none yet                                                                                                                                                                   | `InventoryChangedPayload` + reservation fields                                                                                                                                                                                                                                      |
| `inventory.reservation.failed`                   | inventory-service          | order-service                                                                                                                                                              | `InventoryReservationFailedPayload` (`{ reservationId, referenceId, reason, details, occurredAt }`)                                                                                                                                                                                 |
| `inventory.reservation.cancelled`                | order-service              | inventory-service                                                                                                                                                          | `InventoryReservationCancelledPayload` (`{ orderId, reservationId, referenceId, reason, cancelledAt }`)                                                                                                                                                                             |
| `inventory.stock.sold`                           | inventory-service          | order-service, analytic-service, catalog-service, search-service                                                                                                           | `InventoryChangedPayload` + reservation fields                                                                                                                                                                                                                                      |
| `inventory.released`                             | inventory-service          | none yet                                                                                                                                                                   | `InventoryChangedPayload` + reservation fields                                                                                                                                                                                                                                      |
| `inventory.reservation.expired`                  | inventory-service          | none yet                                                                                                                                                                   | `InventoryChangedPayload` + reservation fields                                                                                                                                                                                                                                      |
| `inventory.restocked`                            | inventory-service          | analytic-service, catalog-service                                                                                                                                          | `InventoryChangedPayload`                                                                                                                                                                                                                                                           |
| `inventory.adjusted`                             | inventory-service          | cart-service, catalog-service, search-service                                                                                                                              | `InventoryChangedPayload`                                                                                                                                                                                                                                                           |
| `inventory.low_stock`                            | inventory-service          | notification-service, analytic-service, catalog-service, search-service                                                                                                    | `InventoryChangedPayload`                                                                                                                                                                                                                                                           |
| `cart.created`                                   | cart-service               | analytic-service, recommendation-service                                                                                                                                   | `CartEventPayload` (`cartId`, `userId`, `guestToken`, `currency`)                                                                                                                                                                                                                   |
| `cart.item_added`                                | cart-service               | analytic-service, recommendation-service                                                                                                                                   | `CartEventPayload` (`cartId`, `userId`, `productId`, `variantId`, `quantity`, `unitPrice`)                                                                                                                                                                                          |
| `cart.item_updated`                              | cart-service               | analytic-service, recommendation-service                                                                                                                                   | `CartEventPayload` (`cartId`, `userId`, `productId`, `variantId`, `quantity`)                                                                                                                                                                                                       |
| `cart.item_removed`                              | cart-service               | analytic-service, recommendation-service                                                                                                                                   | `CartEventPayload` (`cartId`, `userId`, `productId`, `variantId`, `quantity`)                                                                                                                                                                                                       |
| `cart.merged`                                    | cart-service               | analytic-service, recommendation-service                                                                                                                                   | `CartEventPayload` (`cartId`, `userId`, `guestToken`, `itemsCount`)                                                                                                                                                                                                                 |
| `cart.coupon_added`                              | cart-service               | analytic-service                                                                                                                                                           | `CartEventPayload` (`cartId`, `userId`, `couponCode`)                                                                                                                                                                                                                               |
| `cart.coupon_removed`                            | cart-service               | analytic-service                                                                                                                                                           | `CartEventPayload` (`cartId`, `userId`, `couponCode`)                                                                                                                                                                                                                               |
| `cart.expired`                                   | cart-service               | analytic-service, notification-service (abandoned cart recovery)                                                                                                           | `CartEventPayload` (`cartId`, `userId`, `guestToken`, `itemsCount`)                                                                                                                                                                                                                 |
| `cart.cleared`                                   | cart-service               | analytic-service                                                                                                                                                           | `CartEventPayload` (`cartId`, `userId`)                                                                                                                                                                                                                                             |
| `shipment.created`                               | shipping-service           | order-service, notification-service, analytic-service                                                                                                                      | `ShipmentCreatedPayload` (`shipmentId`, `orderId`, `carrier`, `trackingNumber`, `status`)                                                                                                                                                                                           |
| `shipment.label_created`                         | shipping-service           | order-service, notification-service                                                                                                                                        | `ShipmentLabelCreatedPayload` (`shipmentId`, `orderId`, `carrier`, `trackingNumber`, `labelUrl`)                                                                                                                                                                                    |
| `shipment.shipped`                               | shipping-service           | order-service, notification-service, analytic-service                                                                                                                      | `ShipmentShippedPayload` (`shipmentId`, `orderId`, `carrier`, `trackingNumber`, `shippedAt`)                                                                                                                                                                                        |
| `shipment.in_transit`                            | shipping-service           | notification-service                                                                                                                                                       | `ShipmentInTransitPayload` (`shipmentId`, `orderId`, `carrier`, `trackingNumber`, `location`)                                                                                                                                                                                       |
| `shipment.out_for_delivery`                      | shipping-service           | notification-service                                                                                                                                                       | `ShipmentOutForDeliveryPayload` (`shipmentId`, `orderId`, `carrier`, `trackingNumber`)                                                                                                                                                                                              |
| `shipment.delivered`                             | shipping-service           | order-service, notification-service, analytic-service                                                                                                                      | `ShipmentDeliveredPayload` (`shipmentId`, `orderId`, `carrier`, `trackingNumber`, `deliveredAt`)                                                                                                                                                                                    |
| `shipment.cancelled`                             | shipping-service           | order-service, notification-service                                                                                                                                        | `ShipmentCancelledPayload` (`shipmentId`, `orderId`, `reason`)                                                                                                                                                                                                                      |
| `shipment.failed`                                | shipping-service           | order-service, notification-service                                                                                                                                        | `ShipmentFailedPayload` (`shipmentId`, `orderId`, `reason`)                                                                                                                                                                                                                         |
| `tracking.updated` / `shipping.tracking.updated` | shipping-service           | notification-service, analytic-service                                                                                                                                     | `TrackingUpdatedPayload` (`shipmentId`, `trackingNumber`, `carrier`, `status`, `description`, `location`, `latitude`, `longitude`, `heading`, `accuracyMeters`, `etaMinutes`)                                                                                                       |
| `user.created`                                   | auth-service / Clerk       | user-service, recommendation-service, analytic-service                                                                                                                     | `UserEventPayload` (`eventId`, `eventType`, `userId`, `email`, `data`)                                                                                                                                                                                                              |
| `auth.user_created`                              | auth-service               | user-service                                                                                                                                                               | `UserEventPayload` (`eventId`, `eventType`, `userId`, `email`, `data`)                                                                                                                                                                                                              |
| `user.registered`                                | auth-service               | user-service, notification-service                                                                                                                                         | `UserEventPayload` (`eventId`, `eventType`, `userId`, `email`, `data`)                                                                                                                                                                                                              |
| `user.updated`                                   | user-service               | recommendation-service, notification-service, analytic-service                                                                                                             | `UserEventPayload` (`eventId`, `eventType`, `userId`, `data`: `fields`)                                                                                                                                                                                                             |
| `user.profile_updated`                           | user-service               | recommendation-service, notification-service                                                                                                                               | `UserEventPayload` (`eventId`, `eventType`, `userId`, `data`: `firstName`, `lastName`, `avatarUrl`)                                                                                                                                                                                 |
| `user.address_created`                           | user-service               | analytic-service                                                                                                                                                           | `UserEventPayload` (`eventId`, `eventType`, `userId`, `data`: `addressId`, `type`, `isDefault`)                                                                                                                                                                                     |
| `user.address_updated`                           | user-service               | analytic-service                                                                                                                                                           | `UserEventPayload` (`eventId`, `eventType`, `userId`, `data`: `addressId`, `fields`)                                                                                                                                                                                                |
| `user.address_deleted`                           | user-service               | analytic-service                                                                                                                                                           | `UserEventPayload` (`eventId`, `eventType`, `userId`, `data`: `addressId`)                                                                                                                                                                                                          |
| `user.preferences_updated`                       | user-service               | recommendation-service, notification-service                                                                                                                               | `UserEventPayload` (`eventId`, `eventType`, `userId`, `data`: `preferredLanguage`, `currency`, `marketingEmail`)                                                                                                                                                                    |
| `user.deletion_requested`                        | user-service               | auth-service, cart-service, wishlist-service, review-service, media-service, support-service, chat-service, recommendation-service, notification-service, analytic-service | `UserEventPayload` (`eventId`, `eventType`, `userId`, `authUserId`, `data`: `requestedAt`)                                                                                                                                                                                          |     |
| `user.deleted`                                   | user-service               | auth-service, cart-service, wishlist-service, review-service, support-service, chat-service, recommendation-service, notification-service, analytic-service, media-service | `UserEventPayload` (`eventId`, `eventType`, `userId`)                                                                                                                                                                                                                               |     |
| `media.upload_requested`                         | media-service              | none yet                                                                                                                                                                   | `MediaEventPayloadType` (`eventId`, `eventType`, `mediaId`, `ownerType`, `ownerId`, …)                                                                                                                                                                                              |
| `media.uploaded`                                 | media-service              | analytic-service                                                                                                                                                           | `MediaEventPayloadType` (`eventId`, `eventType`, `mediaId`, `ownerType`, `ownerId`, `bucket`, `objectKey`, `mimeType`, `sizeBytes`)                                                                                                                                                 |
| `media.processing_started`                       | media-service              | none yet                                                                                                                                                                   | `MediaEventPayloadType`                                                                                                                                                                                                                                                             |
| `media.processing_completed`                     | media-service              | analytic-service, product/catalog services (optional)                                                                                                                      | `MediaEventPayloadType` (+ `width`, `height`, `checksum`)                                                                                                                                                                                                                           |
| `media.processing_failed`                        | media-service              | analytic-service                                                                                                                                                           | `MediaEventPayloadType` (+ `error`)                                                                                                                                                                                                                                                 |
| `media.deleted`                                  | media-service              | analytic-service                                                                                                                                                           | `MediaEventPayloadType`                                                                                                                                                                                                                                                             |
| `media.quarantined`                              | media-service              | analytic-service, notification-service (optional)                                                                                                                          | `MediaEventPayloadType` (+ `error`)                                                                                                                                                                                                                                                 |
| `review.created`                                 | review-service             | analytic-service, recommendation-service, notification-service (seller alert)                                                                                              | `ReviewEventPayload` (`eventId`, `eventType`, `reviewId`, `productId`, `userId`, `rating`, `title`, `isVerifiedPurchase`)                                                                                                                                                           |
| `review.updated`                                 | review-service             | analytic-service                                                                                                                                                           | `ReviewEventPayload` (`eventId`, `eventType`, `reviewId`, `productId`, `userId`, `rating`, `title`)                                                                                                                                                                                 |
| `review.deleted`                                 | review-service             | analytic-service, media-service                                                                                                                                            | `ReviewEventPayload` (`eventId`, `eventType`, `reviewId`, `productId`, `userId`)                                                                                                                                                                                                    |
| `review.approved`                                | review-service             | analytic-service, notification-service                                                                                                                                     | `ReviewEventPayload` (`eventId`, `eventType`, `reviewId`, `productId`, `userId`)                                                                                                                                                                                                    |
| `review.rejected`                                | review-service             | analytic-service, notification-service                                                                                                                                     | `ReviewEventPayload` (`eventId`, `eventType`, `reviewId`, `productId`, `userId`)                                                                                                                                                                                                    |
| `review.reported`                                | review-service             | notification-service (admin alert), admin / moderation queue                                                                                                               | `ReviewEventPayload` (`eventId`, `eventType`, `reviewId`, `productId`, `userId`, `reason`)                                                                                                                                                                                          |
| `product.rating-summary.updated`                 | review-service             | search-service, catalog-service, analytic-service                                                                                                                          | `ProductRatingSummaryEventPayload` (`eventId`, `productId`, `averageRating`, `totalReviews`, `verifiedPurchasesCount`, `distribution`)                                                                                                                                              |
| `wishlist.created`                               | wishlist-service           | analytic-service                                                                                                                                                           | `WishlistCreatedEvent` (`wishlistId`, `userId`, `name`, `isDefault`, `visibility`)                                                                                                                                                                                                  |
| `wishlist.item.added`                            | wishlist-service           | analytic-service, recommendation-service                                                                                                                                   | `WishlistItemAddedEvent` (`wishlistId`, `itemId`, `userId`, `productId`, `variantId`, `addedPrice`)                                                                                                                                                                                 |
| `wishlist.item.removed`                          | wishlist-service           | analytic-service                                                                                                                                                           | `WishlistItemRemovedEvent` (`wishlistId`, `itemId`, `userId`, `productId`, `variantId`)                                                                                                                                                                                             |
| `wishlist.item.moved`                            | wishlist-service           | analytic-service                                                                                                                                                           | `WishlistItemMovedEvent` (`sourceWishlistId`, `targetWishlistId`, `itemId`, `userId`, `productId`)                                                                                                                                                                                  |
| `wishlist.merged`                                | wishlist-service           | analytic-service                                                                                                                                                           | `WishlistMergedEvent` (`userId`, `guestId`, `wishlistId`, `mergedCount`)                                                                                                                                                                                                            |
| `wishlist.price-drop`                            | wishlist-service           | notification-service                                                                                                                                                       | `WishlistPriceDropAlertEvent` (`userId`, `wishlistId`, `itemId`, `productId`, `oldPrice`, `newPrice`, `dropPercentage`)                                                                                                                                                             |
| `wishlist.restocked`                             | wishlist-service           | notification-service                                                                                                                                                       | `WishlistRestockedAlertEvent` (`userId`, `wishlistId`, `itemId`, `productId`, `availableQuantity`)                                                                                                                                                                                  |
| `promotion.created`                              | promotion-service          | analytic-service                                                                                                                                                           | `PromotionCreatedEventPayload` (`promotionId`, `name`, `type`, `discountType`, `discountValue`, `scope`, `startDate`, `endDate`)                                                                                                                                                    |
| `promotion.activated`                            | promotion-service          | analytic-service, notification-service (deal alerts)                                                                                                                       | `PromotionActivatedEventPayload` (`promotionId`, `name`, `type`)                                                                                                                                                                                                                    |
| `promotion.deactivated`                          | promotion-service          | analytic-service                                                                                                                                                           | `PromotionDeactivatedEventPayload` (`promotionId`, `name`, `reason`)                                                                                                                                                                                                                |
| `promotion.budget_exhausted`                     | promotion-service          | analytic-service, notification-service (admin alert)                                                                                                                       | `PromotionBudgetExhaustedEventPayload` (`promotionId`, `budgetLimit`, `totalSpent`, `currency`)                                                                                                                                                                                     |
| `promotion.reserved`                             | promotion-service          | order-service, analytic-service, fraud-service                                                                                                                             | `PromotionReservedEventPayload` (`reservationId`, `promotionId`, `orderId`, `userId`, `couponCode`, `discountAmount`, `expiresAt`)                                                                                                                                                  |
| `promotion.redeemed`                             | promotion-service          | order-service, analytic-service, email-service, fraud-service                                                                                                              | `PromotionRedeemedEventPayload` (`redemptionId`, `promotionId`, `orderId`, `userId`, `couponCode`, `discountAmount`)                                                                                                                                                                |
| `promotion.released`                             | promotion-service          | order-service, analytic-service                                                                                                                                            | `PromotionReleasedEventPayload` (`reservationId`, `promotionId`, `orderId`, `reason`)                                                                                                                                                                                               |
| `tax.calculation.completed`                      | tax-service                | analytic-service, order-service, notification-service                                                                                                                      | `TaxCalculationCompletedEventPayload` (`calculationId`, `referenceId`, `referenceType`, `currency`, `subtotal`, `taxTotal`, `total`, `ruleVersion`)                                                                                                                                 |
| `tax.calculation.failed`                         | tax-service                | order-service, analytic-service                                                                                                                                            | `TaxCalculationFailedEventPayload` (`referenceId`, `referenceType`, `error`, `failedAt`, `calculationId?`)                                                                                                                                                                          |
| `tax.calculation.voided`                         | order-service, tax-service | tax-service, analytic-service                                                                                                                                              | `TaxCalculationVoidedEventPayload` (`calculationId`, `referenceId`, `referenceType`, `reason`, `voidedAt`)                                                                                                                                                                          |
| `tax.rules.updated`                              | tax-service                | tax-service (cache eviction), analytic-service                                                                                                                             | `TaxRulesUpdatedEventPayload` (`version`, `ruleIds`, `timestamp`)                                                                                                                                                                                                                   |
| `tax.calculation.adjusted`                       | tax-service                | analytic-service, email-service, order-service                                                                                                                             | `TaxCalculationAdjustedEventPayload` (`returnCalculationId`, `originalCalculationId`, `referenceId`, `taxRefundTotal`, `adjustedAt`)                                                                                                                                                |
| `return.requested`                               | return-service             | order-service, notification-service, analytic-service, fraud-service                                                                                                       | `ReturnRequestedEventPayload` (`returnId`, `orderId`, `customerId`, `sellerId`, `totalRefund`, `currency`, `itemsCount`)                                                                                                                                                            |
| `return.approved`                                | return-service             | shipping-service, notification-service, email-service                                                                                                                      | `ReturnApprovedEventPayload` (`returnId`, `orderId`, `customerId`, `approvedAt`, `autoApproved`)                                                                                                                                                                                    |
| `return.rejected`                                | return-service             | notification-service, email-service                                                                                                                                        | `ReturnRejectedEventPayload` (`returnId`, `orderId`, `customerId`, `rejectedAt`, `reason`)                                                                                                                                                                                          |
| `return.cancelled`                               | return-service             | notification-service, analytic-service                                                                                                                                     | `ReturnCancelledEventPayload` (`returnId`, `orderId`, `customerId`, `cancelledAt`)                                                                                                                                                                                                  |
| `return.shipment.requested`                      | return-service             | shipping-service                                                                                                                                                           | `ReturnShipmentRequestedEventPayload` (`returnId`, `orderId`, `customerId`, `sellerId`, `items`)                                                                                                                                                                                    |
| `return.inspection.completed`                    | return-service             | inventory-service, analytic-service                                                                                                                                        | `ReturnInspectionCompletedEventPayload` (`returnId`, `orderId`, `overallCondition`, `disposition`)                                                                                                                                                                                  |
| `return.refund.requested`                        | return-service             | payment-service                                                                                                                                                            | `ReturnRefundRequestedEventPayload` (`returnId`, `orderId`, `paymentIntentId`, `amount`, `currency`, `idempotencyKey`)                                                                                                                                                              |
| `return.completed`                               | return-service             | order-service, notification-service, email-service, analytic-service                                                                                                       | `ReturnCompletedEventPayload` (`returnId`, `orderId`, `customerId`, `paymentIntentId`, `amount`, `currency`, `refundedAt`)                                                                                                                                                          |
| `vendor.registered`                              | vendor-service             | notification-service, email-service, analytic-service                                                                                                                      | `VendorRegisteredEvent` (`vendorId`, `ownerUserId`, `legalName`, `country`, `status`, `registeredAt`)                                                                                                                                                                               |
| `vendor.verification.requested`                  | vendor-service             | notification-service, analytic-service                                                                                                                                     | `VendorVerificationRequestedEvent` (`vendorId`, `workflowType`, `requestedAt`)                                                                                                                                                                                                      |
| `vendor.verified`                                | vendor-service             | user-service, notification-service, email-service, analytic-service                                                                                                        | `VendorVerifiedEvent` (`vendorId`, `verifiedAt`, `reviewerAdminId`)                                                                                                                                                                                                                 |
| `vendor.rejected`                                | vendor-service             | notification-service, email-service, analytic-service                                                                                                                      | `VendorRejectedEvent` (`vendorId`, `rejectedAt`, `reason`, `deficiencies`)                                                                                                                                                                                                          |
| `vendor.suspended`                               | vendor-service             | notification-service, email-service, analytic-service                                                                                                                      | `VendorSuspendedEvent` (`vendorId`, `suspendedAt`, `reason`)                                                                                                                                                                                                                        |
| `vendor.reactivated`                             | vendor-service             | notification-service, email-service, analytic-service                                                                                                                      | `VendorReactivatedEvent` (`vendorId`, `reactivatedAt`)                                                                                                                                                                                                                              |
| `vendor.escrow.credited`                         | vendor-service             | analytic-service, notification-service                                                                                                                                     | `VendorEscrowCreditedPayload` (`vendorId`, `orderId`, `grossAmount`, `commissionRate`, `commissionAmount`, `netAmount`, `currency`)                                                                                                                                                 |
| `vendor.escrow.released`                         | vendor-service             | analytic-service, notification-service                                                                                                                                     | `VendorEscrowReleasedPayload` (`vendorId`, `orderId`, `releasedAmount`, `currency`, `releasedAt`)                                                                                                                                                                                   |
| `vendor.payout.requested`                        | vendor-service             | notification-service, analytic-service                                                                                                                                     | `VendorPayoutRequestedPayload` (`payoutRequestId`, `vendorId`, `amount`, `currency`, `requestedAt`)                                                                                                                                                                                 |
| `vendor.payout.completed`                        | vendor-service             | notification-service, email-service, analytic-service                                                                                                                      | `VendorPayoutCompletedPayload` (`payoutRequestId`, `vendorId`, `amount`, `currency`, `transactionReference`, `completedAt`)                                                                                                                                                         |
| `dispute.created`                                | vendor-service             | notification-service, analytic-service                                                                                                                                     | `DisputeCreatedEvent` (`disputeId`, `disputeNumber`, `orderId`, `vendorId`, `buyerId`, `disputedAmount`, `currency`, `type`, `timestamp`)                                                                                                                                           |
| `dispute.rebuttal_submitted`                     | vendor-service             | notification-service, analytic-service                                                                                                                                     | `{ disputeId, disputeNumber, vendorId, status, timestamp }`                                                                                                                                                                                                                         |
| `dispute.resolved`                               | vendor-service             | notification-service, email-service, analytic-service                                                                                                                      | `DisputeResolvedEvent` (`disputeId`, `disputeNumber`, `orderId`, `vendorId`, `resolution`, `resolutionReason`, `resolvedAt`)                                                                                                                                                        |
| `payment.dispute.created`                        | payment-service            | vendor-service, analytic-service                                                                                                                                           | `PaymentDisputeCreatedEvent` (`stripeDisputeId`, `chargeId`, `paymentIntentId`, `amount`, `currency`, `reason`, `status`, `timestamp`)                                                                                                                                              |
| `payment.dispute.closed`                         | payment-service            | vendor-service, analytic-service                                                                                                                                           | `PaymentDisputeClosedEvent` (`stripeDisputeId`, `status`, `won`, `timestamp`)                                                                                                                                                                                                       |
| `seller.created`                                 | seller-service             | user-service, notification-service, email-service, analytic-service                                                                                                        | `SellerCreatedEvent` (`sellerId`, `vendorId`, `primaryUserId`, `storeName`, `slug`, `status`, `createdAt`)                                                                                                                                                                          |
| `seller.activated`                               | seller-service             | user-service, notification-service, email-service, analytic-service                                                                                                        | `SellerActivatedEvent` (`sellerId`, `vendorId`, `activatedAt`, `activatedByUserId`)                                                                                                                                                                                                 |
| `seller.updated`                                 | seller-service             | notification-service, analytic-service                                                                                                                                     | `SellerUpdatedEvent` (`sellerId`, `updatedFields`, `updatedAt`)                                                                                                                                                                                                                     |
| `seller.suspended`                               | seller-service             | notification-service, email-service, analytic-service                                                                                                                      | `SellerSuspendedEvent` (`sellerId`, `vendorId`, `reason`, `suspendedAt`)                                                                                                                                                                                                            |
| `seller.storefront.updated`                      | seller-service             | notification-service, analytic-service                                                                                                                                     | `SellerStorefrontUpdatedEvent` (`sellerId`, `storeId`, `storeName`, `slug`, `vacationMode`, `status`, `updatedAt`)                                                                                                                                                                  |
| `commission.calculated`                          | commission-service         | pricing-service, order-service, analytic-service                                                                                                                           | `CommissionCalculatedEvent` (`orderId`, `calculationId`, `totalCommission`, `currency`, `timestamp`)                                                                                                                                                                                |
| `commission.accrued`                             | commission-service         | payout-service, analytic-service, notification-service                                                                                                                     | `CommissionAccruedEvent` (`orderId`, `calculationId`, `totalCommission`, `currency`, `itemsCount`, `timestamp`)                                                                                                                                                                     |
| `commission.adjusted`                            | commission-service         | payout-service, analytic-service                                                                                                                                           | `CommissionAdjustedEvent` (`orderId`, `returnId`, `originalCalculationId`, `adjustedCommission`, `refundAmount`, `timestamp`)                                                                                                                                                       |
| `commission.reversed`                            | commission-service         | payout-service, analytic-service                                                                                                                                           | `CommissionReversedEvent` (`orderId`, `calculationId`, `reason`, `timestamp`)                                                                                                                                                                                                       |
| `payout.scheduled`                               | payout-service             | notification-service, analytic-service, fraud-service                                                                                                                      | `PayoutScheduledEventPayload` (`payoutId`, `payoutNumber`, `sellerId`, `batchId`, `amount`, `netAmount`, `currency`, `timestamp`)                                                                                                                                                   |
| `payout.processing`                              | payout-service             | analytic-service                                                                                                                                                           | `PayoutProcessingEventPayload` (`payoutId`, `payoutNumber`, `sellerId`, `provider`, `amount`, `currency`, `timestamp`)                                                                                                                                                              |
| `payout.completed`                               | payout-service             | notification-service, email-service, analytic-service                                                                                                                      | `PayoutCompletedEventPayload` (`payoutId`, `payoutNumber`, `sellerId`, `providerReference`, `amount`, `currency`, `settledAt`, `timestamp`)                                                                                                                                         |
| `payout.failed`                                  | payout-service             | notification-service, email-service, analytic-service                                                                                                                      | `PayoutFailedEventPayload` (`payoutId`, `payoutNumber`, `sellerId`, `failureReason`, `amount`, `currency`, `timestamp`)                                                                                                                                                             |
| `payout.reconciled`                              | payout-service             | analytic-service                                                                                                                                                           | `PayoutReconciledEventPayload` (`batchId`, `totalPayouts`, `totalSettledAmount`, `currency`, `reconciledCount`, `failedCount`, `timestamp`)                                                                                                                                         |
| `fraud.assessment.completed`                     | fraud-service              | analytic-service                                                                                                                                                           | `FraudAssessmentCompletedEvent` (`assessmentId`, `workflow`, `entityId`, `riskScore`, `decision`, `triggeredRules`, `failModeUsed`, `timestamp`)                                                                                                                                    |
| `fraud.risk.detected`                            | fraud-service              | order-service, payout-service, vendor-service, return-service, notification-service, analytic-service                                                                      | `FraudRiskDetectedEvent` (`assessmentId`, `workflow`, `entityId`, `riskScore`, `decision`, `triggeredRules`, `timestamp`)                                                                                                                                                           |
| `fraud.case.created`                             | fraud-service              | order-service, payout-service, vendor-service, return-service, notification-service, analytic-service                                                                      | `FraudCaseCreatedEvent` (`caseId`, `assessmentId`, `workflow`, `entityId`, `priority`, `riskScore`, `timestamp`)                                                                                                                                                                    |
| `fraud.case.resolved`                            | fraud-service              | order-service, payout-service, vendor-service, return-service, notification-service, analytic-service                                                                      | `FraudCaseResolvedEvent` (`caseId`, `analystId`, `decision`, `notes`, `timestamp`)                                                                                                                                                                                                  |
| `support.ticket.created`                         | support-service            | notification-service, email-service, analytic-service, chat-service                                                                                                        | `SupportTicketCreatedEvent` (`ticketId`, `ticketNumber`, `subject`, `categoryCode`, `priority`, `status`, `source`, `customerId`, `orderId`, `timestamp`)                                                                                                                           |
| `support.ticket.assigned`                        | support-service            | notification-service, analytic-service                                                                                                                                     | `SupportTicketAssignedEvent` (`ticketId`, `ticketNumber`, `assignedBy`, `assignedTo`, `assignedTeam`, `timestamp`)                                                                                                                                                                  |
| `support.ticket.updated`                         | support-service            | notification-service, analytic-service                                                                                                                                     | `SupportTicketUpdatedEvent` (`ticketId`, `ticketNumber`, `previousStatus`, `newStatus`, `previousPriority`, `newPriority`, `updatedBy`, `timestamp`)                                                                                                                                |
| `support.ticket.resolved`                        | support-service            | notification-service, email-service, analytic-service                                                                                                                      | `SupportTicketResolvedEvent` (`ticketId`, `ticketNumber`, `resolvedBy`, `resolutionTimeMinutes`, `slaBreached`, `timestamp`)                                                                                                                                                        |
| `chat.conversation.created`                      | chat-service               | notification-service, support-service, analytic-service                                                                                                                    | `ChatConversationCreatedEvent` (`conversationId`, `type`, `createdById`, `participantUserIds`, `sellerId`, `ticketId`, `orderId`, `createdAt`)                                                                                                                                      |
| `chat.message.created`                           | chat-service               | notification-service, email-service, fraud-service, analytic-service                                                                                                       | `ChatMessageCreatedEvent` (`messageId`, `conversationId`, `conversationType`, `senderId`, `senderRole`, `content`, `messageType`, `recipientUserIds`, `sellerId`, `ticketId`, `orderId`, `createdAt`)                                                                               |
| `chat.message.reported`                          | chat-service               | fraud-service, support-service, analytic-service                                                                                                                           | `ChatMessageReportedEvent` (`reportId`, `messageId`, `conversationId`, `reporterUserId`, `reportedUserId`, `reason`, `category`, `reportedAt`)                                                                                                                                      |

### `product.created`

Emitted after a product row is written. Used to mirror the catalog into Stripe and index into OpenSearch.

The payload is the full product (`ProductCreatedPayload`), a superset of `StripeProductType`.
The rich fields let search-service index images, sizes, and colors immediately — a freshly
created product is searchable with facets without waiting for an update event — while
payment-service still finds the `id`/`name`/`price` it mirrors into Stripe.

The `images` map holds **media references** (`color → "media:<uuid>"`) rather than storage
URLs. media-service consumes `product.created`/`product.updated` to claim the referenced
media rows (assigning `ownerType=product`), and frontends resolve references to URLs via
`POST /api/v1/media/resolve`. Legacy URL values are passed through by resolvers, so
pre-existing products keep rendering.

```jsonc
{
  "value": {
    "id": "42",
    "name": "Adidas CoreFit T-Shirt",
    "price": 59,
    "shortDescription": "Soft cotton tee",
    "description": "Soft cotton tee with a relaxed fit.",
    "categorySlug": "t-shirts",
    "sizes": ["s", "m", "l"],
    "colors": ["black", "white"],
    "images": { "black": "/products/1bl.png", "white": "/products/1w.png" },
    "createdAt": "2026-09-13T10:00:00.000Z",
    "updatedAt": "2026-09-13T10:00:00.000Z",
  },
}
```

- Producer: `apps/product-service/src/controllers/product.controller.ts`
- Consumer: `apps/payment-service/src/utils/subscriptions.ts`, `apps/search-service/src/consumers/product-events.consumer.ts`, `apps/recommendation-service/app/messaging/consumers/event_consumer.py`

### `product.updated`

Emitted after a product row is updated. Used to update the denormalized document in OpenSearch.

```jsonc
{ "value": { "id": 42, "name": "Adidas CoreFit T-Shirt Pro", "price": 65 } }
```

The consumer fills anything missing with defaults, so a partial update leaves `images`,
`sizes`, and `colors` as they were. Send the whole product when a change affects what the
storefront renders or facets on.

`product-service` also **replays the catalog on this topic** to heal documents that were
indexed before `product.created` carried the full product
(`pnpm --filter product-service backfill:search`); those replays send
`ProductCreatedPayload`. search-service is the only consumer today, so a full replay has no
side effects on other services — but if you subscribe a new service here, remember it can
receive the entire catalog at once.

- Producer: `apps/product-service/src/controllers/product.controller.ts`, `apps/product-service/src/search/backfill.ts`
- Consumer: `apps/search-service/src/consumers/product-events.consumer.ts`, `apps/recommendation-service/app/messaging/consumers/event_consumer.py`

### `product.deleted`

Emitted after a product is deleted; carries the numeric id.

```jsonc
{ "value": 42 }
```

- Producer: `apps/product-service/src/controllers/product.controller.ts`
- Consumer: `apps/payment-service/src/utils/subscriptions.ts`, `apps/search-service/src/consumers/product-events.consumer.ts`, `apps/recommendation-service/app/messaging/consumers/event_consumer.py`

- Consumer: `deleteStripeProduct` in payment-service.

### `category.created` / `category.updated` / `category.deleted`

Emitted after a category row is written in product-service so catalog-service can keep its
`CatalogCategory` read model — and therefore the category tree, category pages, and the
`?category=` filter — in step with the source of truth.

```jsonc
{ "value": { "id": 3, "name": "Shoes", "slug": "shoes" } }
```

```jsonc
{ "value": 3 }
```

The catalog projector keys the read-model row by the **same id** as the product-service
category, so a projected category's `id` is directly usable in `?category=<id>`. Only
id/name/slug are carried because that is all the `Category` model stores; catalog-service
defaults the remaining read-model fields (description, image, parentId, position, isActive)
and matches products to the category by `slug` (via `products.categorySlug`).

Because `product.created` carries `categorySlug`, categories must be projected **before**
products to be linked; a product that arrives first keeps `primaryCategoryId = null` until
the category is projected.

- Producer: `apps/product-service/src/controllers/category.controller.ts`
- Consumer: `apps/catalog-service/src/consumers/category.consumer.ts` → `CategoryProjector`

### `user.created`

Emitted after `clerkClient.users.createUser` succeeds.

```jsonc
{ "value": { "username": "johndoe", "email": "johndoe@example.com" } }
```

- Producer: `apps/auth-service/src/routes/user.route.ts`
- Consumer: `apps/email-service/src/index.ts` → welcome email.

### `order.created`

Emitted after an order is persisted. Note `amount` is in the smallest currency unit
(cents) as returned by Stripe.

```jsonc
{
  "value": {
    "orderId": "660c1d2e...",
    "userId": "user_...",
    "email": "johndoe@example.com",
    "amount": 5990,
    "status": "success",
    "products": [{ "name": "CoreFit T-Shirt", "quantity": 1, "price": 5900 }],
  },
}
```

- Producer: `apps/order-service/src/outbox/outbox-relay.ts` (Transactional Outbox relay with atomic MongoDB transactions & Redis Distributed Leader Election sweeper cluster isolation)
- Consumers:
  - `apps/email-service/src/index.ts` → order confirmation email (`amount / 100`).
  - `apps/recommendation-service/app/messaging/consumers/event_consumer.py` → behavioral order interaction.
  - `apps/promotion-service/src/events/consumers/order-events.consumer.ts` → commits checkout promotion reservation upon order creation.

### `payment.successful`

Emitted from the verified Stripe webhook on `checkout.session.completed`. Carries a cryptographic HMAC-SHA256 attestation token signed by `payment-service` with `INTERNAL_SERVICE_SECRET`, allowing downstream consumers (`inventory-service`, `order-service`) to verify authenticity locally in `<0.01ms` without making synchronous HTTP calls to Stripe. Partitioned by `sessionId`.

```jsonc
{
  "value": {
    "sessionId": "cs_test_...",
    "referenceId": "cs_test_...",
    "reservationId": "res_...",
    "userId": "user_...",
    "email": "johndoe@example.com",
    "amount": 5990,
    "status": "success",
    "products": [{ "name": "CoreFit T-Shirt", "quantity": 1, "price": 5900 }],
    "attestation": {
      "signature": "a1b2c3d4e5f6...",
      "timestamp": "2026-11-04T00:18:47.000Z",
      "signer": "payment-service",
    },
  },
}
```

- Producer: `apps/payment-service/src/routes/webhooks.route.ts` (keyed by `sessionId`)
- Consumers:
  - `apps/order-service/src/utils/subscriptions.ts` → `createOrder` (with optimistic early ACK reconciliation)
  - `apps/inventory-service/src/workers/inventory-event.consumer.ts` → `confirmReservationsByReference` (verifies cryptographic attestation locally before debiting stock)

### `order.confirmed`

Emitted from `order-service` when `inventory.stock.sold` confirms that stock has been successfully debited for the order's reservation.

```jsonc
{
  "value": {
    "orderId": "650f1234567890abcdef1234",
    "userId": "user_2aX...",
    "email": "customer@example.com",
    "paymentSessionId": "cs_test_...",
    "reservationId": "res_...",
    "amount": 5990,
    "products": [
      {
        "productId": "12",
        "name": "Classic Oxford Shirt",
        "quantity": 1,
        "price": 5990,
      },
    ],
    "confirmedAt": "2026-10-27T12:00:00.000Z",
  },
}
```

- Producer: `apps/order-service/src/utils/order.ts` (`confirmOrder`)
- Consumers:
  - `apps/cart-service` → converts/clears user cart
  - `apps/shipping-service` → initiates shipment creation
  - `apps/notification-service` → dispatches customer order confirmation notice
  - `apps/analytic-service` → records confirmed conversion metrics

### `order.cancelled`

Emitted from `order-service` when a checkout order is cancelled (e.g. inventory reservation failed, timeout expired, or customer initiated cancellation).

```jsonc
{
  "value": {
    "orderId": "650f1234567890abcdef1234",
    "userId": "user_2aX...",
    "reason": "Stock reservation failed: INSUFFICIENT_STOCK",
    "cancelledAt": "2026-10-27T12:00:00.000Z",
  },
}
```

- Producer: `apps/order-service/src/utils/order.ts` (`cancelOutOfStockOrder`)
- Consumers:
  - `apps/shipping-service` → cancels any pending shipment
  - `apps/promotion-service` → releases coupon and promotional reservations
  - `apps/notification-service` → sends cancellation notification to customer
  - `apps/analytic-service` → logs cancellation event

### `payment.refund.requested`

Emitted by `order-service` when an order cannot be confirmed (due to out-of-stock reservation failure or timeout), triggering an automated compensation refund in `payment-service`.

```jsonc
{
  "value": {
    "orderId": "650f1234567890abcdef1234",
    "paymentSessionId": "cs_test_...",
    "amount": 5990,
    "reason": "Stock reservation failed: INSUFFICIENT_STOCK",
    "userId": "user_2aX...",
    "requestedAt": "2026-10-27T12:00:00.000Z",
  },
}
```

- Producer: `apps/order-service/src/utils/order.ts`
- Consumer: `apps/payment-service/src/utils/refund.handler.ts` → executes `stripe.refunds.create`

### `payment.refund.completed`

Emitted by `payment-service` after executing the Stripe compensation refund.

```jsonc
{
  "value": {
    "orderId": "650f1234567890abcdef1234",
    "refundId": "re_...",
    "paymentSessionId": "cs_test_...",
    "amount": 5990,
    "status": "succeeded",
    "completedAt": "2026-10-27T12:00:00.000Z",
  },
}
```

- Producer: `apps/payment-service/src/utils/refund.handler.ts`
- Consumer: `apps/order-service/src/utils/subscriptions.ts` → marks order `status: "refunded"`

### `cart.*` (`cart.item_added`, `cart.merged`, `cart.expired`, etc.)

Emitted whenever cart lifecycle actions occur in `cart-service`. Enables decoupled analytics, user recommendation telemetry, and automated abandoned cart recovery workflows without polling.

```jsonc
{
  "value": {
    "eventId": "123e4567-e89b-12d3-a456-426614174000",
    "eventType": "cart.item_added",
    "cartId": "650f1234567890abcdef1234",
    "userId": "user_2aX...",
    "guestToken": null,
    "productId": "prod_123",
    "variantId": "var_456",
    "quantity": 2,
    "unitPrice": 29999,
    "subtotal": 59998,
    "timestamp": "2026-09-19T15:00:00.000Z",
  },
}
```

- Producer: `apps/cart-service/src/publishers/cart.publisher.ts`
- Potential Consumers:
  - `apps/analytic-service` → cart abandonment rates, popular cart items, add-to-cart conversion funnel.
  - `apps/recommendation-service` → real-time collaborative filtering & cross-selling recommendations.
  - `apps/notification-service` → abandoned cart emails/pushes after `cart.expired`.

### `shipment.*` (`shipment.created`, `shipment.shipped`, `shipment.delivered`, etc.)

Emitted as a package transitions across its lifecycle states in `shipping-service`.
Allows `order-service` to mirror shipment status without tight coupling, triggers multi-channel delivery updates in `notification-service`, and feeds logistics performance metrics to `analytic-service`.

```jsonc
{
  "value": {
    "eventId": "123e4567-e89b-12d3-a456-426614174000",
    "eventType": "shipment.delivered",
    "shipmentId": "ship_abc123",
    "orderId": "660c1d2e...",
    "carrier": "tcs",
    "trackingNumber": "TCS789456123",
    "deliveredAt": "2026-09-24T12:00:00.000Z",
    "timestamp": "2026-09-24T12:00:01.000Z",
  },
}
```

- Producer: `apps/shipping-service/src/publishers/shipping.publisher.ts`
- Consumers:
  - `apps/order-service` → updates order fulfillment status.
  - `apps/notification-service` → sends delivery notification (SMS / WhatsApp / Email / In-App).
  - `apps/analytic-service` → tracks carrier delivery times and SLA fulfillment.

### `tracking.updated` & `shipping.tracking.updated`

Emitted whenever carrier webhooks, location telemetry, or status checks record a granular milestone event along the package route. Emits GPS coordinates, compass heading, and arrival estimates when available for real-time live map tracking.

```jsonc
{
  "value": {
    "eventId": "evt_98765",
    "eventType": "tracking.updated",
    "shipmentId": "ship_abc123",
    "trackingNumber": "TCS789456123",
    "carrier": "tcs",
    "status": "OUT_FOR_DELIVERY",
    "description": "Courier rider assigned and dispatched for doorstep delivery",
    "location": "Karachi Central Logistics Hub",
    "latitude": 24.8607,
    "longitude": 67.0011,
    "heading": 120,
    "accuracyMeters": 5,
    "etaMinutes": 25,
    "occurredAt": "2026-09-24T09:30:00.000Z",
    "timestamp": "2026-09-24T09:30:05.000Z",
  },
}
```

- Producer: `apps/shipping-service/src/publishers/shipping.publisher.ts`
- Consumers:
  - `apps/notification-service` → real-time tracking updates via WebSockets to client radar map visualizer.
  - `apps/analytic-service` → transit duration analytics per carrier and lane.

### `media.*` lifecycle events

media-service emits a `MediaEventPayloadType` (see `@repo/types/src/media.ts`) on every
lifecycle transition, always with the repository envelope `{ value: payload }`:

```jsonc
{
  "value": {
    "eventId": "evt_555",
    "eventType": "media.processing_completed",
    "mediaId": "0f0a1b2c-…",
    "ownerType": "product",
    "ownerId": "42",
    "bucket": "media",
    "objectKey": "products/42/0f0a1b2c-…/original.jpg",
    "mimeType": "image/jpeg",
    "sizeBytes": 248931,
    "width": 1600,
    "height": 1600,
    "checksum": "sha256-…",
    "occurredAt": "2026-09-30T00:00:00.000Z",
  },
}
```

- Producer: `apps/media-service/src/messaging/publishers/media.publisher.ts`
- Consumer (inbound, idempotent via `processed_events`): media-service consumes
  `product.deleted`, `seller.deleted`, `review.deleted`, `user.deleted`,
  `user.deletion_requested`, `category.deleted`, `brand.deleted` and soft-deletes
  the associated media
  (`apps/media-service/src/messaging/consumers/domain-deletion.consumer.ts`).
  Producers without an `eventId` are deduplicated by a deterministic
  `<topic>:<ownerType>:<ownerId>` key.

### `tax-service` events

#### `tax.calculation.completed`

Emitted after a tax quote or calculation is officially settled against an order or finalized transaction.

```jsonc
{
  "value": {
    "calculationId": "calc_9a1b2c3d-…",
    "referenceId": "ord_67890",
    "referenceType": "order",
    "currency": "USD",
    "subtotal": "120.00",
    "taxTotal": "10.50",
    "total": "130.50",
    "ruleVersion": "2026-10",
    "completedAt": "2026-10-16T03:00:00.000Z",
  },
}
```

- **Producer:** `apps/tax-service/src/events/producers/tax.producer.ts`
- **Consumers:** `analytic-service` (tracks tax revenue and calculation counts), `order-service` (records tax completion), `notification-service`.

#### `tax.calculation.adjusted`

Emitted after a return or refund causes proportional tax reimbursement to be calculated.

```jsonc
{
  "value": {
    "returnCalculationId": "ret_calc_12345",
    "originalCalculationId": "calc_9a1b2c3d-…",
    "referenceId": "ord_67890",
    "taxRefundTotal": "3.50",
    "adjustedAt": "2026-10-16T03:30:00.000Z",
  },
}
```

- **Producer:** `apps/tax-service/src/events/producers/tax.producer.ts`
- **Consumers:** `analytic-service` (adjusts tax revenue downwards), `email-service` (receipt notifications), `order-service`.

#### `tax.rules.updated`

Emitted when an administrator activates or modifies versioned tax rules, broadcasting cache invalidation across the cluster.

```jsonc
{
  "value": {
    "version": "2026-11",
    "ruleIds": ["rule_ca_std_01", "rule_ny_dig_02"],
    "timestamp": "2026-10-16T03:45:00.000Z",
  },
}
```

- **Producer:** `apps/tax-service/src/events/producers/tax.producer.ts`
- **Consumers:** `tax-service` (evicts local Redis rule caches), `analytic-service`.

#### `return.requested`

Emitted when a customer submits a valid return request.

```jsonc
{
  "value": {
    "returnId": "ret_9a1c8f3e-2b4a-4d9f-9231-1e9a4f783241",
    "orderId": "order_789123",
    "customerId": "user_2aBcDeFgHiJkLmNoPqRsTuVwX",
    "sellerId": "seller_abc123",
    "totalRefund": "89.50",
    "currency": "USD",
    "itemsCount": 2,
    "requestedAt": "2026-10-21T01:30:00.000Z",
  },
}
```

- **Producer:** `apps/return-service/src/services/return.service.ts` (via outbox)
- **Consumers:** `order-service`, `notification-service`, `analytic-service`.

#### `return.approved`

Emitted when an authorized admin (or automated policy) approves a return request.

```jsonc
{
  "value": {
    "returnId": "ret_9a1c8f3e-2b4a-4d9f-9231-1e9a4f783241",
    "orderId": "order_789123",
    "customerId": "user_2aBcDeFgHiJkLmNoPqRsTuVwX",
    "approvedAt": "2026-10-21T01:35:00.000Z",
    "autoApproved": false,
  },
}
```

- **Producer:** `apps/return-service/src/services/admin-return.service.ts` (via outbox)
- **Consumers:** `shipping-service`, `notification-service`, `email-service`.

#### `return.refund.requested`

Emitted to request payment-service to process an asynchronous Stripe refund.

```jsonc
{
  "value": {
    "returnId": "ret_9a1c8f3e-2b4a-4d9f-9231-1e9a4f783241",
    "orderId": "order_789123",
    "paymentIntentId": "pi_3MtwBwLkdIwHu7ix28a3tqPa",
    "amount": "89.50",
    "currency": "USD",
    "idempotencyKey": "refund_ret_9a1c8f3e_1729474500",
  },
}
```

- **Producer:** `apps/return-service/src/services/admin-return.service.ts` (via outbox)
- **Consumers:** `payment-service`.

#### `return.completed`

Emitted after Stripe confirms successful refund execution and the return lifecycle concludes.

```jsonc
{
  "value": {
    "returnId": "ret_9a1c8f3e-2b4a-4d9f-9231-1e9a4f783241",
    "orderId": "order_789123",
    "customerId": "user_2aBcDeFgHiJkLmNoPqRsTuVwX",
    "paymentIntentId": "pi_3MtwBwLkdIwHu7ix28a3tqPa",
    "amount": "89.50",
    "currency": "USD",
    "refundedAt": "2026-10-21T01:40:00.000Z",
  },
}
```

- **Producer:** `apps/return-service/src/workers/consumers.ts` (via outbox)
- **Consumers:** `order-service`, `notification-service`, `email-service`, `analytic-service`.

#### `pricing.price.created`

Emitted when a new base product price or variant price is established in pricing-service.

```jsonc
{
  "value": {
    "priceId": "d3b07384-d113-460b-8d82-0199d690a789",
    "priceListId": "b1a07384-d113-460b-8d82-0199d690a123",
    "productId": "42",
    "basePrice": 49.99,
    "currency": "USD",
    "timestamp": "2026-10-21T18:00:00.000Z",
  },
}
```

- **Producer:** `apps/pricing-service/src/services/pricing.service.ts`, `apps/pricing-service/src/kafka/consumer.ts`
- **Consumers:** `catalog-service`, `search-service`.

#### `pricing.price.updated`

Emitted when a product or variant's base price or compare-at price is changed in pricing-service.

```jsonc
{
  "value": {
    "priceId": "d3b07384-d113-460b-8d82-0199d690a789",
    "productId": "42",
    "oldPrice": 49.99,
    "newPrice": 39.99,
    "compareAtPrice": 59.99,
    "currency": "USD",
    "changeReason": "Holiday Flash Sale",
    "timestamp": "2026-10-21T18:30:00.000Z",
  },
}
```

- **Producer:** `apps/pricing-service/src/services/pricing.service.ts`
- **Consumers:** `cart-service` (recalculates active cart lines), `catalog-service` (updates read model & Redis cache), `search-service` (updates OpenSearch document partial), `wishlist-service` (triggers price drop alerts).

#### `pricing.quote.created`

Emitted when an authoritative pricing quote is generated and persisted for checkout or order creation.

```jsonc
{
  "value": {
    "quoteId": "quote_1792604000_abc123",
    "currency": "USD",
    "subtotal": 89.99,
    "totalDiscount": 10.0,
    "promotionDiscount": 5.0,
    "finalTotal": 74.99,
    "customerGroup": "registered_user",
    "itemCount": 2,
    "timestamp": "2026-10-21T18:45:00.000Z",
  },
}
```

- **Producer:** `apps/pricing-service/src/services/quote.service.ts`
- **Consumers:** `analytic-service`.

#### `vendor.registered`

Emitted when a new business entity registers and submits initial information.

```jsonc
{
  "value": {
    "vendorId": "vnd_8492049102",
    "legalName": "Apex Technologies LLC",
    "taxId": "XX-XXXXXXX",
    "country": "US",
    "status": "PENDING_VERIFICATION",
    "contactEmail": "admin@apextech.com",
    "timestamp": "2026-10-22T02:00:00.000Z",
  },
}
```

- **Producer:** `apps/vendor-service/src/modules/vendors/vendors.service.ts`
- **Consumers:** `notification-service` (alerts admin of new submission), `email-service` (sends confirmation email), `analytic-service` (increments registration KPIs).

#### `vendor.verified`

Emitted when an administrator or verification provider completes KYB approval.

```jsonc
{
  "value": {
    "vendorId": "vnd_8492049102",
    "legalName": "Apex Technologies LLC",
    "status": "VERIFIED",
    "contactEmail": "admin@apextech.com",
    "verifiedAt": "2026-10-22T02:15:00.000Z",
    "reviewedBy": "admin_clerk_id",
  },
}
```

- **Producer:** `apps/vendor-service/src/modules/admin/admin-vendors.service.ts`
- **Consumers:** `user-service` (promotes user profile `isSeller: true`), `notification-service`, `email-service`, `analytic-service`.

#### `vendor.rejected`

Emitted when KYB documentation is rejected or requires correction.

```jsonc
{
  "value": {
    "vendorId": "vnd_8492049102",
    "legalName": "Apex Technologies LLC",
    "status": "REJECTED",
    "reason": "Business registration document expired",
    "contactEmail": "admin@apextech.com",
    "reviewedBy": "admin_clerk_id",
  },
}
```

- **Producer:** `apps/vendor-service/src/modules/admin/admin-vendors.service.ts`
- **Consumers:** `notification-service`, `email-service`.

#### `vendor.escrow.credited`

Emitted when an order is created or payment confirmed, crediting the merchant's escrow buffer after deducting platform commission.

```jsonc
{
  "value": {
    "eventId": "evt_123456",
    "eventType": "vendor.escrow.credited",
    "vendorId": "550e8400-e29b-41d4-a716-446655440000",
    "orderId": "ord_9841249",
    "grossAmount": 25000,
    "commissionRate": 8.5,
    "commissionAmount": 2125,
    "netAmount": 22875,
    "currency": "PKR",
    "timestamp": "2026-10-28T12:00:00.000Z",
  },
}
```

- **Producer:** `apps/vendor-service/src/modules/settlements/settlements.service.ts`
- **Consumers:** `analytic-service`, `notification-service`.

#### `vendor.escrow.released`

Emitted when the 7-day post-delivery customer return window buffer matures and escrowed funds unlock into the merchant's available balance.

```jsonc
{
  "value": {
    "eventId": "evt_123457",
    "eventType": "vendor.escrow.released",
    "vendorId": "550e8400-e29b-41d4-a716-446655440000",
    "orderId": "ord_9841249",
    "releasedAmount": 22875,
    "currency": "PKR",
    "releasedAt": "2026-10-28T14:30:00.000Z",
  },
}
```

- **Producer:** `apps/vendor-service/src/modules/settlements/settlements.service.ts`
- **Consumers:** `analytic-service`, `notification-service`.

#### `vendor.payout.requested`

Emitted when an authenticated merchant requests an on-demand withdrawal of matured available funds.

```jsonc
{
  "value": {
    "eventId": "evt_123458",
    "eventType": "vendor.payout.requested",
    "payoutRequestId": "660e8400-e29b-41d4-a716-446655440001",
    "vendorId": "550e8400-e29b-41d4-a716-446655440000",
    "amount": 20000,
    "currency": "PKR",
    "requestedAt": "2026-10-28T15:00:00.000Z",
  },
}
```

- **Producer:** `apps/vendor-service/src/modules/settlements/settlements.service.ts`
- **Consumers:** `notification-service`, `analytic-service`.

#### `vendor.payout.completed`

Emitted when a consolidated batch or on-demand payout is authorized and bank disbursement executes.

```jsonc
{
  "value": {
    "eventId": "evt_123459",
    "eventType": "vendor.payout.completed",
    "payoutRequestId": "660e8400-e29b-41d4-a716-446655440001",
    "vendorId": "550e8400-e29b-41d4-a716-446655440000",
    "amount": 20000,
    "currency": "PKR",
    "transactionReference": "RAAST-TRX-9481920",
    "completedAt": "2026-10-28T15:15:00.000Z",
  },
}
```

- **Producer:** `apps/vendor-service/src/modules/settlements/settlements.service.ts`
- **Consumers:** `notification-service`, `email-service`, `analytic-service`.

#### `seller.created`

Emitted when a new storefront profile is initialized under a verified vendor entity.

```jsonc
{
  "value": {
    "sellerId": "sel_019a2b3c4d5e",
    "vendorId": "vnd_8492049102",
    "storeName": "Apex Gadgets Official",
    "slug": "apex-gadgets",
    "contactEmail": "store@apextech.com",
    "createdAt": "2026-10-22T02:20:00.000Z",
  },
}
```

- **Producer:** `apps/seller-service/src/routes/seller.routes.ts`
- **Consumers:** `user-service` (promotes user profile `isSeller: true`), `notification-service`, `email-service`, `analytic-service`.

#### `seller.activated`

Emitted when a storefront becomes active and eligible to receive customer orders.

```jsonc
{
  "value": {
    "sellerId": "sel_019a2b3c4d5e",
    "storeName": "Apex Gadgets Official",
    "slug": "apex-gadgets",
    "status": "ACTIVE",
    "activatedAt": "2026-10-22T02:25:00.000Z",
  },
}
```

- **Producer:** `apps/seller-service/src/routes/admin.routes.ts`
- **Consumers:** `user-service` (promotes user profile `isSeller: true`), `notification-service`, `email-service`, `analytic-service`.

#### `seller.updated`

Emitted when seller account status or primary contact properties are modified.

```jsonc
{
  "value": {
    "sellerId": "sel_019a2b3c4d5e",
    "updatedFields": ["status"],
    "updatedAt": "2026-10-22T02:26:00.000Z",
  },
}
```

- **Producer:** `apps/seller-service/src/routes/seller.routes.ts`, `apps/seller-service/src/routes/admin.routes.ts`
- **Consumers:** `notification-service`, `analytic-service`.

#### `seller.suspended`

Emitted when a marketplace seller is suspended for compliance or operational policy violations.

```jsonc
{
  "value": {
    "sellerId": "sel_019a2b3c4d5e",
    "vendorId": "vnd_8492049102",
    "reason": "Repeated order fulfillment delays beyond SLA",
    "suspendedAt": "2026-10-22T02:27:00.000Z",
  },
}
```

- **Producer:** `apps/seller-service/src/routes/admin.routes.ts`, `apps/seller-service/src/routes/seller.routes.ts`
- **Consumers:** `email-service`, `notification-service`, `analytic-service`.

#### `seller.storefront.updated`

Emitted when a seller modifies store branding, tagline, or toggles vacation mode.

```jsonc
{
  "value": {
    "sellerId": "sel_019a2b3c4d5e",
    "storeId": "str_019a2b3c4d5e",
    "storeName": "Apex Gadgets Flagship",
    "slug": "apex-gadgets",
    "vacationMode": false,
    "status": "ACTIVE",
    "updatedAt": "2026-10-22T02:28:00.000Z",
  },
}
```

- **Producer:** `apps/seller-service/src/routes/seller.routes.ts`
- **Consumers:** `notification-service`, `analytic-service`.

#### `commission.calculated`

Emitted when marketplace commission is calculated for an order or quote preview.

```jsonc
{
  "value": {
    "orderId": "ord_019a2b3c4d5e",
    "calculationId": "calc_019a2b3c4d5e",
    "totalCommission": 125.5,
    "currency": "PKR",
    "itemsCount": 2,
    "timestamp": "2026-11-04T02:00:00.000Z",
  },
}
```

- **Producer:** `apps/commission-service/src/services/commission.service.ts`
- **Consumers:** `pricing-service`, `order-service`, `analytic-service`.

#### `commission.accrued`

Emitted when an order payment is successfully captured, formally establishing platform commission obligations for seller payout settlement.

```jsonc
{
  "value": {
    "orderId": "ord_019a2b3c4d5e",
    "calculationId": "calc_019a2b3c4d5e",
    "totalCommission": 125.5,
    "currency": "PKR",
    "itemsCount": 2,
    "timestamp": "2026-11-04T02:00:00.000Z",
  },
}
```

- **Producer:** `apps/commission-service/src/services/commission.service.ts`
- **Consumers:** `payout-service`, `analytic-service`, `notification-service`.

#### `commission.adjusted`

Emitted when customer returns or partial refunds require adjusting previous commission accruals.

```jsonc
{
  "value": {
    "orderId": "ord_019a2b3c4d5e",
    "returnId": "ret_019a2b3c4d5e",
    "originalCalculationId": "calc_019a2b3c4d5e",
    "adjustedCommission": -62.75,
    "refundAmount": 1000.0,
    "timestamp": "2026-11-04T02:05:00.000Z",
  },
}
```

- **Producer:** `apps/commission-service/src/services/commission.service.ts`
- **Consumers:** `payout-service`, `analytic-service`.

#### `commission.reversed`

Emitted when full order cancellation, chargeback, or fraud investigation forces a 100% reversal of commission claims.

```jsonc
{
  "value": {
    "orderId": "ord_019a2b3c4d5e",
    "calculationId": "calc_019a2b3c4d5e",
    "reason": "order_cancelled",
    "timestamp": "2026-11-04T02:06:00.000Z",
  },
}
```

- **Producer:** `apps/commission-service/src/services/commission.service.ts`
- **Consumers:** `payout-service`, `analytic-service`.

#### `payout.scheduled`

Emitted when an automated or manual settlement batch schedules a seller payout.

```jsonc
{
  "value": {
    "payoutId": "pay_019a2b3c4d5e",
    "payoutNumber": "PO-202611-0001",
    "sellerId": "seller_019a2b3c4d5e",
    "batchId": "batch_019a2b3c4d5e",
    "amount": 250000,
    "netAmount": 249500,
    "currency": "PKR",
    "timestamp": "2026-11-04T02:10:00.000Z",
  },
}
```

- **Producer:** `apps/payout-service/src/payouts/payouts.service.ts`
- **Consumers:** `notification-service`, `analytic-service`.

#### `payout.processing`

Emitted when the payout provider adapter submits the transaction for processing.

```jsonc
{
  "value": {
    "payoutId": "pay_019a2b3c4d5e",
    "payoutNumber": "PO-202611-0001",
    "sellerId": "seller_019a2b3c4d5e",
    "provider": "STRIPE_CONNECT",
    "amount": 250000,
    "currency": "PKR",
    "timestamp": "2026-11-04T02:11:00.000Z",
  },
}
```

- **Producer:** `apps/payout-service/src/payouts/payouts.service.ts`
- **Consumers:** `analytic-service`.

#### `payout.completed`

Emitted when the payout provider confirms funds have settled successfully to the seller account.

```jsonc
{
  "value": {
    "payoutId": "pay_019a2b3c4d5e",
    "payoutNumber": "PO-202611-0001",
    "sellerId": "seller_019a2b3c4d5e",
    "providerReference": "tr_1abc123xyz",
    "amount": 249500,
    "currency": "PKR",
    "settledAt": "2026-11-04T02:15:00.000Z",
    "timestamp": "2026-11-04T02:15:00.000Z",
  },
}
```

- **Producer:** `apps/payout-service/src/payouts/payouts.service.ts`
- **Consumers:** `notification-service`, `email-service`, `analytic-service`.

#### `payout.failed`

Emitted when a payout transaction is declined or fails provider validation.

```jsonc
{
  "value": {
    "payoutId": "pay_019a2b3c4d5e",
    "payoutNumber": "PO-202611-0001",
    "sellerId": "seller_019a2b3c4d5e",
    "failureReason": "invalid_routing_number",
    "amount": 250000,
    "currency": "PKR",
    "timestamp": "2026-11-04T02:12:00.000Z",
  },
}
```

- **Producer:** `apps/payout-service/src/payouts/payouts.service.ts`
- **Consumers:** `notification-service`, `email-service`, `analytic-service`.

#### `payout.reconciled`

Emitted when settlement statements and provider callback batches have been audited and matched.

```jsonc
{
  "value": {
    "batchId": "batch_019a2b3c4d5e",
    "totalPayouts": 42,
    "totalSettledAmount": 10500000,
    "currency": "PKR",
    "reconciledCount": 41,
    "failedCount": 1,
    "timestamp": "2026-11-04T02:30:00.000Z",
  },
}
```

- **Producer:** `apps/payout-service/src/payouts/payouts.service.ts`
- **Consumers:** `analytic-service`.

### Fraud events

#### `fraud.assessment.completed`

Emitted immediately when a synchronous risk assessment evaluates rules, models, and signals, returning a score and decision.

```jsonc
{
  "value": {
    "assessmentId": "550e8400-e29b-41d4-a716-446655440000",
    "workflow": "ORDER",
    "entityId": "order_6728a01f92e...",
    "userId": "user_2smV4...",
    "sellerId": "seller_abc123",
    "riskScore": 75,
    "decision": "REVIEW",
    "triggeredRules": ["VELOCITY_BURST", "GEO_IP_MISMATCH"],
    "failModeUsed": false,
    "timestamp": "2026-11-04T12:00:00.000Z",
  },
}
```

- **Producer:** `apps/fraud-service/app/services/fraud_service.py`
- **Consumers:** `analytic-service`.

#### `fraud.risk.detected`

Emitted when a transaction or entity triggers high-risk rules (`decision == "REVIEW"` or `"BLOCK"`). Downstream services consume this event to quarantine pending orders, freeze vendor escrow balances, place payouts on administrative hold, or flag return shipments for manual inspection.

```jsonc
{
  "value": {
    "assessmentId": "550e8400-e29b-41d4-a716-446655440000",
    "workflow": "PAYMENT",
    "entityId": "cs_test_a1b2c3d4",
    "userId": "user_2smV4...",
    "sellerId": "seller_abc123",
    "riskScore": 90,
    "decision": "BLOCK",
    "triggeredRules": ["CARD_TESTING_BURST", "KNOWN_FRAUD_FINGERPRINT"],
    "timestamp": "2026-11-04T12:00:01.000Z",
  },
}
```

- **Producer:** `apps/fraud-service/app/services/fraud_service.py`
- **Consumers:** `order-service` (saga quarantine & cancellation), `payout-service` (payout holds), `vendor-service` (escrow holds), `return-service` (inspection routing), `notification-service`, `analytic-service`.

#### `fraud.case.created`

Emitted when a suspicious transaction is routed into the analyst investigation queue for manual verification.

```jsonc
{
  "value": {
    "caseId": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    "assessmentId": "550e8400-e29b-41d4-a716-446655440000",
    "workflow": "PAYOUT",
    "entityId": "payout_019b8c7d6e",
    "priority": "HIGH",
    "riskScore": 78,
    "timestamp": "2026-11-04T12:00:02.000Z",
  },
}
```

- **Producer:** `apps/fraud-service/app/services/fraud_service.py`
- **Consumers:** `order-service`, `payout-service`, `vendor-service`, `return-service`, `notification-service`, `analytic-service`.

#### `fraud.case.resolved`

Emitted when a fraud analyst or automated review completes case adjudication (`APPROVE`, `BLOCK`, or `DISMISS`), lifting or finalizing downstream security holds.

```jsonc
{
  "value": {
    "caseId": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    "analystId": "user_admin_987",
    "decision": "APPROVE",
    "notes": "Verified customer phone confirmation and identity documents.",
    "timestamp": "2026-11-04T12:30:00.000Z",
  },
}
```

- **Producer:** `apps/fraud-service/app/services/fraud_service.py`
- **Consumers:** `order-service`, `payout-service`, `vendor-service`, `return-service`, `notification-service`, `analytic-service`.

### Support events

#### `support.ticket.created`

Emitted when a customer, seller, or administrator submits a new support ticket.

```jsonc
{
  "value": {
    "ticketId": "a2f2d66c-948a-46ef-bd45-9ead188d250b",
    "ticketNumber": "TKT-2026-72490",
    "subject": "Order fulfillment delayed",
    "categoryCode": "ORDER_INQUIRY",
    "priority": "MEDIUM",
    "status": "OPEN",
    "source": "CUSTOMER",
    "customerId": "cust_usr_test_001",
    "orderId": "ord_test_9912",
    "timestamp": "2026-11-05T02:00:00.000Z",
  },
}
```

- **Producer:** `apps/support-service/src/modules/tickets/tickets.service.ts`
- **Consumers:** `notification-service`, `email-service`, `analytic-service`, `chat-service`.

#### `support.ticket.assigned`

Emitted when an administrator or automated dispatcher assigns a ticket to a support agent or specialized team queue.

```jsonc
{
  "value": {
    "ticketId": "a2f2d66c-948a-46ef-bd45-9ead188d250b",
    "ticketNumber": "TKT-2026-72490",
    "assignedBy": "admin_usr_test_001",
    "assignedTo": "agent_usr_test_001",
    "assignedTeam": "SELLER_OPS",
    "timestamp": "2026-11-05T02:05:00.000Z",
  },
}
```

- **Producer:** `apps/support-service/src/modules/tickets/tickets.service.ts`
- **Consumers:** `notification-service`, `analytic-service`.

#### `support.ticket.updated`

Emitted upon ticket status transitions, priority updates, or team escalations.

```jsonc
{
  "value": {
    "ticketId": "a2f2d66c-948a-46ef-bd45-9ead188d250b",
    "ticketNumber": "TKT-2026-72490",
    "previousStatus": "OPEN",
    "newStatus": "WAITING_ON_CUSTOMER",
    "updatedBy": "agent_usr_test_001",
    "timestamp": "2026-11-05T02:10:00.000Z",
  },
}
```

- **Producer:** `apps/support-service/src/modules/tickets/tickets.service.ts`
- **Consumers:** `notification-service`, `analytic-service`.

#### `support.ticket.resolved`

Emitted when an agent or customer marks a ticket resolved, recording total resolution time and SLA compliance.

```jsonc
{
  "value": {
    "ticketId": "a2f2d66c-948a-46ef-bd45-9ead188d250b",
    "ticketNumber": "TKT-2026-72490",
    "resolvedBy": "cust_usr_test_001",
    "resolutionTimeMinutes": 45,
    "slaBreached": false,
    "timestamp": "2026-11-05T02:45:00.000Z",
  },
}
```

- **Producer:** `apps/support-service/src/modules/tickets/tickets.service.ts`
- **Consumers:** `notification-service`, `email-service`, `analytic-service`.

### Chat events

#### `chat.conversation.created`

Emitted when a new buyer-to-seller or live support conversation thread is initiated.

```jsonc
{
  "value": {
    "conversationId": "011726e7-c477-4675-9a47-c34de0b2c73e",
    "type": "DIRECT_BUYER_SELLER",
    "createdById": "user_buyer_test_001",
    "participantUserIds": ["user_buyer_test_001", "seller_merchant_001"],
    "sellerId": "seller_merchant_001",
    "ticketId": null,
    "orderId": "order_ord_001",
    "createdAt": "2026-11-05T03:00:00.000Z",
  },
}
```

- **Producer:** `apps/chat-service/src/services/conversation.service.ts`
- **Consumers:** `notification-service`, `support-service`, `analytic-service`.

#### `chat.message.created`

Emitted when a participant sends a message or attachment into a conversation thread.

```jsonc
{
  "value": {
    "messageId": "ab5f3066-d3c8-4fa6-a7b6-e5c9f86290ac",
    "conversationId": "011726e7-c477-4675-9a47-c34de0b2c73e",
    "conversationType": "DIRECT_BUYER_SELLER",
    "senderId": "user_buyer_test_001",
    "senderRole": "BUYER",
    "content": "Hi, is this jacket available in XL?",
    "messageType": "TEXT",
    "recipientUserIds": ["seller_merchant_001"],
    "sellerId": "seller_merchant_001",
    "ticketId": null,
    "orderId": "order_ord_001",
    "createdAt": "2026-11-05T03:00:05.000Z",
  },
}
```

- **Producer:** `apps/chat-service/src/services/message.service.ts`
- **Consumers:** `notification-service`, `email-service`, `fraud-service`, `analytic-service`.

#### `chat.message.reported`

Emitted when an end user or staff member flags a message for abuse, scam, or terms violation.

```jsonc
{
  "value": {
    "reportId": "rep_f98c7634-11e2-411a-966a",
    "messageId": "ab5f3066-d3c8-4fa6-a7b6-e5c9f86290ac",
    "conversationId": "011726e7-c477-4675-9a47-c34de0b2c73e",
    "reporterUserId": "seller_merchant_001",
    "reportedUserId": "user_buyer_test_001",
    "reason": "Off-platform payment solicitation",
    "category": "SCAM_OR_FRAUD",
    "reportedAt": "2026-11-05T03:05:00.000Z",
  },
}
```

- **Producer:** `apps/chat-service/src/services/message.service.ts`
- **Consumers:** `fraud-service`, `support-service`, `analytic-service`.

## Dead-Letter Queue (DLQ) & Poison-Pill Isolation

In distributed event streams, unhandled consumer crashes or infinite reprocessing loops can stall Kafka partitions. `@repo/kafka` embeds an automatic **Poison-Pill Isolation and Dead-Letter Queue (DLQ)** mechanism in `createConsumer`:

```
Incoming Kafka Message
       │
       ▼
 [JSON.parse] ──(SyntaxError / Malformed)──▶ [Fast-Fail to <topic>.dlq] (Attempt 1)
       │
   Valid JSON
       │
       ▼
[topicHandler] ──(Success)──▶ Commit Offset & Record Metrics
       │
   (Failure)
       │
  Attempts < 3?
     ├── Yes ──▶ Sleep with Exponential Backoff (1s, 2s, 4s) ──▶ Retry topicHandler
     └── No  ──▶ Terminal Failure ──▶ Dispatch to <topic>.dlq ──▶ Commit Offset
```

### Standardized DLQ Headers & Metadata

When a message is dispatched to `<topic>.dlq`, the original payload is wrapped and published with metadata headers:

- `x-original-topic`: Source topic name (e.g. `payment.successful`).
- `x-original-partition`: Partition number where the message was received.
- `x-original-offset`: Source offset.
- `x-consumer-group`: Consumer group ID processing the message.
- `x-error-message`: Extracted error message.
- `x-error-name`: Error constructor name (e.g. `SyntaxError`, `ZodError`).
- `x-error-stack`: Truncated stack trace for auditing.
- `x-attempt-count`: Total number of processing attempts made before isolation.
- `x-is-poison-pill`: `"true"` if fast-failed on malformed payload; `"false"` if failed after retries.
- `x-failed-at`: ISO 8601 timestamp.

### Consumer Retry Configuration

Consumers configure retry and DLQ behavior via `ConsumerRetryOptions`:

```ts
await consumer.consume(topics, handlers, {
  enableDlq: true, // Default: true
  maxRetries: 3, // Default: 3
  initialRetryDelayMs: 1000, // Default: 1000ms
  backoffMultiplier: 2, // Default: 2 (1s, 2s, 4s)
  dlqTopicSuffix: ".dlq", // Default: ".dlq"
});
```

### DLQ Replay Engine & Terminal Graveyard Diversion

To recover messages safely from dead-letter queues without risking infinite reprocessing loops or poison-pill storms, Larekmart provides an active **Guarded DLQ Replay Engine**:

```
      [DLQ Message in <topic>.dlq]
                   │
                   ▼
       [Operator / CLI Replay]
                   │
         Replay Count < 3?
          ├── Yes ──▶ Stamp Headers:
          │            • x-larekmart-replay-count = N + 1
          │            • x-larekmart-replayed-by  = <admin | cli>
          │            • x-larekmart-replayed-at  = <ISO timestamp>
          │            • x-larekmart-payload-modified = <bool>
          │           Republish to Source Topic (<topic>)
          │
          └── No  ──▶ Exceeded Max Replay Threshold (>= 3)
                      Divert to Graveyard Topic (<topic>.dlq.parked)
                      Stamp x-larekmart-parked-reason = "EXCEEDED_MAX_REPLAY_THRESHOLD"
```

#### Replay Commands & Interfaces

1. **Terminal CLI (`pnpm dlq`):**
   - `pnpm dlq list [filter]`: Scan cluster for all DLQ topics and unread backlog counts.
   - `pnpm dlq inspect <topic> [limit]`: Inspect failed records, error stacks, headers, and poison pills.
   - `pnpm dlq replay <topic> <partition> <offset> [--by <operator>]`: Safely republish with loop-prevention guards.

2. **Admin Web Control Center (`apps/admin/src/app/(dashboard)/kafka-dlq`):**
   - Real-time OpenSearch full-text querying across `larekmart-dlq-records`.
   - Inspection sheet with stack trace analysis and inline JSON payload editor to sanitize broken records before replay.
   - Authenticated API Gateway routes at `/api/v1/admin/dlq/*` guarded by Clerk RBAC.

## Ephemeral Real-Time Event Backplane (Redis Pub/Sub)

For high-velocity, ephemeral UI streaming (such as in-app WebSocket pushes where durable Kafka storage is redundant overhead), microservices utilize dedicated Redis Pub/Sub channels alongside Kafka.

### `notifications:ws:broadcast`

- **Purpose**: Synchronizes in-app real-time WebSocket notifications across scaled `notification-service` pods.
- **Publisher**: `notification-service` (any pod consuming a domain event or API dispatch).
- **Subscribers**: All `notification-service` peer pods.
- **Payload Envelope**:
  ```json
  {
    "event_id": "c1f7a40b-0442-45e0-8a1f-827bb423bc2e",
    "user_id": "user_2s6...",
    "origin_instance_id": "hub_d95e...",
    "payload": {
      "type": "notification",
      "notification": { ... }
    },
    "created_at": 1730718500000
  }
  ```
- **Guarantees**: Instant local delivery, peer forwarding, loop suppression via `origin_instance_id`, non-blocking publication with 2s timeout, and fail-open local fallback. Reference: [docs/plans/notification-service-redis-pubsub-websocket-sync.md](plans/notification-service-redis-pubsub-websocket-sync.md).

### `product.viewed`

- **Purpose**: Buffers high-volume product/category/storefront view spikes asynchronously via Kafka (`ANALYTICS_TOPICS.PRODUCT_VIEWED` / `ProductViewedSchema` in `@repo/types`).
- **Consumers**:
  - `analytic-service` (`internal/ingestion/consumer.go` → `redisClient.TrackUniqueView`) records unique visitors in daily Redis HyperLogLogs (`~12 KB` per key).
  - `recommendation-service` (`app/messaging/consumers/event_consumer.py` → `TrendingTopKSketch`) updates Top-K trending product estimates.
- **Payload Fields**: `productId`, `viewedAt` (required), optional `userId`, `visitorId`, `sessionId`, `entityType` (`"product" | "category" | "storefront"`), `day` (`YYYY-MM-DD`), `categorySlug`, `source`, `eventId`, `metadata`.

## Partition-to-KEDA Scaling, Cross-Language Contracts & Outbox/CDC Parity

### 1. Consumer-Group Scaling & Partition Ceiling Invariant

KEDA cannot scale useful consumer parallelism beyond the number of Kafka partitions assigned to a consumer group (`effectiveParallelism = min(replicas, topicPartitions)`). Every KEDA `ScaledObject` in `infrastructure/kubernetes/base/autoscaling/keda-scaledobjects.yaml` is CI-enforced (`packages/kafka/tests/partition-keda-alignment.test.ts`) to satisfy `maxReplicaCount <= getTopicPartitionCount(topic)` for every trigger topic:

| Workload               | Consumer Group               | `maxReplicaCount` | Trigger Topics & Partitions                                                                   | Effective Ceiling         |
| ---------------------- | ---------------------------- | ----------------- | --------------------------------------------------------------------------------------------- | ------------------------- |
| `email-service`        | `email-service`              | `8`               | `order.created` (16p, Tier 1), `email.dispatch` (16p, Tier 1), `user.registered` (8p, Tier 3) | `min(16, 16, 8) = 8 >= 8` |
| `notification-service` | `notification-service-group` | `10`              | `notification.dispatch` (16p, Tier 1), `order.confirmed` (16p, Tier 1)                        | `min(16, 16) = 16 >= 10`  |
| `analytic-service`     | `analytic-service-group`     | `8`               | `order.created` (16p, Tier 1), `payment.successful` (16p, Tier 1)                             | `min(16, 16) = 16 >= 8`   |

### 2. Cross-Language Event Schema Compatibility (Node.js, Go, Python & Karapace)

- **Canonical Contracts**: 14 cross-language event subjects registered in Karapace Schema Registry (`packages/kafka/src/init-schemas.ts`) backed by shared golden event fixtures (`packages/kafka/schemas/fixtures/cross-language-events.json`).
- **Confluent Wire-Format Parity**: Producers may emit either plain UTF-8 JSON or 5-byte Confluent/Karapace wire format (`[0x00][uint32BE schemaId][UTF-8 JSON]`). All consumers across **Node.js** (`@repo/kafka`), **Go** (`notification-service`, `analytic-service`), and **Python** (`fraud-service`, `recommendation-service`) transparently strip the 5-byte wire header before JSON decoding.
- **Tri-Runtime CI Enforcement**:
  - **Node.js**: `packages/kafka/tests/cross-language-contracts.test.ts` (Draft-07 schema + wire-format round-trip + negative validation)
  - **Go**: `apps/notification-service/internal/consumers/contract_compatibility_test.go` and `apps/analytic-service/internal/ingestion/contract_compatibility_test.go`
  - **Python**: `apps/fraud-service/tests/test_contract_compatibility.py` and `apps/recommendation-service/tests/unit/test_contract_compatibility.py`

### 3. Debezium CDC vs. Polling Outbox Consistency Matrix

All outbox-backed producers share identical durability semantics (`acks=all`, at-least-once delivery, deterministic partition keys, `x-event-id` correlation headers, W3C trace propagation, and Prometheus/Alertmanager coverage), verified by `packages/kafka/tests/outbox-cdc-consistency.test.ts`:

| Service                                                                  | Mechanism                                                                         | Backing Store                                          | Durability / Retry Policy                                                                                                                                              | Headers Propagated                                                    | Alerts & Ownership                                                                                                        |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `inventory-service`                                                      | Debezium CDC (`INVENTORY_OUTBOX_CDC_MODE=true`) or Polling fallback               | PostgreSQL (`inventory_db.outbox_events`)              | `pgoutput` WAL (`filtered` pub, 10s heartbeat, RF=3 offsets, `acks=all`, idempotent producer) / FIFO relay + 7d purge                                                  | `x-event-id`, `x-aggregate-type`, `eventType`                         | `PostgresReplicationSlotInactive`, `PostgresReplicationSlotLagHigh`, `DebeziumServerDown`, `InventoryOutboxFallbackSpike` |
| `payout-service`                                                         | Debezium CDC                                                                      | PostgreSQL (`payout_db.outbox_events`)                 | `pgoutput` WAL (`filtered` pub, 10s heartbeat, RF=3 offsets, `acks=all`, idempotent producer)                                                                          | `x-event-id`, `x-aggregate-type`, `eventType`                         | `PostgresReplicationSlotInactive`, `PostgresReplicationSlotLagHigh`, `DebeziumServerDown`                                 |
| `order-service`                                                          | Transactional Outbox + Polling Sweeper                                            | MongoDB (`outbox_events`)                              | Atomic MongoDB replica-set TX (`Order` + `OutboxEvent`) + Redis leader election + fencing tokens + standalone recovery sweeper                                         | `x-event-id`, `x-outbox-mechanism`, `x-outbox-service`, `traceparent` | `PollingOutboxPublishFailureSpike`, `PollingOutboxBacklogHigh`                                                            |
| `payment-service`                                                        | State Redis Durable Outbox                                                        | State Redis (`:6380`, `noeviction` + AOF)              | Bounded retries + dead-letter list (`payment:outbox:dead`) + leader-locked sweeper                                                                                     | `traceparent`                                                         | `PaymentOutboxDeadLettered`, `PaymentOutboxBufferingActive`                                                               |
| `product-service`, `review-service`, `pricing-service`, `return-service` | Transactional Outbox + Polling Sweeper                                            | PostgreSQL / MySQL (`outbox_events` / `return_outbox`) | Leader-locked batch polling, bounded retries (`MAX_RETRIES=5` -> `FAILED`), 7d `PUBLISHED` retention purge                                                             | `x-event-id`, `x-outbox-mechanism`, `x-outbox-service`, `traceparent` | `PollingOutboxPublishFailureSpike`, `PollingOutboxBacklogHigh`                                                            |
| `commission-service`                                                     | Transactional Outbox + Polling Sweeper (shared `@repo/kafka` `createOutboxRelay`) | PostgreSQL (`commission_db.outbox_events`)             | Atomic Drizzle TX enqueue; `FOR UPDATE SKIP LOCKED` leases, bounded retries (`maxAttempts=10` -> `FAILED`), `lockedUntil` retry backoff, fail-loud producer            | `x-event-id`, `x-outbox-mechanism`, `x-outbox-service`, `traceparent` | Structured logs only today (metrics emission backlog); `PollingOutbox*` alerts pending metrics                            |
| `vendor-service`                                                         | Transactional Outbox + Polling Sweeper (shared `@repo/kafka` `createOutboxRelay`) | PostgreSQL (`outbox_events`, Prisma `OutboxEvent`)     | Atomic Prisma `$transaction` enqueue; `FOR UPDATE SKIP LOCKED` leases, bounded retries (`maxAttempts=10` -> `FAILED`), `lockedUntil` retry backoff, fail-loud producer | `x-event-id`, `x-outbox-mechanism`, `x-outbox-service`, `traceparent` | Structured logs only today (metrics emission backlog); `PollingOutbox*` alerts pending metrics                            |

## Security Audit Events (`audit.security.events`)

Append-only stream of security-relevant actions for compliance (SOC 2 / GDPR Art. 32).

- **Contract**: `packages/types/src/audit.ts` (`SecurityAuditEventSchema`, `SecurityAuditEventInputSchema`); broker-side matching types and validation in `packages/kafka/src/audit.ts`.
- **Producer helper**: `publishSecurityAuditEvent(producer, input)` from `@repo/kafka` builds the event (auto `eventId` `aud_*`, `occurredAt`, SHA-256 `ipHash` from `ipAddress`), strips credential/PII metadata keys, partitions by `actorId`, and attaches `x-audit-event-id` / `x-audit-category` / `x-audit-service` headers alongside W3C trace context.
- **Envelope**:

```jsonc
{
  "value": {
    "eventId": "aud_019a2b3c-4d5e-7f80-9a1b-2c3d4e5f6a7b",
    "eventType": "admin.user.status_updated",
    "category": "ADMIN_ACTION",
    "severity": "WARNING",
    "outcome": "SUCCESS",
    "service": "user-service",
    "actorType": "ADMIN",
    "actorId": "user_2abc",
    "targetType": "user",
    "targetId": "usr_019a2b3c4d5e",
    "requestId": "req_019a2b3c4d5e",
    "ipHash": "<64-char lowercase sha256 hex>",
    "occurredAt": "2026-11-04T02:11:00.000Z",
    "metadata": { "status": "SUSPENDED" },
  },
}
```

- **Retention & durability**: `audit.security.events` defaults to 365 days (`KAFKA_AUDIT_RETENTION_MS` override), `cleanup.policy=delete`, `min.insync.replicas=2` on multi-broker clusters, 256MB segments.
- **Emitted by**: `user-service` admin account status changes (`apps/user-service/src/controllers/user.controller.ts`); other services adopt the helper for auth failures, rate-limit triggers, authorization rejections, secret access, and admin mutations.
- **Tests**: `packages/types/tests/audit.test.ts`, `packages/kafka/tests/security-audit.test.ts`.
- **Not yet present**: a dedicated downstream consumer/sink (e.g. immutable object-storage archive or SIEM forwarding) — events currently land on Kafka and are available for replay/consumption.

## Adding or changing an event

1. Decide whether the change is additive (new optional field) or breaking (rename,
   type change, removal). Treat anything non-additive as breaking.
2. Update the payload's TypeScript type in `@repo/types` and its JSON Schema + golden fixture in `packages/kafka/src/init-schemas.ts` & `packages/kafka/schemas/fixtures/cross-language-events.json`.
3. Update the producer.
4. Update **every** consumer (Node.js, Go, Python) and its handler.
5. Update this registry table and the topic's section above.
6. Update the relevant `AGENTS.md`/skill if the convention itself changed.
7. Run cross-language contract tests (`pnpm --filter @repo/kafka test`, `go test ./...`, `pytest`) and verify against local Kafka UI at `:8080`.

> Consumers default to `fromBeginning: false` (explicitly opt-in via `KAFKA_FROM_BEGINNING=true`
> or per-topic `fromBeginning: true` for backfill/read-model rebuilders). Keep consumers
> idempotent and defensive about missing or legacy fields during replay or schema evolution.

## Tiered Retention & Hyperscale Consumers (M1–M2)

- **Tiered retention**: high-volume domain topics use per-tier retention overrides configured via `KAFKA_*_RETENTION_MS` variables in the root `.env.example` (see `docs/DATA-PLANE-SCALING.md`). Broker defaults apply when the override is unset.
- **Consumer scaling**: Kafka consumer groups scale on lag through KEDA `ScaledObject`s; poison pills are isolated to the DLQ so lag-driven scale-out cannot amplify a failing consumer.
- **Transactional outbox & inbox**: `order-service` and `payment-service` persist outbox/inbox state in their primary databases (`OUTBOX_BATCH_SIZE`, `OUTBOX_POLL_INTERVAL_MS`, `PAYMENT_DB_OUTBOX_*`, `PAYMENT_WEBHOOK_INBOX_LEASE_MS`) to guarantee exactly-once effects across retries.
- **Seller-order projection**: `order-service` emits seller-order projections controlled by `ORDER_SELLER_PROJECTION_ENABLED` for seller analytics and hyperscale read paths.
- **Cross-cell / cross-region replication**: reconciliation consumers handle cross-cell and active-passive regional convergence; see `docs/CELL-ARCHITECTURE.md` and `docs/MULTI-REGION-DR.md`.
