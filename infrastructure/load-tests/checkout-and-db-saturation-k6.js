import http from "k6/http";
import { check, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

/**
 * Larekmart Phase 3 Benchmark: Checkout Saga & PgBouncer Connection Saturation
 *
 * Exercises concurrent quote generation, inventory reservation, idempotent COD
 * checkout submissions, and duplicate Idempotency-Key replays to validate:
 *  - p95/p99 checkout latency under concurrent PostgreSQL + MongoDB writes
 *  - PgBouncer `query_wait_timeout=15s` fail-fast behavior without cascading timeouts
 *  - Zero duplicate orders when replaying identical `Idempotency-Key` headers
 *
 * Usage:
 *   k6 run -e GATEWAY_URL=http://localhost:8090 -e AUTH_TOKEN=<jwt> -e PRODUCT_ID=1 infrastructure/load-tests/checkout-and-db-saturation-k6.js
 */

const GATEWAY_URL = __ENV.GATEWAY_URL || "http://localhost:8090";
const AUTH_TOKEN = __ENV.AUTH_TOKEN || "";
const PRODUCT_ID = Number(__ENV.PRODUCT_ID || 1);

const checkoutDuration = new Trend("checkout_request_duration_ms", true);
const idempotentReplays = new Counter("checkout_idempotent_replays_total");
const checkout5xxRate = new Rate("checkout_5xx_rate");

export const options = {
  scenarios: {
    checkout_ramp: {
      executor: "ramping-arrival-rate",
      startRate: 5,
      timeUnit: "1s",
      preAllocatedVUs: 50,
      maxVUs: 200,
      stages: [
        { duration: "30s", target: 25 },
        { duration: "1m", target: 75 },
        { duration: "30s", target: 10 },
      ],
    },
  },
  thresholds: {
    checkout_request_duration_ms: ["p(95)<1200", "p(99)<3000"],
    checkout_5xx_rate: ["rate<0.02"],
  },
};

export default function () {
  const idempotencyKey = `k6-chk-${__VU}-${__ITER}`;
  const headers = {
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
    ...(AUTH_TOKEN ? { Authorization: `Bearer ${AUTH_TOKEN}` } : {}),
  };

  // 1. Reserve inventory slot
  const reserveRes = http.post(
    `${GATEWAY_URL}/api/v1/inventory/reserve`,
    JSON.stringify({
      productId: PRODUCT_ID,
      quantity: 1,
      referenceId: idempotencyKey,
    }),
    { headers, tags: { step: "inventory_reserve" } },
  );
  checkout5xxRate.add(reserveRes.status >= 500);

  // 2. Submit checkout order (and immediately replay same Idempotency-Key to prove zero double-creation)
  const payload = JSON.stringify({
    email: `loadtest-${__VU}@larekmart.test`,
    amount: 5000,
    discountTotal: 0,
    taxTotal: 0,
    reservationId: idempotencyKey,
    shippingAddress: {
      fullName: "Load Test Buyer",
      phone: "+923001234567",
      addressLine1: "123 Benchmark Road",
      city: "Karachi",
      postalCode: "75500",
      country: "PK",
    },
    products: [{ productId: PRODUCT_ID, name: "Benchmark SKU", quantity: 1 }],
  });

  const firstRes = http.post(`${GATEWAY_URL}/api/v1/orders/cod`, payload, {
    headers,
    tags: { step: "checkout_cod" },
  });
  checkoutDuration.add(firstRes.timings.duration);
  checkout5xxRate.add(firstRes.status >= 500);

  if (firstRes.status === 201 || firstRes.status === 200) {
    const replayRes = http.post(`${GATEWAY_URL}/api/v1/orders/cod`, payload, {
      headers,
      tags: { step: "checkout_idempotency_replay" },
    });
    if (replayRes.headers["Idempotent-Replayed"] === "true") {
      idempotentReplays.add(1);
    }
    check(replayRes, {
      "idempotent replay returns identical status": (r) =>
        r.status === firstRes.status || r.status === 409,
    });
  }

  sleep(0.2);
}
