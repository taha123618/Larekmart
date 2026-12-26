import { createKafkaClient } from "./client";

export const ALL_LAREKMART_TOPICS = [
  // Products & Categories
  "product.created",
  "product.updated",
  "product.deleted",
  "category.created",
  "category.updated",
  "category.deleted",

  // Orders
  "order.created",
  "order.confirmed",
  "order.completed",
  "order.cancelled",
  "order.updated",
  "order-successful",

  // Payments
  "payment.successful",
  "payment.successful.unattested",
  "payment.failed",
  "payment-successful",
  "payment.refund.requested",
  "payment.refund.completed",

  // Behavioral & Recommendations
  "product.viewed",
  "product.searched",
  "product.added_to_cart",
  "product.removed_from_cart",
  "wishlist.product_added",
  "recommendation.interaction",
  "review.created",
  "review.updated",
  "review.deleted",
  "review.approved",
  "review.rejected",
  "review.reported",
  "product.rating-summary.updated",

  // Cart Events
  "cart.created",
  "cart.updated",
  "cart.item_added",
  "cart.item_updated",
  "cart.item_removed",
  "cart.merged",
  "cart.coupon_added",
  "cart.coupon_removed",
  "cart.expired",
  "cart.cleared",

  // Wishlist Events
  "wishlist.created",
  "wishlist.updated",
  "wishlist.deleted",
  "wishlist.item.added",
  "wishlist.item_added",
  "wishlist.item.removed",
  "wishlist.item_removed",
  "wishlist.item.moved",
  "wishlist.cleared",
  "wishlist.merged",
  "wishlist.price-drop",
  "wishlist.price-drop.alert",
  "wishlist.restocked",
  "wishlist.restock.alert",

  // Promotion Events
  "promotion.created",
  "promotion.activated",
  "promotion.deactivated",
  "promotion.reserved",
  "promotion.redeemed",
  "promotion.reservation.released",
  "promotion.budget.exhausted",
  "promotion.campaign_created",
  "promotion.coupon_applied",
  "promotion.discount_applied",

  // Shipping & Logistics
  "shipment.created",
  "shipment.label_created",
  "shipment.ready_for_pickup",
  "shipment.picked_up",
  "shipment.in_transit",
  "shipment.shipped",
  "shipment.out_for_delivery",
  "shipment.delivered",
  "shipment.delivery_failed",
  "shipment.returned",
  "shipment.cancelled",
  "shipment.failed",
  "tracking.updated",
  "shipping.tracking.updated",
  "shipping.label.created",

  // Email & Notifications
  "email.dispatch",
  "email-successful",
  "notification.dispatch",

  // Auth & User Domain
  "user.created",
  "user.updated",
  "user.profile_updated",
  "user.avatar_uploaded",
  "user.address_created",
  "user.address_updated",
  "user.address_deleted",
  "user.preferences_updated",
  "user.deleted",
  "user.deletion_requested",
  "auth.user_created",
  "user.registered",

  // Inventory
  "inventory.created",
  "inventory.reserved",
  "inventory.reservation.requested",
  "inventory.reservation.confirmed",
  "inventory.reservation.cancelled",
  "inventory.reservation.failed",
  "inventory.stock.sold",
  "inventory.released",
  "inventory.reservation.expired",
  "inventory.restocked",
  "inventory.adjusted",
  "inventory.low_stock",
  "inventory.out_of_stock",
  "inventory.availability.changed",

  // Media
  "media.upload_requested",
  "media.uploaded",
  "media.processing_started",
  "media.processing_completed",
  "media.processing_failed",
  "media.processed",
  "media.deleted",
  "media.quarantined",

  // Tax Events
  "tax.calculated",
  "tax.calculation.completed",
  "tax.calculation.failed",
  "tax.calculation.adjusted",
  "tax.calculation.voided",
  "tax.exempted",
  "tax.rules.updated",

  // Return & Refund Events
  "return.created",
  "return.requested",
  "return.approved",
  "return.rejected",
  "return.cancelled",
  "return.shipment.requested",
  "return.inspected",
  "return.inspection.completed",
  "return.refund.requested",
  "return.completed",
  "payment.refund.succeeded",
  "payment.refund.failed",
  "order.delivered",

  // Pricing Events
  "price.updated",
  "product.tax-category.updated",
  "pricing.price.created",
  "pricing.price.updated",
  "pricing.price.expired",
  "pricing.quote.created",

  // Vendor Events
  "vendor.registered",
  "vendor.verification.requested",
  "vendor.verified",
  "vendor.rejected",
  "vendor.suspended",
  "vendor.reactivated",

  // Seller Events
  "seller.created",
  "seller.activated",
  "seller.updated",
  "seller.suspended",
  "seller.storefront.updated",

  // Support Tickets & SLA Lifecycle
  "support.ticket.created",
  "support.ticket.assigned",
  "support.ticket.updated",
  "support.ticket.resolved",

  // Real-Time Chat & Messaging Lifecycle
  "chat.conversation.created",
  "chat.message.created",
  "chat.message.reported",

  // Fraud Assessment & Risk Lifecycle
  "fraud.assessment.completed",
  "fraud.risk.detected",
  "fraud.case.created",
  "fraud.case.resolved",
  "fraud.case.escalated",

  // Commission Engine Lifecycle
  "commission.calculated",
  "commission.accrued",
  "commission.adjusted",
  "commission.reversed",

  // Payout Ledger Lifecycle
  "payout.scheduled",
  "payout.processing",
  "payout.completed",
  "payout.failed",
  "payout.reconciled",

  // Vendor Escrow & Disbursements
  "vendor.escrow.credited",
  "vendor.escrow.released",
  "vendor.payout.requested",
  "vendor.payout.completed",

  // Dispute & Chargeback Lifecycle
  "dispute.created",
  "dispute.rebuttal_submitted",
  "dispute.resolved",
  "payment.dispute.created",
  "payment.dispute.closed",

  // Storefront & Operational Settings
  "marketplace.settings.updated",
  "admin.delegation.granted",
  "admin.delegation.revoked",

  // Security Audit (append-only, long retention)
  "audit.security.events",
] as const;

/**
 * Topic Tiering configuration for 50,000+ RPS Flash-Sale Concurrency.
 * Defines partition allocations to enable horizontal consumer pod scaling.
 *
 * INVARIANT: Every KEDA ScaledObject `maxReplicaCount` MUST be `<= getTopicPartitionCount(topic)`
 * for every trigger topic in its consumer group (enforced by `partition-keda-alignment.test.ts`).
 */
export const TIER_1_TOPICS = new Set<string>([
  "order.created",
  "order.confirmed",
  "order.completed",
  "order.cancelled",
  "order-successful",
  "payment.successful",
  "payment.failed",
  "payment-successful",
  "payment.refund.requested",
  "payment.refund.completed",
  "return.refund.requested",
  "tax.calculation.completed",
  "inventory.reservation.requested",
  "inventory.reservation.failed",
  "inventory.stock.sold",
  "inventory.reserved",
  "inventory.restocked",
  "inventory.availability.changed",
  "email.dispatch",
  "notification.dispatch",
]);

export const TIER_2_TOPICS = new Set<string>([
  "product.viewed",
  "product.searched",
  "product.added_to_cart",
  "product.removed_from_cart",
  "wishlist.product_added",
  "recommendation.interaction",
]);

export const TIER_3_TOPICS = new Set<string>([
  "product.created",
  "product.updated",
  "product.deleted",
  "pricing.price.updated",
  "pricing.quote.created",
  "cart.created",
  "cart.updated",
  "cart.item_added",
  "cart.item_updated",
  "cart.item_removed",
  "cart.merged",
  "wishlist.created",
  "wishlist.updated",
  "review.created",
  "user.created",
  "user.registered",
  "payout.scheduled",
  "payout.completed",
  "commission.calculated",
]);

export type TopicTier = "tier1" | "tier2" | "tier3" | "default";

export function getTopicTier(topic: string): TopicTier {
  if (TIER_1_TOPICS.has(topic)) return "tier1";
  if (TIER_2_TOPICS.has(topic)) return "tier2";
  if (TIER_3_TOPICS.has(topic)) return "tier3";
  return "default";
}

export function getTopicPartitionCount(topic: string): number {
  const tier1Partitions = Number(process.env.KAFKA_TIER1_PARTITIONS) || 16;
  const tier2Partitions = Number(process.env.KAFKA_TIER2_PARTITIONS) || 16;
  const tier3Partitions = Number(process.env.KAFKA_TIER3_PARTITIONS) || 8;
  const defaultPartitions = Number(process.env.KAFKA_DEFAULT_PARTITIONS) || 4;

  if (TIER_1_TOPICS.has(topic)) return tier1Partitions;
  if (TIER_2_TOPICS.has(topic)) return tier2Partitions;
  if (TIER_3_TOPICS.has(topic)) return tier3Partitions;
  return defaultPartitions;
}

/**
 * Resolves the safe Kafka topic replication factor for the target cluster.
 *
 * - Respects an explicit `KAFKA_REPLICATION_FACTOR` environment override (clamped to >= 1).
 * - Otherwise auto-scales up to RF=3 on multi-broker clusters (`Math.min(3, Math.max(1, brokerCount))`)
 *   so 3-broker production/staging topologies survive broker failure without data loss, while
 *   1-broker local dev environments stay functional at RF=1.
 */
export function getTopicReplicationFactor(brokerCount: number): number {
  const envOverride = process.env.KAFKA_REPLICATION_FACTOR;
  if (envOverride !== undefined && envOverride.trim() !== "") {
    const parsed = Number.parseInt(envOverride, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      return brokerCount > 0 ? Math.min(parsed, brokerCount) : parsed;
    }
  }
  const normalizedBrokers =
    Number.isFinite(brokerCount) && brokerCount > 0
      ? Math.floor(brokerCount)
      : 1;
  return Math.min(3, normalizedBrokers);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Returns the event retention window (ms) for a topic tier.
 *
 * Budgets are deliberately bounded so broker disk capacity stays predictable
 * under flash-sale bursts:
 *   - Tier 1 transactional/saga topics: 7 days (replay + DLQ investigation)
 *   - Tier 2 clickstream/telemetry topics: 3 days (high volume, low replay value)
 *   - Tier 3 operational topics: 7 days
 *   - Default/admin topics: 3 days
 *   - DLQ topics: 14 days (operator replay window)
 */
export function getTopicRetentionMs(topic: string): number {
  const isDlq = /\.dlq$|dead-letter/i.test(topic);
  if (isDlq) {
    return (
      Number(process.env.KAFKA_DLQ_RETENTION_MS) || 14 * DAY_MS
    );
  }
  // Security audit records are append-only compliance evidence: keep 1 year.
  if (topic === "audit.security.events") {
    return Number(process.env.KAFKA_AUDIT_RETENTION_MS) || 365 * DAY_MS;
  }
  if (TIER_1_TOPICS.has(topic)) {
    return Number(process.env.KAFKA_TIER1_RETENTION_MS) || 7 * DAY_MS;
  }
  if (TIER_2_TOPICS.has(topic)) {
    return Number(process.env.KAFKA_TIER2_RETENTION_MS) || 3 * DAY_MS;
  }
  if (TIER_3_TOPICS.has(topic)) {
    return Number(process.env.KAFKA_TIER3_RETENTION_MS) || 7 * DAY_MS;
  }
  return Number(process.env.KAFKA_DEFAULT_RETENTION_MS) || 3 * DAY_MS;
}

/**
 * Returns broker durability topic configs paired with the replication factor.
 * Enforces `min.insync.replicas=2` whenever `replicationFactor >= 3` (or an explicit
 * `KAFKA_MIN_INSYNC_REPLICAS` override) so `acks=all` producers guarantee quorum writes.
 *
 * When `topic` is supplied, tier-specific retention and segment budgets are
 * appended so every topic created through this path inherits capacity limits.
 */
export function getTopicConfigEntries(
  replicationFactor: number,
  topic?: string,
): Array<{ name: string; value: string }> {
  const entries: Array<{ name: string; value: string }> = [];
  const envOverride = process.env.KAFKA_MIN_INSYNC_REPLICAS;
  if (envOverride !== undefined && envOverride.trim() !== "") {
    const parsed = Number.parseInt(envOverride, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      const clamped = Math.min(parsed, Math.max(1, replicationFactor));
      entries.push({ name: "min.insync.replicas", value: String(clamped) });
    }
  } else if (replicationFactor >= 3) {
    entries.push({ name: "min.insync.replicas", value: "2" });
  }

  if (topic) {
    entries.push({
      name: "retention.ms",
      value: String(getTopicRetentionMs(topic)),
    });
    entries.push({ name: "cleanup.policy", value: "delete" });
    // 256MB segments bound per-segment index memory and speed up retention
    // deletion for high-velocity tiers; smaller tiers keep broker defaults.
    if (
      TIER_1_TOPICS.has(topic) ||
      TIER_2_TOPICS.has(topic) ||
      topic === "audit.security.events"
    ) {
      entries.push({ name: "segment.bytes", value: "268435456" });
    }
  }

  return entries;
}

export async function initializeTopics(): Promise<void> {
  const kafkaBrokers = (
    process.env.KAFKA_BROKERS || "localhost:9094,localhost:9095,localhost:9096"
  )
    .split(",")
    .map((b) => b.trim());
  const kafka = createKafkaClient("larekmart-topic-initializer", kafkaBrokers);
  const admin = kafka.admin();

  console.log("[KafkaTopicInit] Connecting to Kafka cluster...");
  await admin.connect();
  console.log("[KafkaTopicInit] Connected successfully.");

  try {
    let brokerCount = 1;
    try {
      const cluster = await admin.describeCluster();
      brokerCount = Math.max(1, cluster.brokers.length);
    } catch (clusterErr: any) {
      console.warn(
        `[KafkaTopicInit] Could not describe Kafka cluster (${clusterErr?.message || clusterErr}); defaulting brokerCount=1`,
      );
    }

    const replicationFactor = getTopicReplicationFactor(brokerCount);
    const sampleConfigEntries = getTopicConfigEntries(
      replicationFactor,
      "order.created",
    );

    console.log(
      `[KafkaTopicInit] Cluster brokers=${brokerCount}, replicationFactor=${replicationFactor}, sampleTier1ConfigEntries=${JSON.stringify(sampleConfigEntries)}`,
    );

    const existingTopics = await admin.listTopics();
    const existingSet = new Set(existingTopics);
    const existingNormalized = new Set(
      existingTopics.map((t) => t.replace(/\./g, "_")),
    );

    const topicsToCreate = ALL_LAREKMART_TOPICS.filter((topic) => {
      if (existingSet.has(topic)) return false;
      const normalized = topic.replace(/\./g, "_");
      if (existingNormalized.has(normalized)) {
        return false;
      }
      return true;
    }).map((topic) => {
      const configEntries = getTopicConfigEntries(replicationFactor, topic);
      return {
        topic,
        numPartitions: getTopicPartitionCount(topic),
        replicationFactor,
        ...(configEntries.length > 0 ? { configEntries } : {}),
      };
    });

    if (topicsToCreate.length === 0) {
      console.log(
        `[KafkaTopicInit] All ${ALL_LAREKMART_TOPICS.length} topics already exist in cluster.`,
      );
      return;
    }

    console.log(
      `[KafkaTopicInit] Creating ${topicsToCreate.length} missing topics with tiered partitioning in batch...`,
    );

    try {
      await admin.createTopics({
        topics: topicsToCreate,
        waitForLeaders: true,
        timeout: 30_000,
      });
      console.log(
        `[KafkaTopicInit] Successfully created all ${topicsToCreate.length} missing topics!`,
      );
    } catch (batchErr: any) {
      console.warn(
        `[KafkaTopicInit] Batch creation encountered an issue (${batchErr?.message || batchErr}); falling back to individual topic creation...`,
      );
      let createdCount = 0;
      for (const item of topicsToCreate) {
        try {
          await admin.createTopics({
            topics: [item],
            waitForLeaders: true,
          });
          createdCount++;
        } catch (topicErr: any) {
          console.warn(
            `[KafkaTopicInit] Warning: Could not create topic "${item.topic}": ${topicErr?.message || topicErr}`,
          );
        }
      }
      console.log(
        `[KafkaTopicInit] Created ${createdCount} of ${topicsToCreate.length} topics via fallback.`,
      );
    }
  } finally {
    await admin.disconnect();
    console.log("[KafkaTopicInit] Admin connection closed.");
  }
}

// Auto-run if executed as script
if (process.argv[1] && process.argv[1].endsWith("init-topics.ts")) {
  initializeTopics()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[KafkaTopicInit] Failed to initialize topics:", err);
      process.exit(1);
    });
}
