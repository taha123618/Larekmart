import { Schema, model, type InferSchemaType } from "mongoose";

/**
 * Seller-oriented order read model.
 *
 * The authoritative `orders` collection is sharded on `{ userId: "hashed" }`
 * so customer reads are single-shard targeted. A seller query against the
 * authoritative collection would otherwise scatter-gather across every shard.
 * This projection stores one document per `(order, seller)` pair, sharded by
 * `{ sellerId: "hashed" }`, so seller dashboards read only the shard owning the
 * seller.
 */
const SellerOrderProjectionSchema = new Schema(
  {
    projectionId: { type: String, required: true, unique: true },
    orderId: { type: String, required: true, index: true },
    sellerId: { type: String, required: true },
    userId: { type: String, required: true },
    email: { type: String, required: true },
    amount: { type: Number, required: true },
    sellerSubtotal: { type: Number, required: true, default: 0 },
    taxAmount: { type: Number, default: 0 },
    status: { type: String, required: true },
    paymentMethod: { type: String, default: "card" },
    isCod: { type: Boolean, default: false },
    vendorId: { type: String, default: null },
    carrier: { type: String, default: "custom" },
    trackingNumber: { type: String, default: null },
    shippingAddress: { type: Schema.Types.Mixed, default: null },
    products: {
      type: [
        {
          name: { type: String, required: true },
          quantity: { type: Number, required: true },
          price: { type: Number, required: true },
          sellerId: { type: String, default: null },
        },
      ],
      required: true,
    },
    orderCreatedAt: { type: Date, required: true },
    orderUpdatedAt: { type: Date, required: true },
  },
  { timestamps: true, collection: "seller_order_projections" },
);

SellerOrderProjectionSchema.index({ sellerId: "hashed" });
SellerOrderProjectionSchema.index({ sellerId: 1, orderCreatedAt: -1 });
SellerOrderProjectionSchema.index({ updatedAt: 1 });

export type SellerOrderProjectionSchemaType = InferSchemaType<
  typeof SellerOrderProjectionSchema
>;

export const SellerOrderProjection = model<SellerOrderProjectionSchemaType>(
  "SellerOrderProjection",
  SellerOrderProjectionSchema,
);

export interface SellerProjectionProduct {
  name: string;
  quantity: number;
  price: number;
  sellerId?: string | null;
}

export interface SellerProjectionSource {
  _id?: { toString(): string } | string;
  userId: string;
  email: string;
  amount: number;
  taxAmount?: number | null;
  status: string;
  paymentMethod?: string | null;
  isCod?: boolean | null;
  sellerId?: string | null;
  vendorId?: string | null;
  carrier?: string | null;
  trackingNumber?: string | null;
  shippingAddress?: unknown;
  products: SellerProjectionProduct[];
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
}

export interface SellerOrderProjectionInput {
  projectionId: string;
  orderId: string;
  sellerId: string;
  userId: string;
  email: string;
  amount: number;
  sellerSubtotal: number;
  taxAmount: number;
  status: string;
  paymentMethod: string;
  isCod: boolean;
  vendorId: string | null;
  carrier: string;
  trackingNumber: string | null;
  shippingAddress: unknown;
  products: SellerProjectionProduct[];
  orderCreatedAt: Date;
  orderUpdatedAt: Date;
}

export interface SellerOrderProjectionOrder {
  _id: string;
  userId: string;
  email: string;
  amount: number;
  sellerSubtotal: number;
  taxAmount: number;
  status: string;
  paymentMethod: string;
  isCod: boolean;
  sellerId: string;
  vendorId: string | null;
  carrier: string;
  trackingNumber: string | null;
  shippingAddress: unknown;
  products: SellerProjectionProduct[];
  createdAt: Date;
  updatedAt: Date;
}

function resolveOrderId(order: SellerProjectionSource): string {
  if (typeof order._id === "string") return order._id;
  if (order._id && typeof order._id.toString === "function") {
    return order._id.toString();
  }
  return `${order.userId}:${order.createdAt ?? ""}:${order.amount}`;
}

function toDate(value: Date | string | null | undefined, fallback: Date): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return fallback;
}

/**
 * Pure projection builder: produces one read model per seller referenced by
 * the order (top-level `sellerId` and/or line-item `products[].sellerId`).
 */
export function buildSellerOrderProjections(
  order: SellerProjectionSource,
): SellerOrderProjectionInput[] {
  const orderId = resolveOrderId(order);
  const now = new Date();
  const orderCreatedAt = toDate(order.createdAt, now);
  const orderUpdatedAt = toDate(order.updatedAt, orderCreatedAt);
  const products = Array.isArray(order.products) ? order.products : [];

  const sellerIds = new Set<string>();
  if (order.sellerId) sellerIds.add(order.sellerId);
  for (const product of products) {
    if (product.sellerId) sellerIds.add(product.sellerId);
  }

  return [...sellerIds].map((sellerId) => {
    const sellerProducts = products.filter((product) => {
      if (product.sellerId) return product.sellerId === sellerId;
      return order.sellerId === sellerId;
    });
    const sellerSubtotal = sellerProducts.reduce(
      (sum, product) => sum + product.quantity * product.price,
      0,
    );
    return {
      projectionId: `${orderId}:${sellerId}`,
      orderId,
      sellerId,
      userId: order.userId,
      email: order.email,
      amount: order.amount,
      sellerSubtotal,
      taxAmount: order.taxAmount ?? 0,
      status: order.status,
      paymentMethod: order.paymentMethod ?? "card",
      isCod: Boolean(order.isCod),
      vendorId: order.vendorId ?? null,
      carrier: order.carrier ?? "custom",
      trackingNumber: order.trackingNumber ?? null,
      shippingAddress: order.shippingAddress ?? null,
      products: sellerProducts,
      orderCreatedAt,
      orderUpdatedAt,
    };
  });
}

export async function upsertSellerOrderProjections(
  order: SellerProjectionSource,
): Promise<number> {
  const projections = buildSellerOrderProjections(order);
  if (projections.length === 0) return 0;

  await SellerOrderProjection.bulkWrite(
    projections.map((projection) => ({
      updateOne: {
        filter: { projectionId: projection.projectionId },
        update: { $set: projection as any },
        upsert: true,
      },
    })),
    { ordered: false },
  );
  return projections.length;
}

export function toSellerOrderFromProjection(
  projection: SellerOrderProjectionInput | Record<string, any>,
): SellerOrderProjectionOrder {
  const p = projection as Record<string, any>;
  return {
    _id: String(p.orderId),
    userId: p.userId,
    email: p.email,
    amount: p.amount,
    sellerSubtotal: p.sellerSubtotal ?? 0,
    taxAmount: p.taxAmount ?? 0,
    status: p.status,
    paymentMethod: p.paymentMethod ?? "card",
    isCod: Boolean(p.isCod),
    sellerId: p.sellerId,
    vendorId: p.vendorId ?? null,
    carrier: p.carrier ?? "custom",
    trackingNumber: p.trackingNumber ?? null,
    shippingAddress: p.shippingAddress ?? null,
    products: p.products ?? [],
    createdAt: p.orderCreatedAt ?? p.createdAt,
    updatedAt: p.orderUpdatedAt ?? p.updatedAt,
  };
}

export async function listSellerOrderProjections(
  sellerId: string,
  limit: number,
): Promise<SellerOrderProjectionOrder[]> {
  const safeLimit = Math.min(Math.max(Math.floor(limit) || 50, 1), 100);
  const projections = await SellerOrderProjection.find({ sellerId })
    .sort({ orderCreatedAt: -1 })
    .limit(safeLimit)
    .lean();
  return projections.map((projection) =>
    toSellerOrderFromProjection(projection as Record<string, any>),
  );
}
