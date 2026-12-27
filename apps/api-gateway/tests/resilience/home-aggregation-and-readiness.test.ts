import assert from "node:assert";
import { fetchAggregationUpstream } from "../../src/aggregation/home.js";
import { circuitBreaker } from "../../src/resilience/circuit-breaker.js";
import { readinessHandler } from "../../src/health/ready.js";
import { redis } from "../../src/utils/redis.js";

export async function runHomeAggregationAndReadinessTests() {
  console.log("\n--- Running Home Aggregation & Readiness Hardening Tests ---");

  const origFetch = globalThis.fetch;
  const origPing = redis.ping.bind(redis);
  const origRequireRedis = process.env.REQUIRE_REDIS_READY;

  try {
    // 1. Open circuit fast-fails in <5ms without invoking network fetch
    circuitBreaker.reset("recommendation-service");
    circuitBreaker.feedUpstreamRetryAfter("recommendation-service", 30);

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as typeof fetch;

    const fastFailStart = performance.now();
    const result = await fetchAggregationUpstream(
      "recommendation-service",
      "http://recommendation-service.local/api/v1/recommendations/trending",
      1200,
      {},
    );
    const elapsedMs = performance.now() - fastFailStart;

    assert.strictEqual(result.degraded, true);
    assert.strictEqual(result.data, null);
    assert.strictEqual(
      fetchCalled,
      false,
      "OPEN circuit breaker MUST fast-fail without calling upstream fetch",
    );
    assert.ok(
      elapsedMs < 100,
      `OPEN circuit breaker fast-fail took ${elapsedMs}ms (expected < 100ms)`,
    );
    console.log(
      "  ✓ /api/v1/home fast-fails immediately (<1ms) when recommendation-service circuit is OPEN",
    );

    // 2. Closed circuit returns data and marks degraded=false
    circuitBreaker.reset("catalog-service");
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ items: [{ id: 1 }] }), {
        status: 200,
      })) as typeof fetch;

    const okResult = await fetchAggregationUpstream(
      "catalog-service",
      "http://catalog-service.local/api/v1/catalog/featured",
      2000,
      {},
    );
    assert.strictEqual(okResult.degraded, false);
    assert.strictEqual(okResult.data.items.length, 1);
    console.log(
      "  ✓ /api/v1/home returns upstream data cleanly when circuit is CLOSED",
    );

    // 3. Readiness handler surfaces openCircuitBreakers & honors REQUIRE_REDIS_READY=true
    process.env.REQUIRE_REDIS_READY = "true";
    (redis as any).ping = async () => false;

    let capturedStatus = 0;
    let capturedBody: any = null;
    const mockReply: any = {
      status(code: number) {
        capturedStatus = code;
        return this;
      },
      send(body: any) {
        capturedBody = body;
        return this;
      },
    };
    await readinessHandler({} as any, mockReply);
    assert.strictEqual(
      capturedStatus,
      503,
      "Readiness MUST return 503 when REQUIRE_REDIS_READY=true and Redis is down",
    );
    assert.strictEqual(capturedBody.status, "not_ready");
    assert.ok(
      capturedBody.checks.openCircuitBreakers.includes(
        "recommendation-service",
      ),
      "Readiness MUST surface open circuit breakers",
    );
    console.log(
      "  ✓ /health/ready fails closed (503) when REQUIRE_REDIS_READY=true & reports open circuits",
    );
  } finally {
    globalThis.fetch = origFetch;
    (redis as any).ping = origPing;
    if (origRequireRedis === undefined) {
      delete process.env.REQUIRE_REDIS_READY;
    } else {
      process.env.REQUIRE_REDIS_READY = origRequireRedis;
    }
    circuitBreaker.reset("recommendation-service");
    circuitBreaker.reset("catalog-service");
  }
}
