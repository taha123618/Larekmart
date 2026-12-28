import assert from "node:assert/strict";
import {
  QuotaStockAllocator,
  buildQuotaClaimKey,
  buildQuotaKey,
  splitQuotaByWeight,
  type QuotaClaimOutcome,
  type QuotaItemKey,
  type QuotaShardStore,
} from "../src/gatekeeper/quota-stock-allocator.js";

class InMemoryQuotaShardStore implements QuotaShardStore {
  readonly quotas = new Map<string, number>();
  readonly claims = new Map<
    string,
    { quantity: number; fingerprint: string }
  >();

  async claim(params: {
    quotaKey: string;
    claimKey: string;
    quantity: number;
    ttlSeconds: number;
    fingerprint: string;
  }): Promise<QuotaClaimOutcome> {
    const existing = this.claims.get(params.claimKey);
    if (existing) {
      const available = this.quotas.get(params.quotaKey) ?? 0;
      if (existing.fingerprint !== params.fingerprint) {
        return {
          status: "CONFLICT",
          quantity: existing.quantity,
          available,
        };
      }
      return {
        status: "ALREADY_CLAIMED",
        quantity: existing.quantity,
        available,
      };
    }

    if (!this.quotas.has(params.quotaKey)) {
      return { status: "UNINITIALIZED", quantity: 0, available: 0 };
    }

    const available = this.quotas.get(params.quotaKey)!;
    const take = Math.min(params.quantity, available);
    if (take <= 0) {
      return { status: "INSUFFICIENT", quantity: 0, available };
    }

    this.quotas.set(params.quotaKey, available - take);
    this.claims.set(params.claimKey, {
      quantity: take,
      fingerprint: params.fingerprint,
    });
    return { status: "CLAIMED", quantity: take, available: available - take };
  }

  async rollback(params: {
    quotaKey: string;
    claimKey: string;
  }): Promise<number> {
    const existing = this.claims.get(params.claimKey);
    if (!existing) return 0;
    this.quotas.set(
      params.quotaKey,
      (this.quotas.get(params.quotaKey) ?? 0) + existing.quantity,
    );
    this.claims.delete(params.claimKey);
    return existing.quantity;
  }

  async finalize(params: { claimKey: string }): Promise<void> {
    this.claims.delete(params.claimKey);
  }

  async getAvailable(quotaKey: string): Promise<number> {
    return this.quotas.get(quotaKey) ?? 0;
  }

  async setQuota(quotaKey: string, quantity: number): Promise<void> {
    this.quotas.set(quotaKey, Math.max(0, Math.floor(quantity)));
  }

  async increment(quotaKey: string, quantity: number): Promise<number> {
    if (!this.quotas.has(quotaKey)) return -1;
    const next = (this.quotas.get(quotaKey) ?? 0) + quantity;
    this.quotas.set(quotaKey, next);
    return next;
  }
}

async function runQuotaStockAllocatorTests(): Promise<void> {
  console.log("==================================================");
  console.log("⚡ Quota-Based Multi-Shard Inventory Allocator Tests");
  console.log("==================================================");

  const itemKey: QuotaItemKey = {
    productId: 4242,
    variantId: "var_quota_hot",
    warehouseId: "wh_quota_01",
    tenantId: "tenant_quota",
  };

  // 1. Largest-remainder quota splitting preserves the exact total.
  console.log("\n1. Testing weighted quota split invariants...");
  assert.deepEqual(splitQuotaByWeight(10, [1, 1, 1]), [4, 3, 3]);
  assert.deepEqual(splitQuotaByWeight(10, [2, 1, 1]), [5, 3, 2]);
  assert.equal(
    splitQuotaByWeight(999, [3, 2, 1]).reduce((sum, value) => sum + value, 0),
    999,
  );
  assert.deepEqual(splitQuotaByWeight(0, [1, 2]), [0, 0]);
  console.log("  ✓ Quota split sums match total for arbitrary weights");

  // 2. Claims span actual shards and rollback restores every shard.
  console.log("\n2. Testing distributed claim and rollback across shards...");
  const stores = [
    new InMemoryQuotaShardStore(),
    new InMemoryQuotaShardStore(),
    new InMemoryQuotaShardStore(),
  ];
  const allocator = new QuotaStockAllocator({
    shards: [
      { id: "shard-0", store: stores[0]!, weight: 1 },
      { id: "shard-1", store: stores[1]!, weight: 1 },
      { id: "shard-2", store: stores[2]!, weight: 1 },
    ],
    ttlSeconds: 120,
  });
  await allocator.setStockCounter(itemKey, 9);
  assert.deepEqual(
    stores.map((store) => [...store.quotas.values()][0]),
    [3, 3, 3],
  );

  const claim = await allocator.precheckAndClaim({
    itemKey,
    quantity: 7,
    referenceId: "quota-ref-1",
  });
  assert.equal(claim.success, true);
  if (claim.success) {
    assert.equal(claim.alreadyClaimed, false);
    assert.equal(claim.remainingQuantity, 2);
  }
  const usedShards = stores.filter((store) => store.claims.size > 0).length;
  assert.ok(usedShards >= 3, "Expected the 7-unit claim to span shards");

  await allocator.rollbackClaim({ itemKey, referenceId: "quota-ref-1" });
  assert.equal(await allocator.getTotalAvailable(itemKey), 9);
  assert.equal(
    stores.reduce((sum, store) => sum + store.claims.size, 0),
    0,
  );
  console.log(
    "  ✓ Claim reduced quota on shards; rollback restored exact total",
  );

  // 3. Insufficient total across shards compensates partial claims.
  console.log("\n3. Testing insufficient quota partial compensation...");
  const insufficient = await allocator.precheckAndClaim({
    itemKey,
    quantity: 10,
    referenceId: "quota-ref-too-many",
  });
  assert.equal(insufficient.success, false);
  if (!insufficient.success) {
    assert.equal(insufficient.reason, "INSUFFICIENT_STOCK");
    assert.equal(insufficient.availableQuantity, 9);
  }
  assert.equal(await allocator.getTotalAvailable(itemKey), 9);
  assert.equal(
    stores.reduce((sum, store) => sum + store.claims.size, 0),
    0,
  );
  console.log(
    "  ✓ Partial allocations rolled back on insufficient total quota",
  );

  // 4. Duplicate referenceId returns idempotent success without double-deducting.
  console.log("\n4. Testing idempotent duplicate claims...");
  const first = await allocator.precheckAndClaim({
    itemKey,
    quantity: 4,
    referenceId: "quota-ref-dupe",
  });
  assert.equal(first.success, true);
  const second = await allocator.precheckAndClaim({
    itemKey,
    quantity: 4,
    referenceId: "quota-ref-dupe",
  });
  assert.equal(second.success, true);
  if (second.success) {
    assert.equal(second.alreadyClaimed, true);
  }
  assert.equal(await allocator.getTotalAvailable(itemKey), 5);

  const conflict = await allocator.precheckAndClaim({
    itemKey,
    quantity: 5,
    referenceId: "quota-ref-dupe",
  });
  assert.equal(conflict.success, false);
  if (!conflict.success) {
    assert.equal(conflict.reason, "RESERVATION_CONFLICT");
  }
  console.log("  ✓ Duplicate claim is idempotent; changed attributes conflict");

  // 5. Finalize keeps the deduction and releases only claim metadata.
  console.log("\n5. Testing finalize semantics...");
  await allocator.finalizeClaim({ itemKey, referenceId: "quota-ref-dupe" });
  assert.equal(await allocator.getTotalAvailable(itemKey), 5);
  assert.equal(
    stores.reduce((sum, store) => sum + store.claims.size, 0),
    0,
  );
  console.log("  ✓ Finalize preserves quota deduction and clears claim state");

  // 6. Restock/setStockCounter syncs DB truth across shards and release increments.
  console.log("\n6. Testing quota sync and increment...");
  await allocator.setStockCounter(itemKey, 12);
  assert.deepEqual(
    stores.map((store) => [...store.quotas.values()][0]),
    [3, 3, 3].map((value) => value + 1),
  );
  await allocator.incrementStockCounter(itemKey, 3);
  assert.equal(await allocator.getTotalAvailable(itemKey), 15);
  console.log("  ✓ setStockCounter and incrementStockCounter sync shards");

  // 7. Key builders share a structural hash tag.
  console.log("\n7. Testing quota key hash-tag alignment...");
  const quotaKey = buildQuotaKey(itemKey, "shard-0");
  const claimKey = buildQuotaClaimKey(itemKey, "shard-0", "ref-abc");
  assert.ok(quotaKey.includes("{tenant_quota:wh_quota_01}"));
  assert.ok(claimKey.startsWith(`${quotaKey}:claim:`));
  console.log("  ✓ Keys share {tenant:warehouse} hash tag");

  console.log("\n==================================================");
  console.log("🎉 ALL QUOTA ALLOCATOR INVARIANTS PASSED!");
  console.log("==================================================");
}

runQuotaStockAllocatorTests().catch((error) => {
  console.error("Quota allocator test failed:", error);
  process.exit(1);
});
