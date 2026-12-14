import assert from "node:assert/strict";
import {
  normalizeGatewayRoute,
  resolveScopedRywClientId,
} from "../../src/observability/route-label.js";

export async function runRouteLabelAndRywTests(): Promise<void> {
  console.log(
    "▶ [UNIT] Running Gateway Route Label Cardinality & Scoped RYW tests...",
  );

  // 1. Query strings and dynamic IDs collapse to bounded labels
  assert.equal(
    normalizeGatewayRoute("/api/v1/products/12345?sort=price&q=iphone"),
    "/api/v1/products/:id",
  );
  assert.equal(
    normalizeGatewayRoute(
      "/api/v1/orders/550e8400-e29b-41d4-a716-446655440000/status?foo=bar",
    ),
    "/api/v1/orders/:id/status",
  );
  assert.equal(
    normalizeGatewayRoute("/api/v1/orders/65f1a2b3c4d5e6f708192a3b"),
    "/api/v1/orders/:id",
  );
  assert.equal(
    normalizeGatewayRoute("/api/v1/users/usr_abc123456/profile"),
    "/api/v1/users/:id/profile",
  );

  // 2. Concrete Fastify route templates take precedence over raw URL
  assert.equal(
    normalizeGatewayRoute(
      "/api/v1/inventory/99/availability",
      "/api/v1/inventory/:productId/availability",
    ),
    "/api/v1/inventory/:productId/availability",
  );

  // 3. Cardinality cap under 10,000 unique crawler/UUID requests
  const labels = new Set<string>();
  for (let i = 0; i < 10_000; i++) {
    labels.add(
      normalizeGatewayRoute(`/api/v1/products/${100000 + i}?ref=bot_${i}`),
    );
  }
  assert.equal(
    labels.size,
    1,
    "10,000 distinct product IDs and query strings must collapse to 1 metric label",
  );

  // 4. Scoped RYW skips mutations, non-replica services, and anonymous traffic
  assert.equal(
    resolveScopedRywClientId({
      method: "POST",
      serviceName: "product-service",
      authUserId: "usr_123",
    }),
    null,
    "Mutations must not trigger Redis RYW lookup",
  );
  assert.equal(
    resolveScopedRywClientId({
      method: "GET",
      serviceName: "order-service",
      authUserId: "usr_123",
    }),
    null,
    "Non-replica services must not trigger Redis RYW lookup",
  );
  assert.equal(
    resolveScopedRywClientId({
      method: "GET",
      serviceName: "catalog-service",
    }),
    null,
    "Anonymous traffic without explicit session/guest token must not trigger RYW lookup",
  );
  assert.equal(
    resolveScopedRywClientId({
      method: "GET",
      serviceName: "catalog-service",
      authUserId: "usr_123",
    }),
    "usr_123",
    "Authenticated GET to replica-backed catalog-service must resolve RYW client ID",
  );
  assert.equal(
    resolveScopedRywClientId({
      method: "HEAD",
      serviceName: "product-service",
      clientSessionId: "sess_999",
    }),
    "sess_999",
    "Session-tagged HEAD to replica-backed product-service must resolve RYW client ID",
  );

  console.log("✔ [UNIT] Gateway Route Label & Scoped RYW tests passed");
}
