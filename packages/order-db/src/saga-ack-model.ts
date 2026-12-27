import mongoose, { InferSchemaType, model } from "mongoose";
const { Schema } = mongoose;

export const SagaAckTypes = ["inventory", "tax"] as const;
export type SagaAckType = (typeof SagaAckTypes)[number];

/**
 * Durable inbox for early checkout saga confirmations (`inventory.stock.sold`,
 * `tax.calculation.completed`) that arrive before the MongoDB Order document is
 * persisted or during transient Redis outages.
 *
 * Redis remains a fast-path cache, while this MongoDB collection is the
 * authoritative durable record so confirmed financial/inventory events are
 * never silently dropped.
 */
const SagaEarlyAckSchema = new Schema(
  {
    refKey: { type: String, required: true },
    ackType: {
      type: String,
      enum: SagaAckTypes,
      required: true,
    },
    value: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, default: null },
    claimedBy: { type: String, default: null },
    claimExpiresAt: { type: Date, default: null },
    consumedAt: { type: Date, default: null },
    receivedAt: { type: Date, default: Date.now, required: true },
  },
  { timestamps: true },
);

// Unique compound index ensures idempotent upserts on duplicate Kafka deliveries
SagaEarlyAckSchema.index({ refKey: 1, ackType: 1 }, { unique: true });
// Fast lookup & lease-safe recovery of unconsumed early ACKs during order creation & reconciliation
SagaEarlyAckSchema.index({
  refKey: 1,
  ackType: 1,
  consumedAt: 1,
  claimExpiresAt: 1,
});
// Fast scan for expired/crashed claims and orphan early ACKs in reconciliation sweeper
SagaEarlyAckSchema.index({ consumedAt: 1, claimExpiresAt: 1, receivedAt: 1 });
// Automatic TTL cleanup after 7 days (well beyond the 60s checkout saga window)
SagaEarlyAckSchema.index(
  { receivedAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 7 },
);

export type SagaEarlyAckSchemaType = InferSchemaType<typeof SagaEarlyAckSchema>;

export const SagaEarlyAck = model<SagaEarlyAckSchemaType>(
  "SagaEarlyAck",
  SagaEarlyAckSchema,
);
