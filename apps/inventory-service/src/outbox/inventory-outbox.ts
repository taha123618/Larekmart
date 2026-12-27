import os from "node:os";
import { randomUUID } from "node:crypto";
import { prisma, createInventoryOutboxEvent } from "@repo/inventory-db";
import { withClusterLock } from "@repo/redis";
import { inventoryMetrics, logger } from "../observability/metrics.js";
import { producer } from "../utils/kafka.js";
import { redis } from "../utils/redis.js";

export const INVENTORY_OUTBOX_WORKER_ID = `${process.env.HOSTNAME || os.hostname() || "inventory-worker"}:${process.pid}:${randomUUID().slice(0, 8)}`;
export const INVENTORY_OUTBOX_LEADER_KEY = "inventory:outbox:relay:leader";
export const INVENTORY_OUTBOX_LEADER_TTL_MS = 10_000;
const RETENTION_PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 7;

export interface InventoryOutboxRecord {
  id: string;
  aggregatetype: string;
  aggregateid: string;
  type: string;
  payload: unknown;
  createdAt: Date;
}

export interface InventoryOutboxStore {
  createEvent: (input: {
    aggregateType: string;
    aggregateId: string;
    type: string;
    payload: Record<string, unknown>;
  }) => Promise<void>;
  findPending: (batchSize: number) => Promise<InventoryOutboxRecord[]>;
  deleteById: (id: string) => Promise<void>;
  deleteOlderThan: (cutoff: Date) => Promise<number>;
}

export interface InventoryKafkaProducerLike {
  send: (
    topic: string,
    message: { value: unknown },
    options?: { key?: string; headers?: Record<string, string | Buffer> },
  ) => Promise<unknown>;
}

export interface InventoryOutboxDeps {
  store?: InventoryOutboxStore;
  kafkaProducer?: InventoryKafkaProducerLike;
  cdcMode?: boolean;
}

const defaultOutboxStore: InventoryOutboxStore = {
  async createEvent(input) {
    await createInventoryOutboxEvent(input);
  },
  async findPending(batchSize) {
    return prisma.outboxEvent.findMany({
      orderBy: { createdAt: "asc" },
      take: batchSize,
    });
  },
  async deleteById(id) {
    await prisma.outboxEvent.delete({ where: { id } });
  },
  async deleteOlderThan(cutoff) {
    const result = await prisma.outboxEvent.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    return result.count;
  },
};

export function isInventoryOutboxCdcMode(override?: boolean): boolean {
  if (typeof override === "boolean") return override;
  return process.env.INVENTORY_OUTBOX_CDC_MODE === "true";
}

/**
 * Publishes an inventory domain event with durable PostgreSQL outbox fallback.
 *
 * - When `INVENTORY_OUTBOX_CDC_MODE=true`, writes exclusively to `inventory_db.outbox_events`
 *   so Debezium Server streams from WAL without dual-writing to Kafka.
 * - Otherwise attempts immediate Kafka publish for low latency; if Kafka is degraded or
 *   unreachable, persists the event into `inventory_db.outbox_events` so the leader-fenced
 *   relay worker replays it automatically upon broker recovery.
 */
export async function publishInventoryEventDurably(
  topic: string,
  value: Record<string, unknown>,
  key?: string,
  deps: InventoryOutboxDeps = {},
): Promise<"published" | "outbox" | "failed"> {
  const store = deps.store ?? defaultOutboxStore;
  const kafkaProducer = deps.kafkaProducer ?? producer;
  const aggregateId =
    key ||
    String(
      value.inventoryItemId ||
        value.reservationId ||
        value.productId ||
        randomUUID(),
    );

  if (isInventoryOutboxCdcMode(deps.cdcMode)) {
    try {
      await store.createEvent({
        aggregateType: "InventoryItem",
        aggregateId,
        type: topic,
        payload: value,
      });
      inventoryMetrics.outboxEventsTotal.inc({ outcome: "outbox" });
      return "outbox";
    } catch (error) {
      inventoryMetrics.outboxEventsTotal.inc({ outcome: "failed" });
      logger.error(
        `Failed to write ${topic} to inventory outbox in CDC mode`,
        error,
      );
      return "failed";
    }
  }

  try {
    await kafkaProducer.send(topic, { value }, key ? { key } : undefined);
    inventoryMetrics.outboxEventsTotal.inc({ outcome: "published" });
    return "published";
  } catch (publishErr) {
    logger.warn(
      `Direct Kafka publish failed for ${topic}; persisting to inventory outbox_events for replay`,
      { error: String(publishErr), aggregateId },
    );

    try {
      await store.createEvent({
        aggregateType: "InventoryItem",
        aggregateId,
        type: topic,
        payload: value,
      });
      inventoryMetrics.outboxEventsTotal.inc({ outcome: "outbox" });
      return "outbox";
    } catch (outboxErr) {
      inventoryMetrics.outboxEventsTotal.inc({ outcome: "failed" });
      logger.error(
        `Failed to persist fallback outbox event for ${topic}`,
        outboxErr,
      );
      return "failed";
    }
  }
}

let isSweeping = false;
let lastRetentionPurge = 0;

/**
 * Drains pending `inventory_db.outbox_events` rows in FIFO order.
 *
 * - Non-CDC mode: publishes each row to Kafka with `aggregateid` as partition key and deletes
 *   the row upon successful broker acknowledgement. Stops early on broker failure so FIFO
 *   ordering is preserved and zero rows are dropped.
 * - CDC mode: skips Kafka publishing (Debezium owns WAL streaming) and only prunes aged rows
 *   older than 7 days to keep table size bounded.
 */
export async function processInventoryOutboxBatch(
  batchSize = 50,
  deps: InventoryOutboxDeps = {},
): Promise<number> {
  const store = deps.store ?? defaultOutboxStore;
  const kafkaProducer = deps.kafkaProducer ?? producer;

  if (isInventoryOutboxCdcMode(deps.cdcMode)) {
    const now = Date.now();
    if (now - lastRetentionPurge > RETENTION_PURGE_INTERVAL_MS) {
      lastRetentionPurge = now;
      try {
        const cutoff = new Date(now - RETENTION_DAYS * 24 * 60 * 60 * 1000);
        const deleted = await store.deleteOlderThan(cutoff);
        if (deleted > 0) {
          logger.info(
            `Purged ${deleted} aged inventory outbox_events rows (> ${RETENTION_DAYS}d old)`,
          );
        }
      } catch (purgeErr) {
        logger.warn("Failed to purge aged inventory outbox rows", {
          error: String(purgeErr),
        });
      }
    }
    return 0;
  }

  const events = await store.findPending(batchSize);
  if (events.length === 0) {
    return 0;
  }

  let publishedCount = 0;

  for (const event of events) {
    const payloadObj =
      event.payload && typeof event.payload === "object"
        ? (event.payload as { eventId?: unknown })
        : null;
    const stableEventId =
      typeof payloadObj?.eventId === "string" && payloadObj.eventId.length > 0
        ? payloadObj.eventId
        : String(event.id);

    try {
      await kafkaProducer.send(
        event.type,
        { value: event.payload },
        {
          ...(event.aggregateid ? { key: event.aggregateid } : {}),
          headers: {
            "x-event-id": stableEventId,
            "x-aggregate-type": String(event.aggregatetype),
            "x-outbox-mechanism": "polling",
            "x-outbox-service": "inventory-service",
          },
        },
      );
      await store.deleteById(event.id);
      inventoryMetrics.outboxEventsTotal.inc({ outcome: "relayed" });
      publishedCount++;
    } catch (err) {
      logger.warn(
        `Inventory outbox relay failed publishing event ${event.id} (${event.type}); deferring remainder to next sweep`,
        { error: String(err) },
      );
      break;
    }
  }

  return publishedCount;
}

/**
 * Triggers an immediate best-effort leader-fenced flush of pending `outbox_events`
 * right after a transactional commit in polling mode (no-op in Debezium CDC mode).
 *
 * Because the outbox row is ALREADY durably committed in PostgreSQL inside the same
 * transaction as the reservation mutation, any Kafka/Redis failure during this fast-path
 * flush is non-fatal: the background relay worker will deliver the row FIFO on recovery.
 */
export async function flushInventoryOutboxNow(
  deps: InventoryOutboxDeps = {},
): Promise<number> {
  if (isInventoryOutboxCdcMode(deps.cdcMode)) {
    return 0;
  }

  try {
    const flushed = await withClusterLock(
      redis.client,
      INVENTORY_OUTBOX_LEADER_KEY,
      INVENTORY_OUTBOX_WORKER_ID,
      async () => processInventoryOutboxBatch(50, deps),
      { ttlMs: INVENTORY_OUTBOX_LEADER_TTL_MS },
    );
    return flushed ?? 0;
  } catch (err) {
    logger.warn(
      "Immediate inventory outbox flush deferred; background relay worker will retry durably",
      { error: String(err) },
    );
    return 0;
  }
}

/**
 * Starts the leader-fenced background relay worker for `inventory_db.outbox_events`.
 * Uses State Redis (`withClusterLock`) so only one pod sweeps at a time across multi-replica deployments.
 */
export function startInventoryOutboxRelay(
  intervalMs = Number.parseInt(
    process.env.INVENTORY_OUTBOX_POLL_INTERVAL_MS ?? "5000",
    10,
  ),
): () => void {
  if (intervalMs <= 0) {
    logger.info("Inventory outbox relay worker is disabled");
    return () => {};
  }

  logger.info("Starting inventory outbox relay worker", {
    intervalMs,
    cdcMode: isInventoryOutboxCdcMode(),
    workerId: INVENTORY_OUTBOX_WORKER_ID,
  });

  const sweep = async () => {
    if (isSweeping) return;
    isSweeping = true;
    try {
      await withClusterLock(
        redis.client,
        INVENTORY_OUTBOX_LEADER_KEY,
        INVENTORY_OUTBOX_WORKER_ID,
        async () => {
          await processInventoryOutboxBatch();
        },
        { ttlMs: INVENTORY_OUTBOX_LEADER_TTL_MS },
      );
    } catch (error) {
      logger.error("Error during inventory outbox relay sweep", error);
    } finally {
      isSweeping = false;
    }
  };

  const timer = setInterval(() => {
    void sweep();
  }, intervalMs);
  timer.unref();

  return () => {
    clearInterval(timer);
    logger.info("Stopped inventory outbox relay worker");
  };
}
