import { createHash } from "node:crypto";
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
import { getQuotaStockAllocator } from "./quota-stock-allocator.js";

export type PrecheckResult =
  | { success: true; remainingQuantity: number; alreadyClaimed: boolean }
  | { success: false; reason: "INSUFFICIENT_STOCK"; availableQuantity: number }
  | { success: false; reason: "ITEM_NOT_FOUND" }
  | { success: false; reason: "RESERVATION_CONFLICT"; message: string };

export type BucketLifecycleState =
  | "UNINITIALIZED"
  | "INITIALIZING"
  | "READY"
  | "REBALANCING"
  | "DEGRADED";

export type BucketInitializationResult =
  | "INITIALIZED"
  | "ALREADY_READY"
  | "DEFERRED_ACTIVE_CLAIMS";

const DEFAULT_CLAIM_TTL_SECONDS = 900;
const MAX_CLAIM_TTL_SECONDS = 3300;
const STOCK_TTL_SECONDS = 3600;

/**
 * Atomic reservation pre-check Lua script.
 * KEYS[1]: stock:available:{tenant_id:warehouse_id}:productId:variantId
 * KEYS[2]: stock:claim:{tenant_id:warehouse_id}:productId:variantId:referenceId
 * KEYS[3]: stock:claim:...:referenceId:fp (immutable operation fingerprint)
 * KEYS[4]: stock:claims:{tenant_id:warehouse_id}:productId:variantId (active claims hash)
 * ARGV[1]: requestedQuantity
 * ARGV[2]: claimTtlSeconds
 * ARGV[3]: operationFingerprint
 *
 * All keys MUST share the exact same hash tag {...} so Redis Cluster
 * hashes them to the same slot (CRC16), avoiding CROSSSLOT errors.
 *
 * Return codes:
 *   1 = claimed (stock decremented)
 *   2 = duplicate claim with identical fingerprint (no extra decrement)
 *   3 = duplicate referenceId with a different fingerprint (conflict)
 *   0 = insufficient stock
 *  -1 = cold cache (stock key missing)
 */
const RESERVE_LUA = `
local existingClaim = redis.call('GET', KEYS[2])
if existingClaim then
  local current = redis.call('GET', KEYS[1])
  local existingFp = redis.call('GET', KEYS[3])
  if existingFp then
    if existingFp ~= ARGV[3] then
      return { 3, 0 }
    end
  elseif tonumber(existingClaim) ~= tonumber(ARGV[1]) then
    return { 3, 0 }
  end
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
redis.call('SET', KEYS[3], ARGV[3], 'EX', ARGV[2])
redis.call('HSET', KEYS[4], KEYS[2], requested)
redis.call('EXPIRE', KEYS[4], ARGV[2])
return { 1, remaining }
`;

/**
 * Atomic multi-bucket reservation Lua script.
 * KEYS[1..N]: stock:available:{tenant_id:warehouse_id}:productId:variantId:b0..bN-1
 * KEYS[N+1]: stock:claim:{tenant_id:warehouse_id}:productId:variantId:referenceId
 * KEYS[N+2]: claim allocation record (:alloc)
 * KEYS[N+3]: claim fingerprint record (:fp)
 * KEYS[N+4]: active claims hash for the SKU
 * ARGV[1]: requestedQuantity
 * ARGV[2]: claimTtlSeconds
 * ARGV[3]: bucketCount
 * ARGV[4]: operationFingerprint
 *
 * All keys share the same {tenant_id:warehouse_id} hash tag, so they map to one slot.
 * Allocations are persisted per bucket so rollback restores the exact quantities.
 */
const RESERVE_BUCKETS_LUA = `
local n = tonumber(ARGV[3])
local requested = tonumber(ARGV[1])
local claimKey = KEYS[n + 1]
local allocKey = KEYS[n + 2]
local fpKey = KEYS[n + 3]
local activeKey = KEYS[n + 4]
if redis.call('GET', claimKey) then
  local currentTotal = 0
  for i = 1, n do
    local v = redis.call('GET', KEYS[i])
    if v then
      currentTotal = currentTotal + tonumber(v)
    end
  end
  local existingFp = redis.call('GET', fpKey)
  if existingFp then
    if existingFp ~= ARGV[4] then
      return { 3, 0 }
    end
  else
    local existingClaim = redis.call('GET', claimKey)
    if existingClaim and tonumber(existingClaim) ~= requested then
      return { 3, 0 }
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
redis.call('SET', claimKey, requested, 'EX', ARGV[2])
redis.call('SET', allocKey, table.concat(allocations, ','), 'EX', ARGV[2])
redis.call('SET', fpKey, ARGV[4], 'EX', ARGV[2])
redis.call('HSET', activeKey, claimKey, requested)
redis.call('EXPIRE', activeKey, ARGV[2])
return { 1, total - requested }
`;

/**
 * Compensation rollback Lua script (single-key and bucketed modes).
 * KEYS[1]: claim key
 * KEYS[2]: allocation record (:alloc)
 * KEYS[3]: fingerprint record (:fp)
 * KEYS[4]: active claims hash
 * KEYS[5]: fallback stock key (used to restore non-bucketed claims)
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
else
  -- No allocation record: only legacy/single-key claims carry a claim value.
  -- If the claim key is gone, this rollback already ran; do not restore twice.
  if claimed then
    local qtyToRestore = tonumber(claimed) or 0
    if qtyToRestore > 0 and redis.call('EXISTS', KEYS[5]) == 1 then
      redis.call('INCRBY', KEYS[5], qtyToRestore)
      restored = qtyToRestore
    end
  end
end
redis.call('HDEL', KEYS[4], KEYS[1])
redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
return restored
`;

/**
 * Atomically initializes (or force-replaces) all stock buckets with a READY
 * lifecycle marker. Refuses to overwrite buckets while active claims exist
 * unless `force` is explicitly requested.
 *
 * KEYS[1..N]: bucket keys
 * KEYS[N+1]: bucket lifecycle state key
 * KEYS[N+2]: active claims hash key
 * ARGV[1]: bucketCount
 * ARGV[2]: ttlSeconds
 * ARGV[3]: force flag ("1" | "0")
 * ARGV[4..3+N]: per-bucket quantities
 *
 * Returns 1 = initialized, 2 = already ready, 3 = deferred active claims.
 */
const INITIALIZE_BUCKETS_LUA = `
local n = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local force = ARGV[3] == '1'
local stateKey = KEYS[n + 1]
local activeKey = KEYS[n + 2]
local state = redis.call('GET', stateKey)
local allExist = true
for i = 1, n do
  if redis.call('EXISTS', KEYS[i]) == 0 then
    allExist = false
    break
  end
end
if state == 'READY' and allExist and not force then
  return 2
end
if not force then
  local active = redis.call('HGETALL', activeKey)
  for j = 1, #active, 2 do
    if redis.call('EXISTS', active[j]) == 0 then
      redis.call('HDEL', activeKey, active[j])
    end
  end
  if redis.call('HLEN', activeKey) > 0 then
    return 3
  end
end
redis.call('SET', stateKey, 'REBALANCING', 'EX', ttl)
for i = 1, n do
  redis.call('SET', KEYS[i], ARGV[3 + i], 'EX', ttl)
end
redis.call('DEL', activeKey)
redis.call('SET', stateKey, 'READY', 'EX', ttl)
return 1
`;

/**
 * Repairs a partially initialized bucket set, preserving existing bucket
 * balances and subtracting live active claims from the database quantity.
 *
 * KEYS[1..N]: bucket keys
 * KEYS[N+1]: bucket lifecycle state key
 * KEYS[N+2]: active claims hash key
 * ARGV[1]: bucketCount
 * ARGV[2]: ttlSeconds
 * ARGV[3]: authoritative available quantity from the database
 *
 * Returns 1 = repaired, 2 = already ready.
 */
const REPAIR_BUCKETS_LUA = `
local n = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local dbQty = tonumber(ARGV[3])
local stateKey = KEYS[n + 1]
local activeKey = KEYS[n + 2]
local state = redis.call('GET', stateKey)
local allExist = true
for i = 1, n do
  if redis.call('EXISTS', KEYS[i]) == 0 then
    allExist = false
    break
  end
end
if allExist and state == 'READY' then
  return 2
end
local active = redis.call('HGETALL', activeKey)
local activeTotal = 0
for j = 1, #active, 2 do
  local claimKey = active[j]
  local qty = tonumber(active[j + 1]) or 0
  if redis.call('EXISTS', claimKey) == 1 then
    activeTotal = activeTotal + qty
  else
    redis.call('HDEL', activeKey, claimKey)
  end
end
local existingTotal = 0
local missing = {}
for i = 1, n do
  local v = redis.call('GET', KEYS[i])
  if v then
    existingTotal = existingTotal + tonumber(v)
  else
    missing[#missing + 1] = i
  end
end
local target = dbQty - activeTotal
if target < 0 then target = 0 end
local remaining = target - existingTotal
if remaining < 0 then remaining = 0 end
redis.call('SET', stateKey, 'REBALANCING', 'EX', ttl)
local m = #missing
for idx = 1, m do
  local i = missing[idx]
  local left = m - idx + 1
  local share = math.floor(remaining / left)
  remaining = remaining - share
  redis.call('SET', KEYS[i], tostring(share), 'EX', ttl)
end
for i = 1, n do
  redis.call('EXPIRE', KEYS[i], ttl)
end
redis.call('SET', stateKey, 'READY', 'EX', ttl)
return 1
`;

/**
 * Atomically syncs stock to an authoritative DB quantity while preserving
 * active in-flight claims.
 *
 * KEYS[1..N]: bucket keys (or the single stock key when N = 1)
 * KEYS[N+1]: bucket lifecycle state key
 * KEYS[N+2]: active claims hash key
 * ARGV[1]: bucketCount
 * ARGV[2]: ttlSeconds
 * ARGV[3]: target authoritative quantity
 *
 * When no active claims exist the buckets are replaced with an even split of
 * the target. When claims are active, the difference between the target minus
 * active claims and the current bucket total is applied as a delta so claimed
 * units are never overwritten.
 */
const SET_STOCK_LUA = `
local n = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local newQty = tonumber(ARGV[3])
if newQty < 0 then newQty = 0 end
local stateKey = KEYS[n + 1]
local activeKey = KEYS[n + 2]
local active = redis.call('HGETALL', activeKey)
local activeCount = 0
local activeTotal = 0
for j = 1, #active, 2 do
  local claimKey = active[j]
  local qty = tonumber(active[j + 1]) or 0
  if redis.call('EXISTS', claimKey) == 1 then
    activeCount = activeCount + 1
    activeTotal = activeTotal + qty
  else
    redis.call('HDEL', activeKey, claimKey)
  end
end
redis.call('SET', stateKey, 'REBALANCING', 'EX', ttl)
if activeCount == 0 then
  local base = math.floor(newQty / n)
  local rem = newQty - base * n
  for i = 1, n do
    local qty = base + (rem > 0 and 1 or 0)
    if rem > 0 then rem = rem - 1 end
    redis.call('SET', KEYS[i], tostring(qty), 'EX', ttl)
  end
  redis.call('DEL', activeKey)
  redis.call('SET', stateKey, 'READY', 'EX', ttl)
  return newQty
end
local existingTotal = 0
local missing = {}
for i = 1, n do
  local v = redis.call('GET', KEYS[i])
  if v then
    existingTotal = existingTotal + tonumber(v)
  else
    missing[#missing + 1] = i
  end
end
local target = newQty - activeTotal
if target < 0 then target = 0 end
local delta = target - existingTotal
if #missing > 0 then
  if delta > 0 then
    local m = #missing
    local remaining = delta
    for idx = 1, m do
      local i = missing[idx]
      local left = m - idx + 1
      local share = math.floor(remaining / left)
      remaining = remaining - share
      redis.call('SET', KEYS[i], tostring(share), 'EX', ttl)
    end
  else
    for idx = 1, #missing do
      redis.call('SET', KEYS[missing[idx]], '0', 'EX', ttl)
    end
  end
elseif delta > 0 then
  local base = math.floor(delta / n)
  local rem = delta - base * n
  for i = 1, n do
    local add = base + (rem > 0 and 1 or 0)
    if rem > 0 then rem = rem - 1 end
    if add > 0 then redis.call('INCRBY', KEYS[i], add) end
  end
elseif delta < 0 then
  local need = -delta
  for i = 1, n do
    if need <= 0 then break end
    local current = tonumber(redis.call('GET', KEYS[i]) or '0')
    local take = current
    if take > need then take = need end
    if take > 0 then
      redis.call('DECRBY', KEYS[i], take)
      need = need - take
    end
  end
end
for i = 1, n do
  redis.call('EXPIRE', KEYS[i], ttl)
end
redis.call('SET', stateKey, 'READY', 'EX', ttl)
return target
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
   * stock:claim:{tenant_id:warehouse_id}:productId:variantId:referenceId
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

  /** Companion key storing the immutable operation fingerprint for a claim. */
  public getClaimFingerprintKey(claimKey: string): string {
    return `${claimKey}:fp`;
  }

  /** Companion key storing per-bucket allocation for a bucketed claim. */
  public getClaimAllocationKey(claimKey: string): string {
    return `${claimKey}:alloc`;
  }

  /** Bucket lifecycle state key (UNINITIALIZED/INITIALIZING/READY/REBALANCING/DEGRADED). */
  public getBucketStateKey(key: GatekeeperItemKey): string {
    const tag = this.getClusterHashTag(key.warehouseId, key.tenantId);
    return `stock:bucketstate:${tag}:${key.productId}:${key.variantId}`;
  }

  /** Hash of active in-flight claims (field = claim key, value = claimed quantity). */
  public getActiveClaimsKey(key: GatekeeperItemKey): string {
    const tag = this.getClusterHashTag(key.warehouseId, key.tenantId);
    return `stock:claims:${tag}:${key.productId}:${key.variantId}`;
  }

  /**
   * Mutex lock key for cold cache warming:
   * stock:lock:{tenant_id:warehouse_id}:productId:variantId
   */
  public getLockKey(key: GatekeeperItemKey): string {
    const tag = this.getClusterHashTag(key.warehouseId, key.tenantId);
    return `stock:lock:${tag}:${key.productId}:${key.variantId}`;
  }

  /** Default reservation claim TTL in seconds (env INVENTORY_CLAIM_TTL_SECONDS, default 900). */
  public getDefaultClaimTtlSeconds(): number {
    const raw = Number(
      process.env.INVENTORY_CLAIM_TTL_SECONDS ?? DEFAULT_CLAIM_TTL_SECONDS,
    );
    if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_CLAIM_TTL_SECONDS;
    return Math.min(Math.floor(raw), MAX_CLAIM_TTL_SECONDS);
  }

  /**
   * Resolves the claim TTL from the reservation's expiry so a claim never
   * expires while the reservation is still expected to be processed.
   */
  public resolveClaimTtlSeconds(expiresAt?: Date | string): number {
    if (!expiresAt) return this.getDefaultClaimTtlSeconds();
    const expiry =
      expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(expiresAt);
    if (!Number.isFinite(expiry)) return this.getDefaultClaimTtlSeconds();
    const graceRaw = Number(process.env.INVENTORY_CLAIM_TTL_GRACE_SECONDS ?? 300);
    const grace = Number.isFinite(graceRaw) && graceRaw >= 0 ? graceRaw : 300;
    const remaining = Math.ceil((expiry - Date.now()) / 1000);
    return Math.min(
      Math.max(60, remaining + grace),
      MAX_CLAIM_TTL_SECONDS,
    );
  }

  /**
   * Immutable operation fingerprint bound to a claim. Repeated references with
   * identical business attributes match; any attribute change conflicts.
   */
  private computeClaimFingerprint(params: {
    itemKey: GatekeeperItemKey;
    referenceId: string;
    quantity: number;
    referenceType?: string | null;
    userId?: string | null;
  }): string {
    const canonical = JSON.stringify({
      tenantId: params.itemKey.tenantId ?? DEFAULT_TENANT_ID,
      warehouseId: params.itemKey.warehouseId,
      productId: params.itemKey.productId,
      variantId: params.itemKey.variantId,
      referenceId: params.referenceId,
      referenceType: params.referenceType ?? null,
      quantity: params.quantity,
      userId: params.userId ?? null,
    });
    return createHash("sha256").update(canonical).digest("hex");
  }

  /**
   * Reads the configured number of stock sub-buckets from the environment.
   * Defaults to 1 (single-key mode) so bucketed mode is strictly opt-in.
   */
  private getConfiguredBucketCount(): number {
    const raw = Number(process.env.INVENTORY_BUCKET_COUNT ?? 1);
    return Number.isFinite(raw) && raw > 1 ? Math.floor(raw) : 1;
  }

  /**
   * Pre-checks stock availability in Redis using an atomic Lua script.
   * If stock is insufficient, fast-rejects in <1ms without touching PostgreSQL.
   * If stock is available, decrements the counter and registers a claim token
   * bound to an immutable operation fingerprint.
   * If cold cache (key missing), lazily warms up ground truth from PostgreSQL with a distributed mutex.
   */
  async precheckAndClaim(params: {
    itemKey: GatekeeperItemKey;
    quantity: number;
    referenceId: string;
    referenceType?: string;
    userId?: string | null;
    claimTtlSeconds?: number;
    bucketCount?: number;
  }): Promise<PrecheckResult> {
    const {
      bucketCount: requestedBucketCount,
      itemKey,
      quantity,
      referenceId,
      referenceType,
      userId,
      claimTtlSeconds = this.getDefaultClaimTtlSeconds(),
    } = params;
    const fingerprint = this.computeClaimFingerprint({
      itemKey,
      referenceId,
      quantity,
      referenceType,
      userId,
    });
    const bucketCount = requestedBucketCount ?? this.getConfiguredBucketCount();

    // Physically sharded mode: when REDIS_STOCK_SHARD_URLS is configured each
    // shard owns an independent quota and claims are coordinated across shards.
    const quotaAllocator = getQuotaStockAllocator();
    if (quotaAllocator) {
      const quotaResult = await quotaAllocator.precheckAndClaim({
        itemKey,
        quantity,
        referenceId,
        fingerprint,
        ttlSeconds: Math.min(claimTtlSeconds, MAX_CLAIM_TTL_SECONDS),
      });
      if (quotaResult.success) {
        inventoryMetrics.gatekeeperClaimsTotal.inc();
      } else if (quotaResult.reason === "INSUFFICIENT_STOCK") {
        inventoryMetrics.gatekeeperFastRejectsTotal.inc();
      }
      return quotaResult;
    }

    if (bucketCount > 1) {
      return this.claimAcrossBuckets({
        itemKey,
        quantity,
        referenceId,
        claimTtlSeconds: Math.min(claimTtlSeconds, MAX_CLAIM_TTL_SECONDS),
        bucketCount,
        fingerprint,
      });
    }

    return this.precheckAndClaimSingleKey({
      itemKey,
      quantity,
      referenceId,
      claimTtlSeconds: Math.min(claimTtlSeconds, MAX_CLAIM_TTL_SECONDS),
      fingerprint,
    });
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
    fingerprint: string;
  }): Promise<PrecheckResult> {
    const {
      itemKey,
      quantity,
      referenceId,
      claimTtlSeconds,
      bucketCount,
      fingerprint,
    } = params;
    const bucketKeys = Array.from({ length: bucketCount }, (_, index) =>
      this.getStockKey({ ...itemKey, bucketIndex: index }),
    );
    const claimKey = this.getClaimKey(referenceId, itemKey);
    const allocKey = this.getClaimAllocationKey(claimKey);
    const fpKey = this.getClaimFingerprintKey(claimKey);
    const activeKey = this.getActiveClaimsKey(itemKey);

    assertClusterSlotAlignment(
      [...bucketKeys, claimKey, allocKey, fpKey, activeKey],
      {
        requireStructuralTag: true,
        tagPattern: TENANT_WAREHOUSE_TAG_PATTERN,
      },
    );

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const rawResult = (await evalTenantWarehouseSafe(
          redis.client,
          RESERVE_BUCKETS_LUA,
          bucketKeys.length + 4,
          ...bucketKeys,
          claimKey,
          allocKey,
          fpKey,
          activeKey,
          String(quantity),
          String(claimTtlSeconds),
          String(bucketCount),
          fingerprint,
        )) as [number, number];

        const [code, value] = rawResult;

        if (code === 1) {
          inventoryMetrics.gatekeeperClaimsTotal.inc();
          return {
            success: true,
            remainingQuantity: value,
            alreadyClaimed: false,
          };
        }

        // Duplicate referenceId with identical fingerprint: do not decrement again.
        if (code === 2) {
          return {
            success: true,
            remainingQuantity: value,
            alreadyClaimed: true,
          };
        }

        // Duplicate referenceId with different business attributes.
        if (code === 3) {
          logger.warn(
            "Redis Gatekeeper rejected reservation conflict for reused referenceId",
            {
              itemKey,
              referenceId,
              requested: quantity,
            },
          );
          return {
            success: false,
            reason: "RESERVATION_CONFLICT",
            message:
              "Reservation referenceId was already used with different quantity or attributes",
          };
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

        // Cold cache or partial buckets: repair/initialize all buckets atomically.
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
        return { success: true, remainingQuantity: 0, alreadyClaimed: false };
      }
    }

    return { success: true, remainingQuantity: 0, alreadyClaimed: false };
  }

  /**
   * Core atomic Lua execution against a single stock key.
   */
  private async precheckAndClaimSingleKey(params: {
    itemKey: GatekeeperItemKey;
    quantity: number;
    referenceId: string;
    claimTtlSeconds: number;
    fingerprint: string;
  }): Promise<PrecheckResult> {
    const { itemKey, quantity, referenceId, claimTtlSeconds, fingerprint } =
      params;
    const stockKey = this.getStockKey(itemKey);
    const claimKey = this.getClaimKey(referenceId, itemKey);
    const fpKey = this.getClaimFingerprintKey(claimKey);
    const activeKey = this.getActiveClaimsKey(itemKey);

    // Enforce pre-execution cross-slot validation: guaranteed CRC16 slot alignment & {tenant:wh} tag enforcement
    assertClusterSlotAlignment([stockKey, claimKey, fpKey, activeKey], {
      requireStructuralTag: true,
      tagPattern: TENANT_WAREHOUSE_TAG_PATTERN,
    });

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const rawResult = (await evalTenantWarehouseSafe(
          redis.client,
          RESERVE_LUA,
          4,
          stockKey,
          claimKey,
          fpKey,
          activeKey,
          String(quantity),
          String(claimTtlSeconds),
          fingerprint,
        )) as [number, number];

        const [code, value] = rawResult;

        if (code === 1) {
          // Success: counter decremented, claim registered
          inventoryMetrics.gatekeeperClaimsTotal.inc();
          return {
            success: true,
            remainingQuantity: value,
            alreadyClaimed: false,
          };
        }

        // Duplicate referenceId with identical fingerprint: do not decrement again.
        if (code === 2) {
          return {
            success: true,
            remainingQuantity: value,
            alreadyClaimed: true,
          };
        }

        // Duplicate referenceId with different business attributes.
        if (code === 3) {
          logger.warn(
            "Redis Gatekeeper rejected reservation conflict for reused referenceId",
            {
              itemKey,
              referenceId,
              requested: quantity,
            },
          );
          return {
            success: false,
            reason: "RESERVATION_CONFLICT",
            message:
              "Reservation referenceId was already used with different quantity or attributes",
          };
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
        return { success: true, remainingQuantity: 0, alreadyClaimed: false };
      }
    }

    // Default fallback if warm-up retries were exhausted
    return { success: true, remainingQuantity: 0, alreadyClaimed: false };
  }

  /**
   * Initializes stock for a hot flash-sale SKU across N sub-buckets in Redis.
   * Atomic and lifecycle-guarded: refuses to overwrite buckets that still have
   * active in-flight claims unless `force` is explicitly set.
   */
  async initializeBucketedStock(params: {
    itemKey: GatekeeperItemKey;
    totalQuantity: number;
    bucketCount: number;
    ttlSeconds?: number;
    force?: boolean;
  }): Promise<BucketInitializationResult> {
    const {
      itemKey,
      totalQuantity,
      bucketCount,
      ttlSeconds = STOCK_TTL_SECONDS,
      force = false,
    } = params;
    const quotaAllocator = getQuotaStockAllocator();
    if (quotaAllocator) {
      await quotaAllocator.setStockCounter(itemKey, totalQuantity);
      await writeCentralizedStockCache(
        itemKey.productId,
        Math.max(0, Math.floor(totalQuantity)),
        itemKey.variantId,
      );
      return "INITIALIZED";
    }
    const normalizedTotal = Math.max(0, Math.floor(totalQuantity));
    const baseQtyPerBucket = Math.floor(normalizedTotal / bucketCount);
    let remainder = normalizedTotal % bucketCount;
    const bucketQuantities: string[] = [];
    const bucketKeys: string[] = [];

    for (let b = 0; b < bucketCount; b++) {
      const bucketQty = baseQtyPerBucket + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder--;
      bucketKeys.push(this.getStockKey({ ...itemKey, bucketIndex: b }));
      bucketQuantities.push(String(Math.max(0, bucketQty)));
    }

    const stateKey = this.getBucketStateKey(itemKey);
    const activeKey = this.getActiveClaimsKey(itemKey);

    assertClusterSlotAlignment([...bucketKeys, stateKey, activeKey], {
      requireStructuralTag: true,
      tagPattern: TENANT_WAREHOUSE_TAG_PATTERN,
    });

    const result = (await evalTenantWarehouseSafe(
      redis.client,
      INITIALIZE_BUCKETS_LUA,
      bucketCount + 2,
      ...bucketKeys,
      stateKey,
      activeKey,
      String(bucketCount),
      String(ttlSeconds),
      force ? "1" : "0",
      ...bucketQuantities,
    )) as number;

    if (result === 3) {
      logger.warn(
        "Deferred bucketed stock initialization: active claims exist for SKU",
        {
          productId: itemKey.productId,
          variantId: itemKey.variantId,
          bucketCount,
          totalQuantity: normalizedTotal,
        },
      );
      return "DEFERRED_ACTIVE_CLAIMS";
    }

    if (result === 2) {
      return "ALREADY_READY";
    }

    logger.info(`Initialized bucketed stock across ${bucketCount} partitions`, {
      productId: itemKey.productId,
      variantId: itemKey.variantId,
      totalQuantity: normalizedTotal,
      bucketCount,
    });
    return "INITIALIZED";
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
            STOCK_TTL_SECONDS,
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
   * Lazily loads ground-truth stock from PostgreSQL and repairs any missing
   * buckets atomically while preserving existing bucket balances and active
   * in-flight claims. Never treats a partially initialized bucket set as READY.
   */
  private async warmUpBucketsFromDatabase(
    key: GatekeeperItemKey,
    bucketCount: number,
  ): Promise<boolean> {
    const lockKey = this.getLockKey(key);
    const bucketKeys = Array.from({ length: bucketCount }, (_, index) =>
      this.getStockKey({ ...key, bucketIndex: index }),
    );
    const stateKey = this.getBucketStateKey(key);
    const activeKey = this.getActiveClaimsKey(key);

    try {
      const acquired = await redis.client.set(lockKey, "1", "PX", 2000, "NX");
      if (acquired === "OK") {
        try {
          // Fast path: fully initialized and READY requires no DB read.
          const state = await redis.client.get(stateKey);
          if (state === "READY") {
            const existingBuckets = await redis.client.mget(...bucketKeys);
            if (existingBuckets.every((value) => value !== null)) {
              return true;
            }
          }

          const item = await getInventoryItem(key);
          if (!item || item.status === "INACTIVE") {
            return false;
          }

          assertClusterSlotAlignment([...bucketKeys, stateKey, activeKey], {
            requireStructuralTag: true,
            tagPattern: TENANT_WAREHOUSE_TAG_PATTERN,
          });

          await evalTenantWarehouseSafe(
            redis.client,
            REPAIR_BUCKETS_LUA,
            bucketCount + 2,
            ...bucketKeys,
            stateKey,
            activeKey,
            String(bucketCount),
            String(STOCK_TTL_SECONDS),
            String(Math.max(0, item.availableQuantity)),
          );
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
   * Cleans up the claim token, fingerprint, bucket allocation and active-claim
   * tracking record.
   */
  async finalizeClaim(
    referenceId: string,
    tagOrKey?: GatekeeperItemKey | string,
  ): Promise<void> {
    const quotaAllocator = getQuotaStockAllocator();
    if (quotaAllocator && tagOrKey && typeof tagOrKey !== "string") {
      await quotaAllocator.finalizeClaim({ itemKey: tagOrKey, referenceId });
      return;
    }
    try {
      if (tagOrKey) {
        const claimKey = this.getClaimKey(referenceId, tagOrKey);
        const allocKey = this.getClaimAllocationKey(claimKey);
        const fpKey = this.getClaimFingerprintKey(claimKey);
        await redis.client.del(claimKey, allocKey, fpKey);
        if (typeof tagOrKey !== "string") {
          const activeKey = this.getActiveClaimsKey(tagOrKey);
          await redis.client.hdel(activeKey, claimKey);
        }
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
    const quotaAllocator = getQuotaStockAllocator();
    if (quotaAllocator) {
      await quotaAllocator.rollbackClaim({ itemKey, referenceId });
      inventoryMetrics.gatekeeperRollbacksTotal.inc();
      return;
    }
    const stockKey = this.getStockKey(itemKey);
    const claimKey = this.getClaimKey(referenceId, itemKey);
    const allocKey = this.getClaimAllocationKey(claimKey);
    const fpKey = this.getClaimFingerprintKey(claimKey);
    const activeKey = this.getActiveClaimsKey(itemKey);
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
        [claimKey, allocKey, fpKey, activeKey, stockKey, fallbackStockKey],
        {
          requireStructuralTag: true,
          tagPattern: TENANT_WAREHOUSE_TAG_PATTERN,
        },
      );
      inventoryMetrics.gatekeeperRollbacksTotal.inc();
      await evalTenantWarehouseSafe(
        redis.client,
        ROLLBACK_LUA,
        5,
        claimKey,
        allocKey,
        fpKey,
        activeKey,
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
    const quotaAllocator = getQuotaStockAllocator();
    if (quotaAllocator) {
      await quotaAllocator.incrementStockCounter(key, quantity);
      const total = await quotaAllocator.getTotalAvailable(key);
      await writeCentralizedStockCache(key.productId, total, key.variantId);
      return;
    }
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
   * Syncs the authoritative DB stock counter into Redis (e.g. after restock or
   * adjustment). Atomic and claim-safe: active in-flight claims are preserved
   * and only the delta against the database target is applied.
   */
  async setStockCounter(
    key: GatekeeperItemKey,
    quantity: number,
  ): Promise<void> {
    const quotaAllocator = getQuotaStockAllocator();
    if (quotaAllocator) {
      const normalized = Math.max(0, Math.floor(quantity));
      await quotaAllocator.setStockCounter(key, normalized);
      await writeCentralizedStockCache(
        key.productId,
        normalized,
        key.variantId,
      );
      return;
    }
    const bucketCount =
      typeof key.bucketIndex === "number" ? 1 : this.getConfiguredBucketCount();
    const bucketKeys =
      bucketCount > 1
        ? Array.from({ length: bucketCount }, (_, index) =>
            this.getStockKey({ ...key, bucketIndex: index }),
          )
        : [this.getStockKey(key)];
    const stateKey = this.getBucketStateKey(key);
    const activeKey = this.getActiveClaimsKey(key);
    const normalizedQuantity = Math.max(0, Math.floor(quantity));

    try {
      assertClusterSlotAlignment([...bucketKeys, stateKey, activeKey], {
        requireStructuralTag: true,
        tagPattern: TENANT_WAREHOUSE_TAG_PATTERN,
      });
      await evalTenantWarehouseSafe(
        redis.client,
        SET_STOCK_LUA,
        bucketCount + 2,
        ...bucketKeys,
        stateKey,
        activeKey,
        String(bucketCount),
        String(STOCK_TTL_SECONDS),
        String(normalizedQuantity),
      );
      await writeCentralizedStockCache(
        key.productId,
        normalizedQuantity,
        key.variantId,
      );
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
      await redis.client.del(this.getBucketStateKey(key));
    } catch (error) {
      logger.warn("Failed to invalidate Redis gatekeeper stock counter", {
        key,
        error,
      });
    }
  }
}

export const redisStockGatekeeper = new RedisStockGatekeeper();
