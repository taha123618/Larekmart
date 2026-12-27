# Payment Service (`apps/payment-service`)

Microservice responsible for Stripe checkout session management, webhook signature verification, and event-driven Stripe catalog synchronization.

## Tech Stack

- **Framework**: Hono 4 (running on `@hono/node-server`)
- **Payments**: Stripe Node SDK, JazzCash, EasyPaisa, COD adapters
- **Database**: PostgreSQL (`payment_db` via `pg` — durable `payment_reconciliation_records` & `cod_collections` tables with idempotent transaction keys and `SELECT ... FOR UPDATE` remittance locking)
- **Messaging**: Apache Kafka (`@repo/kafka`)
- **State / Outbox**: State Redis (`@repo/redis`)
- **Auth**: Clerk (`@hono/clerk-auth`)
- **Port**: `8002`

## Endpoints

- `POST /sessions/create-checkout-session`: Initializes a Stripe custom checkout session (guarded by `shouldBeUser`).
- `GET /sessions/:id`: Retrieves checkout session status.
- `POST /webhooks/stripe`: Receives and verifies Stripe webhook events (`checkout.session.completed`).
- `POST /api/v1/payments/providers/intent`: Initializes multi-provider payment intents (`STRIPE`, `JAZZCASH`, `EASYPAISA`, `COD`).
- `POST /api/v1/payments/reconcile` & `GET /api/v1/payments/reconcile/summary`: Batch payment settlement reconciliation (admin).
- `POST /api/v1/payments/cod/collect`, `POST /api/v1/payments/cod/remit`, `GET /api/v1/payments/cod/:orderId`: Cash-on-Delivery collection & marketplace remittance lifecycle.
- `GET /health`: Service health check (`status`, `uptime`, `timestamp`).

## Event Integrations

- **Emits**: `payment.successful` (emitted on verified Stripe webhook checkout completion).
- **Consumes**:
  - `product.created`: Synchronizes new products to Stripe.
  - `product.deleted`: Removes/archives products in Stripe.

## Environment Variables

Copy `.env.example` to `.env`:

```env
DATABASE_URL=postgresql://postgres:password123@localhost:6432/payment_db
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
CLERK_SECRET_KEY=sk_test_...
```

## Development Commands

```bash
# Run standalone
pnpm --filter payment-service dev

# Type check
pnpm --filter payment-service check-types

# Build (TypeScript compilation to dist/)
pnpm --filter payment-service build

# Start production build
pnpm --filter payment-service start
```

## Environment Variables (Hyperscale & Webhooks)

See `.env.example` for defaults. Hyperscale-related variables:

- `PAYMENT_DB_OUTBOX_LEASE_MS`, `PAYMENT_DB_OUTBOX_MAX_ATTEMPTS`, `PAYMENT_DB_OUTBOX_RETRY_DELAY_MS` — durable PostgreSQL outbox lease and retry controls.
- `PAYMENT_OUTBOX_POLL_INTERVAL_MS` — outbox poll cadence.
- `PAYMENT_WEBHOOK_INBOX_LEASE_MS` — webhook inbox lease for exactly-once webhook processing.
- `STRIPE_TIMEOUT_MS` — Stripe API request timeout.
- `PG_POOL_MAX` — PostgreSQL connection pool size.
- `REDIS_KEY_PREFIX` — versioned Redis key namespace (default `payment:v1:`).

Data-plane scaling reference: [docs/DATA-PLANE-SCALING.md](../../docs/DATA-PLANE-SCALING.md).
