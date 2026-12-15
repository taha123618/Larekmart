import mongoose, { InferSchemaType, model } from "mongoose";
const { Schema } = mongoose;

/**
 * Unsharded idempotency claim collection for Stripe `paymentSessionId`.
 *
 * Why a dedicated collection:
 * `orders` is horizontally sharded on `{ userId: "hashed" }`. MongoDB forbids
 * unique secondary indexes on collections with a hashed shard key. Storing the
 * atomic uniqueness guard in an unsharded collection keyed by `_id = paymentSessionId`
 * preserves both horizontal order sharding AND strict race-safe deduplication.
 */
const OrderIdempotencySchema = new Schema(
  {
    _id: { type: String, required: true },
    orderId: { type: String, required: true },
    userId: { type: String, required: true },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { _id: false, versionKey: false },
);

// Automatically expire historical claims after 30 days (far past Stripe webhook retry windows)
OrderIdempotencySchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 30 },
);

export type OrderIdempotencySchemaType = InferSchemaType<
  typeof OrderIdempotencySchema
>;

export const OrderIdempotency = model<OrderIdempotencySchemaType>(
  "OrderIdempotency",
  OrderIdempotencySchema,
);
