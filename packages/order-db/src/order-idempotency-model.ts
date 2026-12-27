import mongoose, { InferSchemaType, model } from "mongoose";
const { Schema } = mongoose;

/**
 * Unsharded idempotency claim collection for durable uniqueness guarantees.
 *
 * Why a dedicated collection:
 * `orders` is horizontally sharded on `{ userId: "hashed" }`. MongoDB forbids
 * unique secondary indexes on collections with a hashed shard key. Storing the
 * atomic uniqueness guard in an unsharded collection keyed by deterministic
 * `_id` preserves both horizontal order sharding AND strict race-safe
 * deduplication across shards.
 *
 * Two kinds of records share this collection:
 * - `payment_session`: `_id = paymentSessionId` (Stripe webhook order dedupe).
 * - `http_mutation`:  `_id = "http:<userId>:<Idempotency-Key>"` (durable
 *   HTTP mutation idempotency, scoped per user so keys cannot collide).
 *
 * Keeping the uniqueness guard out of the sharded `orders` collection is the
 * shard-compatible strategy: uniqueness is enforced on a single `_id` in an
 * unsharded collection, which works regardless of how `orders` is partitioned.
 */
const OrderIdempotencySchema = new Schema(
  {
    _id: { type: String, required: true },
    orderId: { type: String, required: true },
    userId: { type: String, required: true },
    kind: {
      type: String,
      enum: ["payment_session", "http_mutation"],
      default: "payment_session",
      required: true,
    },
    status: {
      type: String,
      enum: ["IN_PROGRESS", "COMPLETED"],
      default: "COMPLETED",
    },
    /** Per-attempt fencing token proving ownership of an IN_PROGRESS record. */
    claimId: { type: String, default: null },
    /** SHA-256 hash of the HTTP request payload bound to this key. */
    requestHash: { type: String, default: null },
    /** Cached HTTP response for durable replay. */
    response: {
      type: new Schema(
        {
          statusCode: { type: Number, required: true },
          body: { type: Schema.Types.Mixed, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    completedAt: { type: Date, default: null },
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
