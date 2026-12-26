/**
 * Exercises the real Redis Lua behind `RedisQuotaShardStore`:
 * - expired in-flight claims give their stock back instead of leaking it,
 * - persisted (finalized) claims are never compensated,
 * - `setQuota` applies the database target minus active claims.
 *
 * Needs a reachable Redis. Set `REDIS_STOCK_SHARD_URLS_TEST` (or
 * `REDIS_STOCK_SHARD_URLS`) to point at it, e.g. `redis://127.0.0.1:6379`.
 */
import assert from "node:assert/strict";
import {
  QuotaStockAllocator,
  RedisQuotaShardStore,
  buildQuotaKey,
  buildQuotaPendingClaimsKey,
  type QuotaItemKey,
} from "../src/gatekeeper/quota-stock-allocator.js";
import { createRedisClient } from "@repo/redis";

const REDIS_URL =
  process.env.REDIS_STOCK_SHARD_URLS_TEST ??
  process.env.REDIS_STOCK_SHARD_URLS ??
  "redis://127.0.0.1:6379";

const itemKey: QuotaItemKey = {
  productId: 77401,
  variantId: "var_quota_expiry",
  warehouseId: "wh_quota_expiry",
  tenantId: "tenant_expiry",
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runQuotaClaimExpiryTests(): Promise<void> {
  console.log("==================================================");
  console.log("⚡ Quota Claim Expiry & Claim-Safe Sync (real Redis)");
  console.log("==================================================");

  const client = createRedisClient({
    url: REDIS_URL,
    serviceName: "inventory-service:quota-expiry-test",
  });

  try {
    await client.ping();
  } catch (error) {
    console.log(
      `\n⚠ Skipping: no Redis at ${REDIS_URL} (${
        error instanceof Error ? error.message : String(error)
      })`,
    );
    console.log("  runtime-validation-required: Lua claim expiry not executed");
    client.disconnect();
    return;
  }

  const quotaKey = buildQuotaKey(itemKey, "shard-0");
  const pendingKey = buildQuotaPendingClaimsKey(quotaKey);
  const store = new RedisQuotaShardStore(client);
  const allocator = new QuotaStockAllocator({
    shards: [{ id: "shard-0", store, weight: 1 }],
    ttlSeconds: 1,
  });

  const resetQuota = async () => {
    await client.del(quotaKey, pendingKey);
    const claims = await client.keys(`${quotaKey}:claim:*`);
    if (claims.length > 0) await client.del(...claims);
  };

  try {
    // 1. Claim is recorded as a hash and indexed by deadline.
    console.log("\n1. Testing claim state and in-flight index...");
    await resetQuota();
    await store.setQuota(quotaKey, 10);
    const first = await allocator.precheckAndClaim({
      itemKey,
      quantity: 4,
      referenceId: "ref-expiry-1",
      ttlSeconds: 1,
    });
    assert.equal(first.success, true);
    assert.equal(await allocator.getTotalAvailable(itemKey), 6);
    assert.equal(await client.type(`${quotaKey}:claim:ref-expiry-1`), "hash");
    assert.equal(await client.zcard(pendingKey), 1);
    console.log("  ✓ Claim hash stored and indexed in the pending set");

    // 2. Expiry restores the claimed units on the next claim.
    console.log("\n2. Testing compensation when a claim expires...");
    await sleep(1200);
    const second = await allocator.precheckAndClaim({
      itemKey,
      quantity: 1,
      referenceId: "ref-expiry-2",
      ttlSeconds: 900,
    });
    assert.equal(second.success, true);
    assert.equal(
      await allocator.getTotalAvailable(itemKey),
      9,
      "Expired claim of 4 units must be restored before the next claim",
    );
    assert.equal(await client.zcard(pendingKey), 1);
    console.log("  ✓ Expired claim restored 4 units; stock never stays lost");

    // 3. Explicit sweep restores without needing a new claim.
    console.log("\n3. Testing explicit sweep for an idle SKU...");
    await resetQuota();
    await store.setQuota(quotaKey, 5);
    await allocator.precheckAndClaim({
      itemKey,
      quantity: 2,
      referenceId: "ref-expiry-3",
      ttlSeconds: 1,
    });
    await sleep(1200);
    assert.equal(await allocator.releaseExpiredClaims(itemKey), 2);
    assert.equal(await allocator.getTotalAvailable(itemKey), 5);
    assert.equal(await client.zcard(pendingKey), 0);
    console.log("  ✓ Sweep returns the quantity and clears the index");

    // 4. Finalize (persisted) keeps the deduction and is never compensated.
    console.log("\n4. Testing finalize is terminal...");
    await resetQuota();
    await store.setQuota(quotaKey, 8);
    await allocator.precheckAndClaim({
      itemKey,
      quantity: 3,
      referenceId: "ref-persisted",
      ttlSeconds: 1,
    });
    await allocator.finalizeClaim({ itemKey, referenceId: "ref-persisted" });
    assert.equal(await client.zcard(pendingKey), 0);
    await sleep(1200);
    assert.equal(await allocator.releaseExpiredClaims(itemKey), 0);
    assert.equal(
      await allocator.getTotalAvailable(itemKey),
      5,
      "A persisted claim is a real sale and must stay deducted",
    );
    console.log("  ✓ Persisted claim keeps its deduction");

    // 5. Stock sync keeps active claims reserved.
    console.log("\n5. Testing claim-safe setStockCounter...");
    await resetQuota();
    await store.setQuota(quotaKey, 10);
    await allocator.precheckAndClaim({
      itemKey,
      quantity: 3,
      referenceId: "ref-sync",
      ttlSeconds: 900,
    });
    await allocator.setStockCounter(itemKey, 20);
    assert.equal(
      await allocator.getTotalAvailable(itemKey),
      17,
      "Counter must become DB truth (20) minus the 3 claimed units",
    );
    const replay = await allocator.precheckAndClaim({
      itemKey,
      quantity: 3,
      referenceId: "ref-sync",
      ttlSeconds: 900,
    });
    assert.equal(replay.success, true);
    if (replay.success) assert.equal(replay.alreadyClaimed, true);
    await allocator.rollbackClaim({ itemKey, referenceId: "ref-sync" });
    assert.equal(await allocator.getTotalAvailable(itemKey), 20);
    console.log(
      "  ✓ Restock preserved the claim; rollback converged to DB truth",
    );

    console.log("\n==================================================");
    console.log("🎉 QUOTA CLAIM LIFECYCLE INVARIANTS PASSED!");
    console.log("==================================================");
  } finally {
    try {
      await resetQuota();
      client.disconnect();
    } catch {
      client.disconnect();
    }
  }
}

runQuotaClaimExpiryTests().catch((error) => {
  console.error("Quota claim expiry test failed:", error);
  process.exit(1);
});
