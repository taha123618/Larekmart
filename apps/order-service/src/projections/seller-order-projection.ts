/**
 * Seller-oriented order read projection.
 *
 * The authoritative `orders` collection is sharded on `{ userId: "hashed" }`,
 * so seller-facing reads would scatter-gather across every shard. We maintain
 * a per-(order, seller) projection sharded on `{ sellerId: "hashed" }` so seller
 * dashboards target a single shard.
 *
 * Design constraints:
 * - Projection writes are best-effort and never fail the authoritative write.
 *   A periodic/lazy repair path rebuilds projections from the authoritative
 *   collection when a seller query finds no projected rows.
 * - Reads fall back to the authoritative collection on projection error or
 *   empty results, preserving correctness during rollout/backfill.
 */
import {
  buildSellerOrderProjections,
  listSellerOrderProjections,
  upsertSellerOrderProjections,
  type SellerOrderProjectionOrder,
  type SellerProjectionSource,
} from "@repo/order-db";
import { createLogger } from "@repo/monitoring";

const logger = createLogger("order-service:seller-projection");

/** Projection reads/writes are enabled by default; opt out via env. */
export function isSellerOrderProjectionEnabled(): boolean {
  const raw = process.env.ORDER_SELLER_PROJECTION_ENABLED;
  if (raw === undefined || raw === "") return true;
  return raw !== "false" && raw !== "0";
}

function toProjectionSource(order: any): SellerProjectionSource | null {
  if (!order) return null;
  const orderId = order._id?.toString?.() ?? order._id;
  if (!orderId) return null;
  return {
    _id: String(orderId),
    userId: String(order.userId ?? ""),
    email: String(order.email ?? ""),
    amount: Number(order.amount ?? 0),
    taxAmount: order.taxAmount ?? 0,
    status: String(order.status ?? ""),
    paymentMethod: order.paymentMethod ?? "card",
    isCod: Boolean(order.isCod),
    sellerId: order.sellerId ?? null,
    vendorId: order.vendorId ?? null,
    carrier: order.carrier ?? "custom",
    trackingNumber: order.trackingNumber ?? null,
    shippingAddress: order.shippingAddress ?? null,
    products: Array.isArray(order.products)
      ? order.products.map((product: any) => ({
          name: String(product?.name ?? ""),
          quantity: Number(product?.quantity ?? 0),
          price: Number(product?.price ?? 0),
          sellerId: product?.sellerId ?? null,
        }))
      : [],
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

/**
 * Upserts projections for an order after an authoritative write. Swallows and
 * logs errors so projection lag never breaks checkout or saga transitions.
 */
export async function syncSellerOrderProjection(order: any): Promise<void> {
  if (!isSellerOrderProjectionEnabled() || !order) return;
  try {
    const source = toProjectionSource(order);
    if (!source) return;
    if (buildSellerOrderProjections(source).length === 0) return;
    await upsertSellerOrderProjections(source);
  } catch (error) {
    logger.warn(
      "Seller order projection sync failed; authoritative reads remain available",
      {
        orderId: order?._id?.toString?.() ?? String(order?._id ?? ""),
        error: String(error),
      },
    );
  }
}

/**
 * Reads seller orders from the projection with graceful fallback to the
 * authoritative query. When the projection is empty (e.g. legacy orders or a
 * fresh rollout), falls back and best-effort backfills projections.
 */
export async function readSellerOrdersWithProjection<T>(
  sellerId: string,
  limit: number,
  authoritativeFetch: () => Promise<T[]>,
): Promise<T[]> {
  const safeLimit = Math.min(Math.max(Math.floor(limit) || 50, 1), 100);
  let projectionAvailable = false;

  if (isSellerOrderProjectionEnabled()) {
    try {
      const projected: SellerOrderProjectionOrder[] =
        await listSellerOrderProjections(sellerId, safeLimit);
      if (projected.length > 0) {
        return projected as unknown as T[];
      }
      projectionAvailable = true;
    } catch (error) {
      logger.warn(
        "Seller order projection read failed; falling back to authoritative query",
        { sellerId, error: String(error) },
      );
    }
  }

  const authoritative = await authoritativeFetch();
  if (projectionAvailable) {
    // Lazy backfill: repair missing/empty projections from authoritative rows.
    await Promise.all(
      (authoritative ?? [])
        .slice(0, safeLimit)
        .map((order: any) => syncSellerOrderProjection(order)),
    );
  }
  return authoritative;
}
