# `@repo/order-db`

MongoDB connection wrapper, sharded Mongoose `Order` model, unsharded `OrderIdempotency` registry, durable `SagaEarlyAck` inbox, and `OutboxEvent` transactional outbox infrastructure used by `order-service`.

---

## Public API

- `connectOrderDB()`: Establishes connection to MongoDB via `MONGO_URL`, registers all models (`Order`, `OutboxEvent`, `SagaEarlyAck`, `OrderIdempotency`), and syncs indexes outside production.
- `syncOrderIndexes()`: Reconciles schema indexes with MongoDB, dropping stale indexes.
- `Order`: Mongoose model for customer order documents (`{ userId: "hashed" }` sharded).
- `OrderIdempotency`: Unsharded atomic deduplication collection (`_id = paymentSessionId`, 30-day TTL) guaranteeing exactly-once order creation per payment session without violating sharded MongoDB unique-index constraints.
- `SagaEarlyAck`: Durable MongoDB inbox buffering early `inventory.stock.sold` and `tax.calculation.completed` saga confirmations that arrive before the order document is persisted (eliminating Redis-only loss during restarts).
- `OutboxEvent`: Mongoose model for transactional outbox records with batched `claimPendingOutboxEvents()` (`updateMany` + `find`), fencing-token guards, and 7-day TTL.
- `createOutboxEvent(topic, payload, options)`: Creates an outbox event within a transactional MongoDB session.
- `OrderStatus`: Tuple constant (`"pending_confirmation"`, `"confirmed"`, `"success"`, `"failed"`, `"cancelled"`).
- `OrderSchemaType`: TypeScript interface representing an order document.

---

## Horizontal Hashed Sharding & Indexes

To endure high write throughput and prevent single-instance storage I/O bottlenecks during peak shopping events, the `Order` collection enforces:

- **Hashed Shard Key**: `{ userId: "hashed" }`, evenly distributing customer orders across MongoDB cluster shards.
- **Unsharded Atomic Idempotency**: `OrderIdempotency` stores `_id: paymentSessionId` with a 30-day TTL on `createdAt`, while `orders.paymentSessionId` uses a non-unique partial lookup index (`partialFilterExpression: { paymentSessionId: { $type: "string" } }`) compatible with sharded clusters.
- **Compound Scatter-Gather Mitigation Indexes**:
  - `{ sellerId: 1, createdAt: -1 }`: Fast index routing for seller portal dashboard queries.
  - `{ "products.sellerId": 1, createdAt: -1 }`: Line-item vendor lookup acceleration.
  - `{ status: 1, createdAt: -1 }`: Fast indexing for Dual-ACK saga timeout sweepers and reconciliation.
  - `{ status: 1, confirmedOutboxDispatched: 1, updatedAt: 1 }` (partial index on `status: "confirmed", confirmedOutboxDispatched: false`): O(missing) recovery scan for confirmed orders whose `order.confirmed` outbox record requires repair on standalone MongoDB deployments.

---

## Transactional Outbox Collection (`OutboxEvent`)

- Persists outbound Kafka events atomically inside MongoDB transactions alongside order mutations (including COD orders).
- **W3C Trace Continuity**: Stores transport headers (`headers: { traceparent, x-correlation-id }`) to preserve distributed tracing contexts across asynchronous outbox sweeps.
- **Batched Claiming & Fencing**: `claimPendingOutboxEvents()` claims batches in a single `updateMany` + `find` round-trip while enforcing monotonically increasing `fencingToken` guards.
- Automatically purges published events after 7 days via native MongoDB TTL index on `publishedAt`.

---

## Development Commands

```bash
# Type check package
pnpm --filter @repo/order-db check-types
```
