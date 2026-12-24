import { getInventoryItem } from "@repo/inventory-db";
import {
  createTenantWarehouseHashTag,
  validateClusterHashTag,
  assertClusterSlotAlignment,
  evalTenantWarehouseSafe,
  CrossSlotValidationError,
  InvalidHashTagError,
  DEFAULT_TENANT_ID,
  TENANT_WAREHOUSE_TAG_PATTERN,
} from "@repo/redis";
import { logger, inventoryMetrics } from "../observability/metrics.js";
import { redis } from "../utils/redis.js";
import { writeCentralizedStockCache } from "../cache/inventory-cache.js";

export type PrecheckResult =
  | { success: true; remainingQuantity: number }
  | { success: false; reason: "INSUFFICIENT_STOCK"; availableQuantity: number }
  | { success: false; reason: "ITEM_NOT_FOUND" };

/**
 * Atomic reservation pre-check Lua script.
 * KEYS[1]: stock:available:{tenant_id:warehouse_id}:productId:variantId
 * KEYS[2]: stock:claim:{tenant_id:warehouse_id}:referenceId
 * ARGV[1]: requestedQuantity
 * ARGV[2]: claimTtlSeconds
 *
 * Both keys MUST share the exact same hash tag {...} so Redis Cluster
 * hashes them to the same slot (CRC16), avoiding CROSSSLOT errors.
 */
const RESERVE_LUA = `
local existingClaim = redis.call('GET', KEYS[2])
if existingClaim then
  local current = redis.call('GET', KEYS[1])
  return { 2, current and tonumber(current) or 0 }
end
local currentStock = redis.call('GET', KEYS[1])
if not currentStock then
  return { -1, 0 }
end
local stock = tonumber(currentStock)
local requested = tonumber(ARGV[1])
if stock < requested then
  return { 0, stock }
end
local remaining = redis.call('DECRBY', KEYS[1], requested)
redis.call('SET', KEYS[2], requested, 'EX', ARGV[2])
return { 1, remaining }
`;

/**
 * Atomic multi-bucket reservation Lua script.
 * KEYS[1..N]: stock:available:{tenant_id:warehouse_id}:productId:variantId:b0..bN-1
 * KEYS[N+1]: stock:claim:{tenant_id:warehouse_id}:referenceId
 * KEYS[N+2]: stock:claim:{tenant_id:warehouse_id}:referenceId:alloc
 * ARGV[1]: requestedQuantity
 * ARGV[2]: claimTtlSeconds
 * ARGV[3]: bucketCount
 *
 * All keys share the same {tenant_id:warehouse_id} hash tag, so they map to one slot.
 * Allocations are persisted per bucket so rollback restores the exact quantities.
 */
const RESERVE_BUCKETS_LUA = `
local n = tonumber(ARGV[3])
local requested = tonumber(ARGV[1])
if redis.call('GET', KEYS[n + 1]) then
  local currentTotal = 0
  for i = 1, n do
    local v = redis.call('GET', KEYS[i])
    if v then
      currentTotal = currentTotal + tonumber(v)
    end
  end
  return { 2, currentTotal }
end
local total = 0
for i = 1, n do
  local v = redis.call('GET', KEYS[i])
  if not v then
    return { -1, 0 }
  end
  total = total + tonumber(v)
end
if total < requested then
  return { 0, total }
end
local remainingReq = requested
local allocations = {}
for i = 1, n do
  local stock = tonumber(redis.call('GET', KEYS[i]))
  local take = stock
  if take > remainingReq then
    take = remainingReq
  end
  if take > 0 then
    redis.call('DECRBY', KEYS[i], take)
    remainingReq = remainingReq - take
  end
  allocations[i] = tostring(take)
end
redis.call('SET', KEYS[n + 1], requested, 'EX', ARGV[2])
redis.call('SET', KEYS[n + 2], table.concat(allocations, ','), 'EX', ARGV[2])
return { 1, total - requested }
`;

/**
 * Compensation rollback Lua script (single-key and bucketed modes).
 * KEYS[1]: stock:claim:{tenant_id:warehouse_id}:referenceId
 * KEYS[2]: stock:claim:{tenant_id:warehouse_id}:referenceId:alloc
 * KEYS[3]: base stock key (no bucket suffix)
 * ARGV[1]: fallbackQuantity
 * ARGV[2]: base stock key (used to rebuild :b0..:bN bucket keys)
 */
const ROLLBACK_LUA = `
local claimed = redis.call('GET', KEYS[1])
local alloc = redis.call('GET', KEYS[2])
local restored = 0
if alloc then
  local idx = 0
  for token in string.gmatch(alloc, '([^,]+)') do
    local q = tonumber(token) or 0
    if q > 0 then
      local bucketKey = ARGV[2] .. ':b' .. idx
      if redis.call('EXISTS', bucketKey) == 1 then
        redis.call('INCRBY', bucketKey, q)
        restored = restored + q
      end
    end
    idx = idx + 1
  end
  redis.call('DEL', KEYS[2])
else
  -- No allocation record: only legacy/single-key claims carry a claim value.
  -- If the claim key is gone, this rollback already ran; do not restore twice.
  if claimed then
    local qtyToRestore = tonumber(claimed) or 0
    if qtyToRestore > 0 and redis.call('EXISTS', KEYS[3]) == 1 then
      redis.call('INCRBY', KEYS[3], qtyToRestore)
      restored = qtyToRestore
    end
  end
end
redis.call('DEL', KEYS[1])
return restored
`;

const INCREMENT_LUA = `
local exists = redis.call('EXISTS', KEYS[1])
if exists == 1 then
  return redis.call('INCRBY', KEYS[1], ARGV[1])
end
return -1
`;

export interface GatekeeperItemKey {
  productId: number;
  variantId: string;
  warehouseId: string;
  tenantId?: string;
  bucketIndex?: number;
}

export class RedisStockGatekeeper {
  /**
   * Generates deterministic Redis Cluster Hash Tag {tenant_id:warehouse_id}.
   * Strictly enforces dual-token structural bracket tagging {tenant_id:warehouse_id} across all keys.
   * If tenantId is omitted, defaults to DEFAULT_TENANT_ID ("larekmart").
   * Validates structure against TENANT_WAREHOUSE_TAG_PATTERN.
   */
  public getClusterHashTag(warehouseId: string, tenantId?: string): string {
    const tag = createTenantWarehouseHashTag(warehouseId, tenantId);
    validateClusterHashTag(tag, TENANT_WAREHOUSE_TAG_PATTERN);
    return tag;
  }

  /**
   * Deterministic cluster key blueprint:
   * stock:available:{tenant_id:warehouse_id}:productId:variantId
   * E.g. stock:available:{pk_khi_01}:prod_9981:var_002
   */
  public getStockKey(key: GatekeeperItemKey): string {
    const tag = this.getClusterHashTag(key.warehouseId, key.tenantId);
    const bucketSuffix =
      typeof key.bucketIndex === "number" ? `:b${key.bucketIndex}` : "";
    return `stock:available:${tag}:${key.productId}:${key.variantId}${bucketSuffix}`;
  }

  /**
   * Deterministic cluster claim key blueprint:
   * stock:claim:{tenant_id:warehouse_id}:referenceId
   * When scoped by an item key, the claim key also includes the product/variant
   * identity so two SKUs cannot share one claim key.
   * Shares the exact same hash tag {tag} as getStockKey, guaranteeing execution on the identical cluster slot.
   */
  public getClaimKey(
    referenceId: string,
    tagOrKey: GatekeeperItemKey | string,
  ): string {
    const tag =
      typeof tagOrKey === "string"
        ? this.getClusterHashTag(tagOrKey)
        : this.getClusterHashTag(tagOrKey.warehouseId, tagOrKey.tenantId);
    const identity =
      typeof tagOrKey !== "string"
        ? `:${tagOrKey.productId}:${tagOrKey.variantId}`
        : "";
    return `stock:claim:${tag}${identity}:${referenceId}`;
  }

  /**
   * Mutex lock key for cold cache warming:
   * stock:lock:{tenant_id:warehouse_id}:productId:variantId
   */
  public getLockKey(key: GatekeeperItemKey): string {
    const tag = this.getClusterHashTag(key.warehouseId, key.tenantId);
    return `stock:lock:${tag}:${key.productId}:${key.variantId}`;
  }

  /**
   * Pre-checks stock availability in Redis using an atomic Lua script.
   * If stock is insufficient, fast-rejects in <1ms without touching PostgreSQL.
   * If stock is available, decrements the counter and registers a temporary claim token.
   * If cold cache (key missing), lazily warms up ground truth from PostgreSQL with a distributed mutex.
   *
   * High-Concurrency Flash Sale Support:
   * When bucketCount > 1 is supplied, distributes access randomly across N sub-buckets
   * (e.g. stock:available:{wh}:prod:var:b0..b3) to eliminate Redis single-core CPU saturation.
   *
   * Cluster Safe: Both stockKey and claimKey share the exact hash tag {tenant_id:warehouse_id},
   * preventing cross-slot errors in Redis Cluster sharding deployments.
   */
  /**
   * Reads the configured number of stock sub-buckets from the environment.
   * Defaults to 1 (single-key mode) so bucketed mode is strictly opt-in.
   */
  private getConfiguredBucketCount(): number {
    const raw = Number(process.env.INVENTORY_BUCKET_COUNT ?? 1);
    return Number.isFinite(raw) && raw > 1 ? Math.floor(raw) : 1;
  }

  async precheckAndClaim(params: {
    itemKey: GatekeeperItemKey;
    quantity: number;
    referenceId: string;
    claimTtlSeconds?: number;
    bucketCount?: number;
  }): Promise<PrecheckResult> {
    const {
      bucketCount: requestedBucketCount,
      itemKey,
      quantity,
      referenceId,
      claimTtlSeconds = 60,
    } = params;
    const bucketCount = requestedBucketCount ?? this.getConfiguredBucketCount();

    if (bucketCount > 1) {
      return this.claimAcrossBuckets({
        itemKey,
        quantity,
        referenceId,
        claimTtlSeconds,
        bucketCount,
      });
    }

    return this.precheckAndClaimSingleKey(params);
  }

  /**
   * Atomically claims stock spread across N sub-buckets.
   * A reservation larger than one bucket can span multiple buckets in a single
   * Lua execution (all keys share the {tenant:warehouse} hash slot).
   */
  private async claimAcrossBuckets(params: {
    itemKey: GatekeeperItemKey;
    quantity: number;
    referenceId: string;
    claimTtlSeconds: number;
    bucketCount: number;
  }): Promise<PrecheckResult> {
    const { itemKey, quantity, referenceId, claimTtlSeconds, bucketCount } =
      params;
    const bucketKeys = Array.from({ length: bucketCount }, (_, index) =>
      this.getStockKey({ ...itemKey, bucketIndex: index }),
    );
    const claimKey = this.getClaimKey(referenceId, itemKey);
    const allocKey = `${claimKey}:alloc`;

    assertClusterSlotAlignment([...bucketKeys, claimKey, allocKey], {
      requireStructuralTag: true,
      tagPattern: TENANT_WAREHOUSE_TAG_PATTERN,
    });

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const rawResult = (await evalTenantWarehouseSafe(
          redis.client,
          RESERVE_BUCKETS_LUA,
          bucketKeys.length + 2,
          ...bucketKeys,
          claimKey,
          allocKey,
          String(quantity),
          String(claimTtlSeconds),
          String(bucketCount),
        )) as [number, number];

        const [code, value] = rawResult;

        if (code === 1) {
          inventoryMetrics.gatekeeperClaimsTotal.inc();
          return { success: true, remainingQuantity: value };
        }

        // Duplicate referenceId: the claim already exists. Do not decrement again.
        if (code === 2) {
          return { success: true, remainingQuantity: value };
        }

        if (code === 0) {
          inventoryMetrics.gatekeeperFastRejectsTotal.inc();
          inventoryMetrics.oversellPreventedTotal.inc();
          return {
            success: false,
            reason: "INSUFFICIENT_STOCK",
            availableQuantity: value,
          };
        }

        // Cold cache: one or more buckets are missing. Warm all buckets from DB.
        const warmUpSuccess = await this.warmUpBucketsFromDatabase(
          itemKey,
          bucketCount,
        );
        if (!warmUpSuccess) {
          return { success: false, reason: "ITEM_NOT_FOUND" };
        }
      } catch (err) {
        if (
          err instanceof CrossSlotValidationError ||
          err instanceof InvalidHashTagError
        ) {
          logger.error(
            "FATAL: Redis Gatekeeper rejected request due to CROSSSLOT / Hash Tag violation",
            {
              error: err.message,
              stack: err.stack,
            },
          );
          throw err;
        }
        logger.warn(
          "Redis Gatekeeper bucketed precheck failed, falling back to database evaluation",
          { error: err instanceof Error ? err.message : String(err) },
        );
        return { success: true, remainingQuantity: 0 };
      }
    }

    return { success: true, remainingQuantity: 0 };
  }

  /**
   * Core atomic Lua execution against a single stock key.
   */
  private async precheckAndClaimSingleKey(params: {
    itemKey: GatekeeperItemKey;
    quantity: number;
    referenceId: string;
    claimTtlSeconds?: number;
  }): Promise<PrecheckResult> {
    const { itemKey, quantity, referenceId, claimTtlSeconds = 60 } = params;
    const stockKey = this.getStockKey(itemKey);
    const claimKey = this.getClaimKey(referenceId, itemKey);

    // Enforce pre-execution cross-slot validation: guaranteed CRC16 slot alignment & {tenant:wh} tag enforcement
    assertClusterSlotAlignment([stockKey, claimKey], {
      requireStructuralTag: true,
      tagPattern: TENANT_WAREHOUSE_TAG_PATTERN,
    });

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const rawResult = (await evalTenantWarehouseSafe(
          redis.client,
          RESERVE_LUA,
          2,
          stockKey,
          claimKey,
          String(quantity),
          String(claimTtlSeconds),
        )) as [number, number];

        const [code, value] = rawResult;

        if (code === 1) {
          // Success: counter decremented, claim registered
          inventoryMetrics.gatekeeperClaimsTotal.inc();
          return { success: true, remainingQuantity: value };
        }

        // Duplicate referenceId: the claim already exists. Do not decrement again.
        if (code === 2) {
          return { success: true, remainingQuantity: value };
        }

        if (code === 0) {
          // Insufficient stock: Fast reject
          inventoryMetrics.gatekeeperFastRejectsTotal.inc();
          inventoryMetrics.oversellPreventedTotal.inc();
          return {
            success: false,
            reason: "INSUFFICIENT_STOCK",
            availableQuantity: value,
          };
        }

        if (code === -1) {
          // Cold cache: Warm up from PostgreSQL
          const warmUpSuccess = await this.warmUpFromDatabase(itemKey);
          if (!warmUpSuccess) {
            return { success: false, reason: "ITEM_NOT_FOUND" };
          }
          // Loop and retry Lua evaluation with populated cache
          continue;
        }
      } catch (err) {
        if (
          err instanceof CrossSlotValidationError ||
          err instanceof InvalidHashTagError
        ) {
          logger.error(
            "FATAL: Redis Gatekeeper rejected request due to CROSSSLOT / Hash Tag violation",
            {
              error: err.message,
              stack: err.stack,
            },
          );
          throw err;
        }
        logger.warn(
          "Redis Gatekeeper precheck failed, falling back to database evaluation",
          { error: err instanceof Error ? err.message : String(err) },
        );
        // Fallback gracefully: allow PostgreSQL transaction to evaluate directly
        return { success: true, remainingQuantity: 0 };
      }
    }

    // Default fallback if warm-up retries were exhausted
    return { success: true, remainingQuantity: 0 };
  }

  /**
   * Initializes or re-balances stock for a hot flash-sale SKU across N sub-buckets in Redis.
   */
  async initializeBucketedStock(params: {
    itemKey: GatekeeperItemKey;
    totalQuantity: number;
    bucketCount: number;
    ttlSeconds?: number;
  }): Promise<void> {
    const { itemKey, totalQuantity, bucketCount, ttlSeconds = 3600 } = params;
    const baseQtyPerBucket = Math.floor(totalQuantity / bucketCount);
    let remainder = totalQuantity % bucketCount;

    const pipeline = redis.client.pipeline();
    for (let b = 0; b < bucketCount; b++) {
      const bucketQty = baseQtyPerBucket + (remainder > 0 ? 1 : 0);
      remainder--;
      const bucketKey = this.getStockKey({ ...itemKey, bucketIndex: b });
      pipeline.set(bucketKey, String(Math.max(0, bucketQty)), "EX", ttlSeconds);
    }
    await pipeline.exec();
    logger.info(`Initialized bucketed stock across ${bucketCount} partitions`, {
      productId: itemKey.productId,
      variantId: itemKey.variantId,
      totalQuantity,
      bucketCount,
    });
  }

  /**
   * Lazily loads ground-truth availableQuantity from PostgreSQL into Redis using a distributed mutex.
   */
  private async warmUpFromDatabase(key: GatekeeperItemKey): Promise<boolean> {
    const lockKey = this.getLockKey(key);
    const stockKey = this.getStockKey(key);

    try {
      // Acquire 2-second mutex to prevent concurrent thundering herd to DB
      const acquired = await redis.client.set(lockKey, "1", "PX", 2000, "NX");

      if (acquired === "OK") {
        try {
          const item = await getInventoryItem(key);
          if (!item || item.status === "INACTIVE") {
            return false;
          }

          // Cache availableQuantity with a 1-hour rolling TTL
          // NX keeps a concurrent warm-up or in-flight claim from being overwritten.
          await redis.client.set(
            stockKey,
            String(item.availableQuantity),
            "EX",
            3600,
            "NX",
          );
          // Keep centralized cache in sync
          await writeCentralizedStockCache(
            key.productId,
            item.availableQuantity,
            key.variantId,
          );
          return true;
        } finally {
          await redis.client.del(lockKey);
        }
      } else {
        // Another instance is loading, wait briefly before retrying
        await new Promise((resolve) => setTimeout(resolve, 50));
        return true;
      }
    } catch (error) {
      logger.error("Failed to warm up inventory gatekeeper cache", {
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Lazily loads ground-truth stock from PostgreSQL and distributes it evenly
   * across all configured sub-buckets so multi-bucket claims never over-allocate.
   */
  private async warmUpBucketsFromDatabase(
    key: GatekeeperItemKey,
    bucketCount: number,
  ): Promise<boolean> {
    const lockKey = this.getLockKey(key);
    try {
      const acquired = await redis.client.set(lockKey, "1", "PX", 2000, "NX");
      if (acquired === "OK") {
        try {
          const bucketKeys = Array.from({ length: bucketCount }, (_, index) =>
            this.getStockKey({ ...key, bucketIndex: index }),
          );
          const existingBuckets = await redis.client.mget(...bucketKeys);
          if (existingBuckets.some((value) => value !== null)) {
            // Buckets already exist (initialized or partially claimed). Never
            // overwrite them with the full DB quantity, which would duplicate stock.
            return true;
          }
          const item = await getInventoryItem(key);
          if (!item || item.status === "INACTIVE") {
            return false;
          }
          await this.initializeBucketedStock({
            itemKey: key,
            totalQuantity: item.availableQuantity,
            bucketCount,
          });
          await writeCentralizedStockCache(
            key.productId,
            item.availableQuantity,
            key.variantId,
          );
          return true;
        } finally {
          await redis.client.del(lockKey);
        }
      }
      // Another instance is warming the buckets; wait briefly before retrying.
      await new Promise((resolve) => setTimeout(resolve, 50));
      return true;
    } catch (error) {
      logger.error("Failed to warm up bucketed inventory gatekeeper cache", {
        key,
        bucketCount,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Finalizes a reservation claim upon successful PostgreSQL commit.
   * Cleans up the temporary claim token and its bucket allocation record.
   */
  async finalizeClaim(
    referenceId: string,
    tagOrKey?: GatekeeperItemKey | string,
  ): Promise<void> {
    try {
      if (tagOrKey) {
        const claimKey = this.getClaimKey(referenceId, tagOrKey);
        await redis.client.del(claimKey, `${claimKey}:alloc`);
      }
      // Also delete legacy un-tagged key if present
      const legacyKey = redis.keys.namespace("stock", "claim", referenceId);
      await redis.client.del(legacyKey);
    } catch (error) {
      logger.warn("Failed to finalize gatekeeper claim token", {
        referenceId,
        error,
      });
    }
  }

  /**
   * Compensates and restores claimed stock in Redis if PostgreSQL transaction fails.
   */
  async rollbackClaim(params: {
    itemKey: GatekeeperItemKey;
    referenceId: string;
    quantity: number;
  }): Promise<void> {
    const { itemKey, referenceId, quantity } = params;
    const stockKey = this.getStockKey(itemKey);
    const claimKey = this.getClaimKey(referenceId, itemKey);
    const allocKey = `${claimKey}:alloc`;
    // In bucketed mode, base `stockKey` has no matching key in Redis. Restore
    // the fallback quantity to bucket 0 when the allocation record is missing.
    const bucketCount =
      typeof itemKey.bucketIndex === "number"
        ? 1
        : this.getConfiguredBucketCount();
    const fallbackStockKey =
      bucketCount > 1
        ? this.getStockKey({ ...itemKey, bucketIndex: 0 })
        : stockKey;

    try {
      assertClusterSlotAlignment(
        [claimKey, allocKey, stockKey, fallbackStockKey],
        {
          requireStructuralTag: true,
          tagPattern: TENANT_WAREHOUSE_TAG_PATTERN,
        },
      );
      inventoryMetrics.gatekeeperRollbacksTotal.inc();
      await evalTenantWarehouseSafe(
        redis.client,
        ROLLBACK_LUA,
        3,
        claimKey,
        allocKey,
        fallbackStockKey,
        String(quantity),
        stockKey,
      );
      logger.info("Rolled back Redis gatekeeper stock claim", {
        itemKey,
        referenceId,
        quantity,
      });
    } catch (error) {
      if (
        error instanceof CrossSlotValidationError ||
        error instanceof InvalidHashTagError
      ) {
        throw error;
      }
      logger.error("Failed to rollback Redis gatekeeper stock claim", {
        itemKey,
        referenceId,
        error,
      });
    }
  }

  /**
   * Increments the Redis stock counter when an active reservation is released, cancelled, or expired.
   */
  async incrementStockCounter(
    key: GatekeeperItemKey,
    quantity: number,
  ): Promise<void> {
    if (quantity <= 0) return;
    const bucketCount =
      typeof key.bucketIndex === "number" ? 1 : this.getConfiguredBucketCount();

    try {
      // Bucketed mode: restore into the first existing bucket so total stock is conserved.
      for (let index = 0; index < bucketCount; index++) {
        const stockKey = this.getStockKey(
          bucketCount > 1 ? { ...key, bucketIndex: index } : key,
        );
        const updatedStock = (await evalTenantWarehouseSafe(
          redis.client,
          INCREMENT_LUA,
          1,
          stockKey,
          String(quantity),
        )) as number;

        if (updatedStock >= 0) {
          let totalStock = updatedStock;
          if (bucketCount > 1) {
            const values = await redis.client.mget(
              ...Array.from({ length: bucketCount }, (_, i) =>
                this.getStockKey({ ...key, bucketIndex: i }),
              ),
            );
            totalStock = values.reduce(
              (sum, value) => sum + (Number(value) || 0),
              0,
            );
          }
          await writeCentralizedStockCache(
            key.productId,
            totalStock,
            key.variantId,
          );
          return;
        }
      }
    } catch (error) {
      if (
        error instanceof CrossSlotValidationError ||
        error instanceof InvalidHashTagError
      ) {
        throw error;
      }
      logger.warn("Failed to increment Redis gatekeeper stock counter", {
        key,
        quantity,
        error,
      });
    }
  }

  /**
   * Directly sets or syncs the stock counter in Redis (e.g. after restock or adjustment).
   */
  async setStockCounter(
    key: GatekeeperItemKey,
    quantity: number,
  ): Promise<void> {
    const bucketCount =
      typeof key.bucketIndex === "number" ? 1 : this.getConfiguredBucketCount();
    try {
      if (bucketCount > 1) {
        await this.initializeBucketedStock({
          itemKey: key,
          totalQuantity: quantity,
          bucketCount,
        });
      } else {
        const stockKey = this.getStockKey(key);
        await redis.client.set(stockKey, String(quantity), "EX", 3600);
      }
      await writeCentralizedStockCache(key.productId, quantity, key.variantId);
    } catch (error) {
      logger.warn("Failed to set Redis gatekeeper stock counter", {
        key,
        quantity,
        error,
      });
    }
  }

  /**
   * Invalidates the stock counter in Redis (forces lazy reload on next reservation).
   */
  async invalidateCounter(key: GatekeeperItemKey): Promise<void> {
    const bucketCount =
      typeof key.bucketIndex === "number" ? 1 : this.getConfiguredBucketCount();
    try {
      if (bucketCount > 1) {
        const keys = [
          this.getStockKey(key),
          ...Array.from({ length: bucketCount }, (_, index) =>
            this.getStockKey({ ...key, bucketIndex: index }),
          ),
        ];
        await redis.client.del(...keys);
      } else {
        await redis.client.del(this.getStockKey(key));
      }
    } catch (error) {
      logger.warn("Failed to invalidate Redis gatekeeper stock counter", {
        key,
        error,
      });
    }
  }
}

export const redisStockGatekeeper = new RedisStockGatekeeper();
