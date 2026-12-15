import assert from "node:assert";
import { createMetricsRegistry, normalizeMetricRoute } from "../src/index.js";

function runMetricsCardinalityTests() {
  console.log("=== @repo/monitoring Prometheus Cardinality Guard Tests ===");

  // 1. Dynamic ID & query-string normalization
  assert.strictEqual(
    normalizeMetricRoute(
      "/api/v1/orders/65f000000000000000000123?tab=items&foo=bar",
    ),
    "/api/v1/orders/:id",
  );
  assert.strictEqual(
    normalizeMetricRoute(
      "/api/v1/users/550e8400-e29b-41d4-a716-446655440000/addresses/42",
    ),
    "/api/v1/users/:id/addresses/*",
  );
  assert.strictEqual(
    normalizeMetricRoute("/api/v1/payouts/po_abc12345"),
    "/api/v1/payouts/:id",
  );
  assert.strictEqual(
    normalizeMetricRoute("/api/v1/products/999?currency=PKR#details"),
    "/api/v1/products/:id",
  );
  console.log(
    "  ✓ UUIDs, Mongo ObjectIds, numeric IDs, prefixed IDs, and query strings normalized to :id",
  );

  // 2. Verify recordHttpRequest coalesces 1,000 distinct order IDs into ONE bounded series
  const metrics = createMetricsRegistry("cardinality-test-service");
  for (let i = 0; i < 1000; i++) {
    const hexId = i.toString(16).padStart(24, "0");
    metrics.recordHttpRequest(
      "GET",
      `/api/v1/orders/${hexId}?attempt=${i}`,
      200,
      12,
    );
  }

  const prom = metrics.toPrometheus();
  const routeLines = prom
    .split("\n")
    .filter((l) => l.startsWith("http_requests_total{"));
  assert.strictEqual(
    routeLines.length,
    1,
    `Expected 1 bounded Prometheus series for 1,000 unique order IDs, got ${routeLines.length}`,
  );
  assert.ok(
    routeLines[0]!.includes('route="/api/v1/orders/:id"'),
    `Expected normalized route label, got: ${routeLines[0]}`,
  );
  assert.ok(
    !prom.includes("_overflow"),
    "Normalized routes must not exhaust MAX_SERIES_PER_METRIC overflow bucket",
  );
  console.log(
    "  ✓ 1,000 unique dynamic order URLs collapsed into 1 bounded Prometheus time series",
  );

  console.log("=== ALL PROMETHEUS CARDINALITY GUARD TESTS PASSED ===");
}

runMetricsCardinalityTests();
