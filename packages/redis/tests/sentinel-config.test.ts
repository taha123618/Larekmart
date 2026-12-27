import assert from "node:assert/strict";
import {
  parseRedisSentinelUrls,
  resolveStateRedisConfig,
} from "../src/client.js";

function runSentinelConfigTests(): void {
  console.log("==================================================");
  console.log("🛡️  Redis Sentinel HA Configuration Test Suite");
  console.log("==================================================");

  console.log("\n1. Testing Sentinel address parsing...");
  assert.deepEqual(
    parseRedisSentinelUrls(
      "redis-state-0.redis-state:26379,redis-state-1.redis-state:26379",
    ),
    [
      { host: "redis-state-0.redis-state", port: 26379 },
      { host: "redis-state-1.redis-state", port: 26379 },
    ],
  );
  assert.deepEqual(parseRedisSentinelUrls("rediss://sentinel.local:26379"), [
    { host: "sentinel.local", port: 26379 },
  ]);
  assert.deepEqual(parseRedisSentinelUrls(""), []);
  assert.deepEqual(parseRedisSentinelUrls(undefined), []);
  assert.throws(
    () => parseRedisSentinelUrls("sentinel.local"),
    /Invalid Redis Sentinel address/,
  );
  assert.throws(
    () => parseRedisSentinelUrls("sentinel.local:99999"),
    /Invalid Redis Sentinel address/,
  );
  console.log("  ✓ Sentinel lists parsed and malformed entries rejected");

  console.log("\n2. Testing environment resolution order...");
  const direct = resolveStateRedisConfig({
    REDIS_STATE_URL: "rediss://state.internal:6379",
  });
  assert.equal(direct.url, "rediss://state.internal:6379");
  assert.equal(direct.sentinels, undefined);

  const fallback = resolveStateRedisConfig({});
  assert.equal(fallback.url, "redis://localhost:6379");

  const ha = resolveStateRedisConfig({
    REDIS_STATE_URL: "rediss://state.internal:6379",
    REDIS_STATE_SENTINELS:
      "redis-state-0.redis-state:26379,redis-state-1.redis-state:26379,redis-state-2.redis-state:26379",
    REDIS_STATE_SENTINEL_NAME: "larekmart-state",
    REDIS_STATE_SENTINEL_PASSWORD: "placeholder",
  });
  assert.equal(ha.url, "rediss://state.internal:6379");
  assert.equal(ha.sentinels?.length, 3);
  assert.equal(ha.sentinelName, "larekmart-state");
  assert.equal(ha.sentinelPassword, "placeholder");
  console.log("  ✓ Sentinel HA config takes precedence over direct URL");

  console.log("\n3. Testing sentinel name default...");
  const defaultName = resolveStateRedisConfig({
    REDIS_STATE_SENTINELS: "sentinel-0:26379",
  });
  assert.equal(defaultName.sentinelName, "mymaster");
  console.log("  ✓ Sentinel master name defaults to mymaster");

  console.log("\n==================================================");
  console.log("🎉 ALL SENTINEL CONFIG INVARIANTS PASSED!");
  console.log("==================================================");
}

runSentinelConfigTests();
