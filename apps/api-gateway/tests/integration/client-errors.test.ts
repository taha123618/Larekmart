import assert from "node:assert/strict";
import { buildApp } from "../../src/app.js";

/**
 * First-party client error telemetry ingest:
 * POST /api/v1/telemetry/client-errors
 *
 * Verifies: strict schema validation, safe normalization of metric labels,
 * bounded payload size, request correlation and metric emission.
 */
export async function runClientErrorsTelemetryTests() {
  console.log(
    "▶ [INTEGRATION] Running Gateway client error telemetry ingest tests...",
  );

  const app = await buildApp();

  // 1. Valid payload is accepted and correlated with x-request-id
  const validRes = await app.inject({
    method: "POST",
    url: "/api/v1/telemetry/client-errors",
    headers: {
      "x-request-id": "telemetry-test-req-1",
      "user-agent": "Mozilla/5.0 (test-agent)",
    },
    payload: {
      app: "client",
      name: "TypeError",
      message: "Cannot read properties of undefined (reading 'price')",
      stack:
        "TypeError: Cannot read properties of undefined\n    at ProductCard (product-card.tsx:42:13)",
      componentStack: "\n    at ProductCard\n    at ProductGrid",
      digest: "1234567890",
      path: "/products/abc",
      release: "2026.12.0",
      occurredAt: new Date().toISOString(),
    },
  });
  assert.equal(
    validRes.statusCode,
    202,
    "Valid telemetry payload must return 202",
  );
  const validBody = JSON.parse(validRes.payload);
  assert.equal(validBody.success, true);
  assert.equal(
    validBody.requestId,
    "telemetry-test-req-1",
    "Response must echo the request correlation ID",
  );

  // 2. Metric is emitted with the sanitized error kind label
  const metricsRes = await app.inject({ method: "GET", url: "/metrics" });
  assert.equal(metricsRes.statusCode, 200);
  assert.ok(
    metricsRes.payload.includes("gateway_client_errors_total"),
    "Metrics must expose gateway_client_errors_total",
  );
  assert.ok(
    metricsRes.payload.includes(
      'gateway_client_errors_total{app="client",kind="TypeError"}',
    ),
    "Metric must be labeled with app and normalized error kind",
  );

  // 3. Unknown app is rejected
  const badAppRes = await app.inject({
    method: "POST",
    url: "/api/v1/telemetry/client-errors",
    payload: { app: "unknown-app", message: "boom" },
  });
  assert.equal(badAppRes.statusCode, 400, "Unknown app must be rejected");
  const badAppBody = JSON.parse(badAppRes.payload);
  assert.equal(badAppBody.message, "Invalid client error telemetry payload");

  // 4. Unknown extra properties are rejected (strict schema)
  const extraPropRes = await app.inject({
    method: "POST",
    url: "/api/v1/telemetry/client-errors",
    payload: {
      app: "admin",
      message: "boom",
      injected: "unexpected-field",
    },
  });
  assert.equal(
    extraPropRes.statusCode,
    400,
    "Unknown properties must be rejected by strict schema",
  );

  // 5. Empty message is rejected
  const emptyMessageRes = await app.inject({
    method: "POST",
    url: "/api/v1/telemetry/client-errors",
    payload: { app: "client", message: "" },
  });
  assert.equal(
    emptyMessageRes.statusCode,
    400,
    "Empty message must be rejected",
  );

  // 6. Oversized message is rejected by max length
  const longMessageRes = await app.inject({
    method: "POST",
    url: "/api/v1/telemetry/client-errors",
    payload: { app: "client", message: "x".repeat(1001) },
  });
  assert.equal(
    longMessageRes.statusCode,
    400,
    "Messages over 1000 characters must be rejected",
  );

  // 7. Oversized body is rejected before schema validation
  const oversizedBodyRes = await app.inject({
    method: "POST",
    url: "/api/v1/telemetry/client-errors",
    payload: { app: "client", message: "boom", padding: "a".repeat(40 * 1024) },
  });
  assert.equal(
    oversizedBodyRes.statusCode,
    413,
    "Payloads larger than the 32KB telemetry limit must return 413",
  );

  // 8. Error names are normalized to a bounded, safe metric label
  const weirdNameRes = await app.inject({
    method: "POST",
    url: "/api/v1/telemetry/client-errors",
    payload: {
      app: "seller",
      name: "Type<script>Error",
      message: "unexpected markup in error name",
      path: "/account/orders",
    },
  });
  assert.equal(weirdNameRes.statusCode, 202);

  const metricsAfter = await app.inject({ method: "GET", url: "/metrics" });
  assert.ok(
    metricsAfter.payload.includes(
      'gateway_client_errors_total{app="seller",kind="TypescriptError"}',
    ),
    "Error kind label must be sanitized and bounded",
  );

  // 9. Credential-like strings in telemetry do not leak back to the client
  const tokenPayload = await app.inject({
    method: "POST",
    url: "/api/v1/telemetry/client-errors",
    payload: {
      app: "client",
      name: "AuthError",
      message: "Request failed with Bearer super-secret-token-value",
      stack:
        "AuthError: failed\neyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.signature",
    },
  });
  assert.equal(tokenPayload.statusCode, 202);
  assert.ok(
    !tokenPayload.payload.includes("super-secret-token-value"),
    "Echoed response must never contain submitted tokens",
  );
  assert.ok(
    !tokenPayload.payload.includes("eyJhbGciOiJIUzI1NiJ9"),
    "Echoed response must never contain submitted JWTs",
  );

  await app.close();
  console.log(
    "✔ [INTEGRATION] Gateway client error telemetry ingest tests passed",
  );
}
