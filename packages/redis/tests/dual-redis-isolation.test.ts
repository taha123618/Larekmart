import assert from "node:assert/strict";
import {
  createCacheRedisService,
  createStateRedisService,
  closeAllRedisClients,
} from "../src/index.js";

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

async function runDualRedisIsolationTests() {
  console.log(
    "=== @repo/redis Dual-Plane State vs Cache Isolation Tests ===\n",
  );

  const prevStateUrl = process.env.REDIS_STATE_URL;
  const prevCacheUrl = process.env.REDIS_CACHE_URL;
  const prevUrl = process.env.REDIS_URL;

  try {
    // 1. Distinct URLs (REDIS_STATE_URL vs REDIS_CACHE_URL) yield isolated clients
    process.env.REDIS_CACHE_URL = "redis://127.0.0.1:6379/14";
    process.env.REDIS_STATE_URL = "redis://127.0.0.1:6379/15";
    process.env.REDIS_URL = "redis://127.0.0.1:6379/0";

    const cacheHandle = createCacheRedisService({
      keyPrefix: "dual-test:cache:",
      serviceName: "dual-test-cache",
      logger: silentLogger,
      maxRetries: 0,
    });

    const stateHandle = createStateRedisService({
      keyPrefix: "dual-test:state:",
      serviceName: "dual-test-state",
      logger: silentLogger,
      maxRetries: 0,
    });

    assert.notStrictEqual(
      cacheHandle.client,
      stateHandle.client,
      "State Redis and Cache Redis must use distinct ioredis instances when URLs differ",
    );
    assert.equal(
      cacheHandle.keys.simple("item"),
      "dual-test:cache:item",
      "Cache key builder preserves cache prefix",
    );
    assert.equal(
      stateHandle.keys.simple("lock:1"),
      "dual-test:state:lock:1",
      "State key builder preserves state prefix",
    );
    console.log(
      "  ✓ Distinct REDIS_STATE_URL and REDIS_CACHE_URL produce isolated Redis clients",
    );

    // 2. Closing both handles is idempotent and cleanly drains both connections
    await cacheHandle.close();
    await stateHandle.close();
    await stateHandle.close(); // second close is a safe no-op
    console.log("  ✓ Dual-handle graceful close() is idempotent");

    // 3. Fallback to shared REDIS_URL reuses one singleton connection cleanly
    delete process.env.REDIS_STATE_URL;
    delete process.env.REDIS_CACHE_URL;
    process.env.REDIS_URL = "redis://127.0.0.1:6379/13";

    const sharedCache = createCacheRedisService({
      keyPrefix: "shared:cache:",
      serviceName: "shared-cache",
      logger: silentLogger,
      maxRetries: 0,
    });
    const sharedState = createStateRedisService({
      keyPrefix: "shared:state:",
      serviceName: "shared-state",
      logger: silentLogger,
      maxRetries: 0,
    });

    assert.strictEqual(
      sharedCache.client,
      sharedState.client,
      "When REDIS_STATE_URL and REDIS_CACHE_URL are unset, both fall back to one shared REDIS_URL singleton",
    );

    // Closing both handles on a shared URL must not throw
    await Promise.all([sharedCache.close(), sharedState.close()]);
    console.log(
      "  ✓ Shared REDIS_URL fallback reuses singleton and closes safely",
    );

    console.log("\nAll @repo/redis Dual-Plane Isolation tests passed!");
  } finally {
    await closeAllRedisClients(silentLogger);
    if (prevStateUrl !== undefined) process.env.REDIS_STATE_URL = prevStateUrl;
    else delete process.env.REDIS_STATE_URL;
    if (prevCacheUrl !== undefined) process.env.REDIS_CACHE_URL = prevCacheUrl;
    else delete process.env.REDIS_CACHE_URL;
    if (prevUrl !== undefined) process.env.REDIS_URL = prevUrl;
    else delete process.env.REDIS_URL;
  }
}

runDualRedisIsolationTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Dual-Redis isolation tests failed:", err);
    process.exit(1);
  });
