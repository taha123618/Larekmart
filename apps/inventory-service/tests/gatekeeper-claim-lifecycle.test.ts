import assert from "node:assert/strict";
import { redisStockGatekeeper } from "../src/gatekeeper/redis-stock-gatekeeper.js";
import { redis } from "../src/utils/redis.js";

async function cleanupKey(
  itemKey: {
    productId: number;
    variantId: string;
    warehouseId: string;
    tenantId?: string;
  },
  references: string[],
  bucketCount = 1,
) {
  const keys = [
    redisStockGatekeeper.getStockKey(itemKey),
    redisStockGatekeeper.getBucketStateKey(itemKey),
    redisStockGatekeeper.getActiveClaimsKey(itemKey),
    redisStockGatekeeper.getLockKey(itemKey),
  ];
  for (let b = 0; b < bucketCount; b++) {
    keys.push(redisStockGatekeeper.getStockKey({ ...itemKey, bucketIndex: b }));
  }
  for (const referenceId of references) {
    const claimKey = redisStockGatekeeper.getClaimKey(referenceId, itemKey);
    keys.push(
      claimKey,
      redisStockGatekeeper.getClaimFingerprintKey(claimKey),
      redisStockGatekeeper.getClaimAllocationKey(claimKey),
    );
  }
  await redis.client.del(...new Set(keys));
}

async function runGatekeeperClaimLifecycleTests(): Promise<void> {
  console.log("==================================================");
  console.log("⚡ Gatekeeper Claim TTL, Fingerprint & Lifecycle Suite");
  console.log("==================================================");

  const originalBucketCount = process.env.INVENTORY_BUCKET_COUNT;
  const originalClaimTtl = process.env.INVENTORY_CLAIM_TTL_SECONDS;

  try {
    // -------------------------------------------------------------------------
    // 1. Claim TTL defaults and expiry-derived resolution
    // -------------------------------------------------------------------------
    console.log("\n1. Testing claim TTL defaults and expiry resolution...");
    delete process.env.INVENTORY_CLAIM_TTL_SECONDS;
    assert.equal(
      redisStockGatekeeper.getDefaultClaimTtlSeconds(),
      900,
      "Default claim TTL must be 900s, not the old 60s",
    );
    const tenMinutesOut = new Date(Date.now() + 10 * 60 * 1000);
    const resolved = redisStockGatekeeper.resolveClaimTtlSeconds(tenMinutesOut);
    assert.ok(
      resolved >= 890 && resolved <= 910,
      `Expected ~900s (remaining + grace), got ${resolved}`,
    );
    assert.equal(
      redisStockGatekeeper.resolveClaimTtlSeconds(
        new Date(Date.now() + 10 * 60 * 60 * 1000),
      ),
      3300,
      "Claim TTL must clamp to max 3300s",
    );
    assert.equal(
      redisStockGatekeeper.resolveClaimTtlSeconds(
        new Date(Date.now() - 10 * 60 * 1000),
      ),
      60,
      "Long-expired reservation must clamp to minimum 60s",
    );
    console.log("  ✓ Claim TTL resolves from expiresAt with grace and bounds");

    // -------------------------------------------------------------------------
    // 2. Durable immutable operation fingerprint: duplicate vs conflict
    // -------------------------------------------------------------------------
    console.log(
      "\n2. Testing fingerprint duplicate replay and attribute conflict...",
    );
    const fpKey = {
      productId: 99001,
      variantId: "var_fp_regression",
      warehouseId: "pk_khi_01",
      tenantId: "tenant_reg",
    };
    const fpRef = `ref_fp_${Date.now()}`;
    await cleanupKey(fpKey, [fpRef]);
    await redisStockGatekeeper.setStockCounter(fpKey, 10);

    const first = await redisStockGatekeeper.precheckAndClaim({
      itemKey: fpKey,
      quantity: 2,
      referenceId: fpRef,
      referenceType: "CHECKOUT",
      userId: "user_fp_1",
    });
    assert.equal(first.success, true);
    if (first.success) {
      assert.equal(first.alreadyClaimed, false);
      assert.equal(first.remainingQuantity, 8);
    }

    const stockKey = redisStockGatekeeper.getStockKey(fpKey);
    const claimKey = redisStockGatekeeper.getClaimKey(fpRef, fpKey);
    assert.equal(Number(await redis.client.get(stockKey)), 8);
    const claimPttl = await redis.client.pttl(claimKey);
    assert.ok(
      claimPttl > 120_000,
      `Claim TTL must not be the old 60s value (got ${claimPttl}ms)`,
    );

    const duplicate = await redisStockGatekeeper.precheckAndClaim({
      itemKey: fpKey,
      quantity: 2,
      referenceId: fpRef,
      referenceType: "CHECKOUT",
      userId: "user_fp_1",
    });
    assert.equal(duplicate.success, true);
    if (duplicate.success) {
      assert.equal(duplicate.alreadyClaimed, true);
      assert.equal(duplicate.remainingQuantity, 8);
    }
    assert.equal(
      Number(await redis.client.get(stockKey)),
      8,
      "Duplicate reference with identical fingerprint must not decrement twice",
    );

    const qtyConflict = await redisStockGatekeeper.precheckAndClaim({
      itemKey: fpKey,
      quantity: 3,
      referenceId: fpRef,
      referenceType: "CHECKOUT",
      userId: "user_fp_1",
    });
    assert.equal(qtyConflict.success, false);
    if (!qtyConflict.success) {
      assert.equal(qtyConflict.reason, "RESERVATION_CONFLICT");
    }

    const userConflict = await redisStockGatekeeper.precheckAndClaim({
      itemKey: fpKey,
      quantity: 2,
      referenceId: fpRef,
      referenceType: "CHECKOUT",
      userId: "user_fp_other",
    });
    assert.equal(userConflict.success, false);
    if (!userConflict.success) {
      assert.equal(userConflict.reason, "RESERVATION_CONFLICT");
    }
    assert.equal(
      Number(await redis.client.get(stockKey)),
      8,
      "Conflicting duplicates must not alter stock",
    );

    await redisStockGatekeeper.rollbackClaim({
      itemKey: fpKey,
      referenceId: fpRef,
      quantity: 2,
    });
    assert.equal(
      Number(await redis.client.get(stockKey)),
      10,
      "Rollback must restore the original claim",
    );
    assert.equal(await redis.client.get(claimKey), null);
    console.log(
      "  ✓ Identical duplicates replay safely; differing attributes return RESERVATION_CONFLICT",
    );

    // -------------------------------------------------------------------------
    // 3. Bucket lifecycle: partial initialization and active-claim protection
    // -------------------------------------------------------------------------
    console.log(
      "\n3. Testing bucket lifecycle states and active-claim protection...",
    );
    process.env.INVENTORY_BUCKET_COUNT = "4";
    const bucketKey = {
      productId: 99002,
      variantId: "var_bucket_regression",
      warehouseId: "pk_khi_01",
      tenantId: "tenant_reg",
    };
    const bucketRef = `ref_bucket_reg_${Date.now()}`;
    await cleanupKey(bucketKey, [bucketRef], 4);

    const init1 = await redisStockGatekeeper.initializeBucketedStock({
      itemKey: bucketKey,
      totalQuantity: 40,
      bucketCount: 4,
    });
    assert.equal(init1, "INITIALIZED");
    const stateKey = redisStockGatekeeper.getBucketStateKey(bucketKey);
    assert.equal(await redis.client.get(stateKey), "READY");

    const init2 = await redisStockGatekeeper.initializeBucketedStock({
      itemKey: bucketKey,
      totalQuantity: 40,
      bucketCount: 4,
    });
    assert.equal(
      init2,
      "ALREADY_READY",
      "Fully initialized READY buckets must report ALREADY_READY",
    );

    // Simulate partial initialization: remove one bucket and the state marker.
    await redis.client.del(
      redisStockGatekeeper.getStockKey({ ...bucketKey, bucketIndex: 1 }),
      stateKey,
    );
    const initAfterPartial = await redisStockGatekeeper.initializeBucketedStock(
      {
        itemKey: bucketKey,
        totalQuantity: 40,
        bucketCount: 4,
      },
    );
    assert.equal(
      initAfterPartial,
      "INITIALIZED",
      "Partial bucket sets must never be treated as READY",
    );
    const bucketValues = await Promise.all(
      [0, 1, 2, 3].map((b) =>
        redis.client.get(
          redisStockGatekeeper.getStockKey({ ...bucketKey, bucketIndex: b }),
        ),
      ),
    );
    assert.equal(
      bucketValues.reduce((sum, v) => sum + Number(v), 0),
      40,
      "Re-initialization must restore all buckets to the total quantity",
    );

    // Claim 5 units across buckets.
    const claim = await redisStockGatekeeper.precheckAndClaim({
      itemKey: bucketKey,
      quantity: 5,
      referenceId: bucketRef,
      referenceType: "CHECKOUT",
      userId: "user_bucket_1",
      bucketCount: 4,
    });
    assert.equal(claim.success, true);
    if (claim.success) {
      assert.equal(claim.remainingQuantity, 35);
    }

    // Initialization without force must defer instead of overwriting the claim
    // when the bucket set is not marked READY.
    await redis.client.del(stateKey);
    const deferred = await redisStockGatekeeper.initializeBucketedStock({
      itemKey: bucketKey,
      totalQuantity: 40,
      bucketCount: 4,
    });
    assert.equal(deferred, "DEFERRED_ACTIVE_CLAIMS");

    // Claim-safe setStockCounter must preserve the 5 claimed units.
    // DB truth 40 includes active claim 5 -> Redis buckets must stay at 35.
    await redisStockGatekeeper.setStockCounter(bucketKey, 40);
    const afterRestockValues = await Promise.all(
      [0, 1, 2, 3].map((b) =>
        redis.client.get(
          redisStockGatekeeper.getStockKey({ ...bucketKey, bucketIndex: b }),
        ),
      ),
    );
    assert.equal(
      afterRestockValues.reduce((sum, v) => sum + Number(v), 0),
      35,
      "Restock/adjustment sync must subtract active claims instead of overwriting them",
    );

    const duplicateDuringActive = await redisStockGatekeeper.precheckAndClaim({
      itemKey: bucketKey,
      quantity: 5,
      referenceId: bucketRef,
      referenceType: "CHECKOUT",
      userId: "user_bucket_1",
      bucketCount: 4,
    });
    assert.equal(duplicateDuringActive.success, true);
    if (duplicateDuringActive.success) {
      assert.equal(duplicateDuringActive.alreadyClaimed, true);
    }

    // DB truth grows to 47 while 5 units remain claimed -> Redis target 42.
    await redisStockGatekeeper.setStockCounter(bucketKey, 47);
    const afterGrowValues = await Promise.all(
      [0, 1, 2, 3].map((b) =>
        redis.client.get(
          redisStockGatekeeper.getStockKey({ ...bucketKey, bucketIndex: b }),
        ),
      ),
    );
    assert.equal(
      afterGrowValues.reduce((sum, v) => sum + Number(v), 0),
      42,
      "Restock delta must apply on top of active claim reservations",
    );

    await redisStockGatekeeper.rollbackClaim({
      itemKey: bucketKey,
      referenceId: bucketRef,
      quantity: 5,
    });
    const afterRollbackValues = await Promise.all(
      [0, 1, 2, 3].map((b) =>
        redis.client.get(
          redisStockGatekeeper.getStockKey({ ...bucketKey, bucketIndex: b }),
        ),
      ),
    );
    assert.equal(
      afterRollbackValues.reduce((sum, v) => sum + Number(v), 0),
      47,
      "Rollback after claim-safe sync must converge to DB truth (47)",
    );
    console.log(
      "  ✓ Partial init repair, active-claim deferral, and claim-safe stock sync verified",
    );

    console.log(
      "\n==================================================\n🎉 All Gatekeeper Claim Lifecycle Tests Passed\n==================================================",
    );
  } finally {
    if (originalBucketCount === undefined) {
      delete process.env.INVENTORY_BUCKET_COUNT;
    } else {
      process.env.INVENTORY_BUCKET_COUNT = originalBucketCount;
    }
    if (originalClaimTtl === undefined) {
      delete process.env.INVENTORY_CLAIM_TTL_SECONDS;
    } else {
      process.env.INVENTORY_CLAIM_TTL_SECONDS = originalClaimTtl;
    }
    await redis.close();
  }
}

runGatekeeperClaimLifecycleTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("❌ Gatekeeper claim lifecycle tests failed:", err);
    process.exit(1);
  });
