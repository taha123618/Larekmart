import http from "k6/http";
import { check } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

/**
 * LarekMart Progressive Marketplace Capacity Benchmark (k6)
 *
 * Implements the 5-workload mixed marketplace benchmark plan from
 * `docs/SCALABILITY-ROADMAP.md`:
 *   - product_browsing   : 1,000 req/s target  (p95 < 300ms, err < 1%)
 *   - search_requests    :   500 req/s target  (p95 < 300ms, err < 1%)
 *   - cart_operations    :   200 req/s target  (p95 < 400ms, err < 1%)
 *   - checkout_lifecycle :   100 req/s target  (p95 < 800ms, err < 1%)
 *   - hot_sku_contention : 1,000 req/s target  (zero oversell, fast-reject p95 < 50ms)
 *
 * Usage:
 *   # Local smoke run (10% of Milestone-1 rates for 30s):
 *   SCALE_FACTOR=0.1 DURATION=30s k6 run infrastructure/load-tests/marketplace-mixed-benchmark-k6.js
 *
 *   # Full Milestone-1 benchmark against staging/cluster:
 *   GATEWAY_URL=https://staging-api.larekmart.com AUTH_TOKEN=<jwt> ADMIN_TOKEN=<admin_jwt> \
 *     SCALE_FACTOR=1.0 DURATION=5m k6 run infrastructure/load-tests/marketplace-mixed-benchmark-k6.js
 */

const GATEWAY_URL = __ENV.GATEWAY_URL || "http://localhost:8090";
const AUTH_TOKEN = __ENV.AUTH_TOKEN || "";
const ADMIN_TOKEN = __ENV.ADMIN_TOKEN || AUTH_TOKEN;
const SCALE_FACTOR = Math.max(0.05, Number(__ENV.SCALE_FACTOR || "0.1"));
const DURATION = __ENV.DURATION || "1m";
const HOT_PRODUCT_ID = Number(__ENV.HOT_PRODUCT_ID || "99999");
const HOT_VARIANT_ID = __ENV.HOT_VARIANT_ID || "flash-sale-v1";
const HOT_WAREHOUSE_ID = __ENV.HOT_WAREHOUSE_ID || "pk_khi_01";

const browseLatency = new Trend("marketplace_browse_duration_ms", true);
const searchLatency = new Trend("marketplace_search_duration_ms", true);
const cartLatency = new Trend("marketplace_cart_duration_ms", true);
const checkoutLatency = new Trend("marketplace_checkout_duration_ms", true);
const hotSkuFastRejectLatency = new Trend(
  "marketplace_hot_sku_fast_reject_ms",
  true,
);
const unexpectedErrorRate = new Rate("marketplace_unexpected_error_rate");
const timeoutRate = new Rate("marketplace_timeout_rate");
const hotSkuAccepted = new Counter("marketplace_hot_sku_accepted_total");
const hotSkuRejected = new Counter("marketplace_hot_sku_rejected_total");

// A status of 0 or k6 error_code 1050 (request timeout) counts as a timeout.
function recordTimeout(res) {
  const isTimeout =
    res.status === 0 ||
    res.error_code === 1050 ||
    (typeof res.error === "string" && /timeout/i.test(res.error));
  timeoutRate.add(isTimeout);
}

function scaledRate(baseRps) {
  return Math.max(1, Math.round(baseRps * SCALE_FACTOR));
}

export const options = {
  scenarios: {
    product_browsing: {
      executor: "constant-arrival-rate",
      rate: scaledRate(1000),
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: Math.max(10, Math.round(200 * SCALE_FACTOR)),
      maxVUs: Math.max(50, Math.round(4000 * SCALE_FACTOR)),
      exec: "browseScenario",
    },
    search_requests: {
      executor: "constant-arrival-rate",
      rate: scaledRate(500),
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: Math.max(10, Math.round(100 * SCALE_FACTOR)),
      maxVUs: Math.max(50, Math.round(2000 * SCALE_FACTOR)),
      exec: "searchScenario",
    },
    cart_operations: {
      executor: "constant-arrival-rate",
      rate: scaledRate(200),
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: Math.max(5, Math.round(50 * SCALE_FACTOR)),
      maxVUs: Math.max(25, Math.round(1000 * SCALE_FACTOR)),
      exec: "cartScenario",
    },
    checkout_lifecycle: {
      executor: "constant-arrival-rate",
      rate: scaledRate(100),
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: Math.max(5, Math.round(50 * SCALE_FACTOR)),
      maxVUs: Math.max(25, Math.round(1000 * SCALE_FACTOR)),
      exec: "checkoutScenario",
    },
    hot_sku_contention: {
      executor: "constant-arrival-rate",
      rate: scaledRate(1000),
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: Math.max(10, Math.round(200 * SCALE_FACTOR)),
      maxVUs: Math.max(50, Math.round(2000 * SCALE_FACTOR)),
      exec: "hotSkuScenario",
    },
  },
  thresholds: {
    marketplace_browse_duration_ms: ["p(95)<300"],
    marketplace_search_duration_ms: ["p(95)<300"],
    marketplace_cart_duration_ms: ["p(95)<400"],
    marketplace_checkout_duration_ms: ["p(95)<800"],
    marketplace_hot_sku_fast_reject_ms: ["p(95)<50"],
    marketplace_unexpected_error_rate: ["rate<0.01"],
    marketplace_timeout_rate: ["rate<0.01"],
  },
};

const SEARCH_TERMS = [
  "laptop",
  "shoes",
  "phone",
  "jacket",
  "headphones",
  "watch",
];

function authHeaders(extra = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...extra,
  };
  if (AUTH_TOKEN) {
    headers.Authorization = `Bearer ${AUTH_TOKEN}`;
  }
  return headers;
}

export function setup() {
  const healthRes = http.get(`${GATEWAY_URL}/health/ready`, {
    tags: { scenario: "setup_health" },
  });
  check(healthRes, {
    "gateway /health/ready responds 200": (r) => r.status === 200,
  });

  // Capture initial hot-SKU stock snapshot for post-load oversell verification
  const invRes = http.get(
    `${GATEWAY_URL}/api/v1/inventory/availability?productId=${HOT_PRODUCT_ID}`,
    { tags: { scenario: "setup_inventory" } },
  );
  let initialAvailable = null;
  if (invRes.status === 200) {
    try {
      const body = JSON.parse(invRes.body);
      initialAvailable =
        typeof body?.totalAvailable === "number" ? body.totalAvailable : null;
    } catch {
      initialAvailable = null;
    }
  }
  return { initialAvailable };
}

export function browseScenario() {
  const path =
    Math.random() < 0.3
      ? "/api/v1/home"
      : "/api/v1/catalog/products?page=1&limit=20";
  const res = http.get(`${GATEWAY_URL}${path}`, {
    tags: { workload: "product_browsing" },
  });
  browseLatency.add(res.timings.duration);
  recordTimeout(res);
  const ok = res.status === 200;
  unexpectedErrorRate.add(!ok);
  check(res, { "browse status 200": () => ok });
}

export function searchScenario() {
  const term = SEARCH_TERMS[__ITER % SEARCH_TERMS.length];
  const res = http.get(
    `${GATEWAY_URL}/api/v1/search?q=${encodeURIComponent(term)}&limit=20`,
    { tags: { workload: "search_requests" } },
  );
  searchLatency.add(res.timings.duration);
  recordTimeout(res);
  const ok = res.status === 200;
  unexpectedErrorRate.add(!ok);
  check(res, { "search status 200": () => ok });
}

export function cartScenario() {
  const guestToken = `k6_guest_${__VU}_${__ITER % 10}`;
  const res = http.get(`${GATEWAY_URL}/api/v1/cart`, {
    headers: authHeaders({ "x-guest-token": guestToken }),
    tags: { workload: "cart_operations" },
  });
  cartLatency.add(res.timings.duration);
  recordTimeout(res);
  const ok = res.status === 200 || res.status === 404;
  unexpectedErrorRate.add(!ok);
  check(res, { "cart read succeeded": () => ok });
}

export function checkoutScenario() {
  const idempotencyKey = `k6-chk-${__VU}-${__ITER}`;
  const started = Date.now();

  // Step 1: authoritative price quote (pricing-service)
  const quoteRes = http.post(
    `${GATEWAY_URL}/api/v1/prices/quote`,
    JSON.stringify({
      currency: "USD",
      items: [{ productId: String(HOT_PRODUCT_ID), quantity: 1 }],
    }),
    {
      headers: authHeaders({ "Idempotency-Key": idempotencyKey }),
      tags: { workload: "checkout_lifecycle", step: "quote" },
    },
  );

  let signedQuoteToken = null;
  if (quoteRes.status === 200 || quoteRes.status === 201) {
    try {
      const body = JSON.parse(quoteRes.body);
      signedQuoteToken = body?.signedQuoteToken || body?.token || null;
    } catch {
      signedQuoteToken = null;
    }
  }

  // Step 2: COD order creation (order-service) reusing the same Idempotency-Key
  const orderPayload = {
    email: `k6_${__VU}_${__ITER}@loadtest.larekmart.com`,
    amount: 0,
    taxTotal: 0,
    discountTotal: 0,
    products: [{ productId: HOT_PRODUCT_ID, quantity: 1 }],
    shippingAddress: {
      street: "Load Test Street",
      city: "Karachi",
      country: "PK",
    },
    carrier: "custom",
    serviceType: "standard",
    ...(signedQuoteToken ? { signedQuoteToken } : {}),
  };
  const orderRes = http.post(
    `${GATEWAY_URL}/api/v1/orders/cod`,
    JSON.stringify(orderPayload),
    {
      headers: authHeaders({ "Idempotency-Key": idempotencyKey }),
      tags: { workload: "checkout_lifecycle", step: "order" },
    },
  );

  recordTimeout(quoteRes);
  recordTimeout(orderRes);
  const duration = Date.now() - started;
  checkoutLatency.add(duration);

  // The quote step must succeed (200/201) and the order step must be an
  // accepted or replayed result (200/201/409). A failed quote must fail the
  // iteration even if the order step also fails.
  const quoteOk = quoteRes.status === 200 || quoteRes.status === 201;
  const orderOk =
    orderRes.status === 201 ||
    orderRes.status === 409 ||
    orderRes.status === 200;
  const ok = quoteOk && orderOk;
  unexpectedErrorRate.add(!ok);
  check(orderRes, {
    "checkout order step did not 5xx": (r) => r.status < 500,
    "checkout quote step did not 5xx": () => quoteRes.status < 500,
  });
}

export function hotSkuScenario() {
  const refId = `k6-hot-${__VU}-${__ITER}`;
  const res = http.post(
    `${GATEWAY_URL}/api/v1/inventory/reservations`,
    JSON.stringify({
      productId: HOT_PRODUCT_ID,
      variantId: HOT_VARIANT_ID,
      warehouseId: HOT_WAREHOUSE_ID,
      quantity: 1,
      referenceType: "LOAD_TEST",
      referenceId: refId,
    }),
    {
      headers: authHeaders({ "Idempotency-Key": refId }),
      tags: { workload: "hot_sku_contention" },
    },
  );

  recordTimeout(res);

  // 200/201/202 = stock granted; 409 = controlled oversell prevention fast-reject
  const isExpected =
    res.status === 200 ||
    res.status === 201 ||
    res.status === 202 ||
    res.status === 409;
  unexpectedErrorRate.add(!isExpected);

  if (res.status === 409) {
    hotSkuRejected.add(1);
    hotSkuFastRejectLatency.add(res.timings.duration);
  } else if (res.status >= 200 && res.status < 300) {
    hotSkuAccepted.add(1);
  }

  check(res, {
    "hot-SKU reservation never returns 5xx": (r) => r.status < 500,
  });
}

export function teardown(data) {
  // Post-load business-consistency check: verify zero negative stock and inspect reconciliation status
  const invRes = http.get(
    `${GATEWAY_URL}/api/v1/inventory/availability?productId=${HOT_PRODUCT_ID}`,
    { tags: { scenario: "teardown_inventory" } },
  );
  if (invRes.status === 200) {
    try {
      const body = JSON.parse(invRes.body);
      check(body, {
        "post-load available stock >= 0 (no oversell)": (b) =>
          typeof b?.totalAvailable !== "number" || b.totalAvailable >= 0,
        "post-load reserved+sold does not exceed physical": (b) =>
          typeof b?.totalPhysical !== "number" ||
          (b.totalReserved || 0) + (b.totalSold || 0) <= b.totalPhysical,
      });
    } catch {
      // ignore parse failure on non-JSON response
    }
  }

  if (ADMIN_TOKEN) {
    const reconRes = http.get(
      `${GATEWAY_URL}/api/v1/admin/orders/reconciliation/status`,
      {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        tags: { scenario: "teardown_reconciliation" },
      },
    );
    check(reconRes, {
      "reconciliation status endpoint reachable": (r) =>
        r.status === 200 || r.status === 403,
    });
  }

  if (data?.initialAvailable !== null) {
    console.log(
      `[teardown] Initial hot-SKU available stock was ${data.initialAvailable}. Verify Kafka lag & order reconciliation metrics in Grafana.`,
    );
  }
}
