/**
 * Read-through cache for the catalog read endpoints.
 *
 * Product and category writes are infrequent and always flow through this
 * service, so these entries use **namespace versioning** rather than TTL-only
 * expiry: every mutation bumps one counter and all previously cached keys become
 * unreachable at once. There is nothing to enumerate or delete, and a stale
 * entry can never outlive a write.
 *
 * Cached values round-trip through JSON, so `Date` fields come back as ISO
 * strings. That is exactly what Express serialises over HTTP anyway, so the
 * response body is unchanged whether the value came from Redis or PostgreSQL.
 *
 * Every call is best-effort: `cacheRead` reports an unreachable Redis instead of
 * throwing, so callers always fall through to Prisma. Outcomes are classified by
 * `@repo/monitoring`'s `cacheMetrics.record` — hits, misses, and **Redis errors
 * counted separately** (`cache_type` labels `products`, `product`, `categories`)
 * — and surface at `GET /metrics` as `cache_hits_total`, `cache_misses_total`,
 * and `cache_errors_total`.
 */
import {
  BloomFilter,
  asRedisEventSource,
  bumpNamespaceVersion,
  cacheRead,
  cacheSet,
  getNamespaceVersion,
} from "@repo/redis";
import type { Category, Product } from "@repo/product-db";
import { redis } from "../utils/redis.js";
import { cacheMetrics } from "../observability/metrics.js";

/** In-memory fallback for the namespace version when Redis is unavailable. */
const namespaceVersionFallback = { value: 1 };

const NAMESPACE_VERSION_KEY = redis.keys.simple("namespace_version");

/**
 * In-memory Bloom filter protecting single-product lookups against repeated
 * negative queries (zero false negatives).
 */
export const productBloom = new BloomFilter({
  expectedItems: 250_000,
  falsePositiveRate: 0.01,
});
let bloomWarmed = false;

/** Marks the product Bloom filter as warmed (or resets the warmed state). */
export function markProductBloomWarmed(warmed: boolean = true): void {
  bloomWarmed = warmed;
}

/** Redis Pub/Sub channel fanning out newly created product IDs to all pods. */
export const PRODUCT_BLOOM_SYNC_CHANNEL = "product:v1:bloom:sync";

let bloomSubClient: ReturnType<typeof redis.client.duplicate> | null = null;

/**
 * Starts the Redis Pub/Sub subscriber that keeps this pod's local Bloom filter
 * synchronized with product creations performed on sibling pods (eliminating
 * cross-pod false-negative 404s).
 */
export async function startProductBloomSync(): Promise<void> {
  if (bloomSubClient) return;
  try {
    const sub = redis.client.duplicate();
    const subEvents = asRedisEventSource(sub);
    subEvents.on("error", () => {
      // Non-fatal: Bloom filter degrades gracefully if Redis Pub/Sub disconnects
    });
    subEvents.on("message", (channel: string, message: string) => {
      if (channel === PRODUCT_BLOOM_SYNC_CHANNEL && message) {
        productBloom.add(message.trim());
      }
    });
    await sub.subscribe(PRODUCT_BLOOM_SYNC_CHANNEL);
    bloomSubClient = sub;
  } catch {
    // Best-effort startup when Redis is unavailable
  }
}

/** Gracefully closes the Bloom sync Redis Pub/Sub subscriber. */
export async function stopProductBloomSync(): Promise<void> {
  if (!bloomSubClient) return;
  const sub = bloomSubClient;
  bloomSubClient = null;
  try {
    await sub.unsubscribe(PRODUCT_BLOOM_SYNC_CHANNEL);
    await sub.quit();
  } catch {
    sub.disconnect();
  }
}

/** Registers a known product ID locally and broadcasts it to sibling pods. */
export function registerKnownProductId(
  id: number | string,
  options?: { broadcast?: boolean },
): void {
  const key = String(id).trim();
  if (key) {
    productBloom.add(key);
    if (options?.broadcast !== false) {
      void redis.client
        .publish(PRODUCT_BLOOM_SYNC_CHANNEL, key)
        .catch(() => {});
    }
  }
}

/**
 * Returns `false` only when the Bloom filter is warmed and definitively knows
 * `id` does not exist; otherwise returns `true` so callers fall through.
 */
export function mightProductIdExist(id: number | string): boolean {
  if (!bloomWarmed) return true;
  return productBloom.mightContain(String(id).trim());
}

/** Parses a positive integer env value, falling back when unset or invalid. */
function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const PRODUCT_TTL_SECONDS = positiveInt(
  process.env.PRODUCT_CACHE_TTL_SECONDS,
  300,
);
const CATEGORY_TTL_SECONDS = positiveInt(
  process.env.CATEGORY_CACHE_TTL_SECONDS,
  300,
);

/** The list-endpoint query params that affect the response body. */
export interface ProductListQuery {
  sort?: string;
  category?: string;
  search?: string;
  limit?: string;
  sellerId?: string;
}

/** Reads the current cache namespace version from Redis (or memory). */
async function getCacheVersion(): Promise<number> {
  return getNamespaceVersion(
    redis.client,
    NAMESPACE_VERSION_KEY,
    namespaceVersionFallback,
  );
}

/**
 * Normalises list params into a stable cache-key fragment so equivalent
 * requests (`?sort=asc` vs `?sort=ASC&`) share one entry.
 */
function normalizeListQuery(query: ProductListQuery): string {
  return [
    query.sort ?? "default",
    query.category ?? "",
    query.search ?? "",
    query.limit ?? "all",
    query.sellerId ?? "",
  ]
    .map((part) => part.trim().toLowerCase())
    .join("|");
}

/** Returns the cached product list for `query`, or `null` on miss/error. */
export async function getCachedProducts(
  query: ProductListQuery,
): Promise<Product[] | null> {
  const version = await getCacheVersion();
  return cacheMetrics.record(
    await cacheRead<Product[]>(
      redis.client,
      redis.keys.namespace(
        `v${version}`,
        "products",
        normalizeListQuery(query),
      ),
    ),
    "products",
  );
}

/** Caches the product list for `query`. */
export async function setCachedProducts(
  query: ProductListQuery,
  products: Product[],
): Promise<void> {
  const version = await getCacheVersion();
  await cacheSet(
    redis.client,
    redis.keys.namespace(`v${version}`, "products", normalizeListQuery(query)),
    products,
    PRODUCT_TTL_SECONDS,
  );
}

/** Returns the cached product for `id`, or `null` on miss/error. */
export async function getCachedProduct(id: number): Promise<Product | null> {
  const version = await getCacheVersion();
  return cacheMetrics.record(
    await cacheRead<Product>(
      redis.client,
      redis.keys.namespace(`v${version}`, "product", id),
    ),
    "product",
  );
}

/** Caches a single product. */
export async function setCachedProduct(
  id: number,
  product: Product,
): Promise<void> {
  const version = await getCacheVersion();
  await cacheSet(
    redis.client,
    redis.keys.namespace(`v${version}`, "product", id),
    product,
    PRODUCT_TTL_SECONDS,
  );
}

/** Returns the cached category list, or `null` on miss/error. */
export async function getCachedCategories(): Promise<Category[] | null> {
  const version = await getCacheVersion();
  return cacheMetrics.record(
    await cacheRead<Category[]>(
      redis.client,
      redis.keys.namespace(`v${version}`, "categories"),
    ),
    "categories",
  );
}

/** Caches the category list. */
export async function setCachedCategories(
  categories: Category[],
): Promise<void> {
  const version = await getCacheVersion();
  await cacheSet(
    redis.client,
    redis.keys.namespace(`v${version}`, "categories"),
    categories,
    CATEGORY_TTL_SECONDS,
  );
}

/**
 * Invalidates every cached catalog entry by bumping the namespace version.
 *
 * Call this after any product or category mutation. It never throws — if Redis
 * is down the in-memory fallback still advances, so a subsequent recovery does
 * not resurrect pre-mutation entries.
 *
 * @returns The new namespace version.
 */
export async function invalidateCatalogCache(): Promise<number> {
  return bumpNamespaceVersion(
    redis.client,
    NAMESPACE_VERSION_KEY,
    namespaceVersionFallback,
  );
}
