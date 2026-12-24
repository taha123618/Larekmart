import os from "node:os";
import { randomUUID } from "node:crypto";
import { withClusterLock } from "@repo/redis";
import { createLogger } from "@repo/monitoring";
import { paymentMetrics } from "../observability/metrics.js";
import { producer } from "../utils/kafka.js";
import { redis } from "../utils/redis.js";
import type { PaymentLedgerStore } from "../db/payment-ledger.store.js";
import {
  publishPaymentEventToDbOutbox,
  sweepPaymentDbOutbox,
} from "./payment-db-outbox.js";

const logger = createLogger("payment-service:outbox");

export const PAYMENT_OUTBOX_PENDING_KEY = "payment:outbox:pending";
export const PAYMENT_OUTBOX_DEAD_KEY = "payment:outbox:dead";
export const PAYMENT_OUTBOX_LEADER_KEY = "payment:outbox:sweeper:leader";
export const PAYMENT_OUTBOX_LEADER_TTL_MS = 30_000;
export const PAYMENT_OUTBOX_MAX_ATTEMPTS = 10;
export const PAYMENT_OUTBOX_WORKER_ID = `${process.env.HOSTNAME || os.hostname() || "payment-worker"}:${process.pid}:${randomUUID().slice(0, 8)}`;

export interface PaymentOutboxEnvelope {
  id: string;
  topic: string;
  key?: string;
  value: Record<string, unknown>;
  attempts: number;
  createdAt: string;
  lastError?: string;
}

export interface PaymentOutboxRedisLike {
  rpush: (key: string, ...values: string[]) => Promise<number>;
  lindex: (key: string, index: number) => Promise<string | null>;
  lpop: (key: string) => Promise<string | null>;
  lset: (key: string, index: number, value: string) => Promise<unknown>;
}

export interface PaymentKafkaProducerLike {
  send: (
    topic: string,
    message: { value: unknown },
    options?: { key?: string },
  ) => Promise<unknown>;
}

export interface PaymentOutboxDeps {
  redisClient?: PaymentOutboxRedisLike;
  kafkaProducer?: PaymentKafkaProducerLike;
  pendingKey?: string;
  deadKey?: string;
  maxAttempts?: number;
  store?: PaymentLedgerStore;
  eventKey?: string;
  retryDelayMs?: number;
}

/**
 * Publishes a payment/refund/dispute event to Kafka through the durable
 * PostgreSQL outbox (`payment_event_outbox`) by default.
 *
 * - Production calls (no explicit test doubles) and any call supplying a
 *   `store` or `eventKey` use the transactional PostgreSQL outbox so the event
 *   survives Kafka outages and pod crashes with fenced, leader-swept delivery.
 * - Callers that pass explicit `redisClient`/`kafkaProducer` doubles retain
 *   the legacy State Redis list fallback so focused Redis outbox unit tests
 *   remain isolated from PostgreSQL.
 */
export async function publishPaymentEventDurably(
  topic: string,
  value: Record<string, unknown>,
  key?: string,
  deps: PaymentOutboxDeps = {},
): Promise<"published" | "queued"> {
  const useDatabaseOutbox =
    deps.store !== undefined ||
    deps.eventKey !== undefined ||
    (deps.redisClient === undefined && deps.kafkaProducer === undefined);
  if (useDatabaseOutbox) {
    return await publishPaymentEventToDbOutbox(topic, value, key, {
      store: deps.store,
      kafkaProducer: deps.kafkaProducer,
      maxAttempts: deps.maxAttempts,
      retryDelayMs: deps.retryDelayMs,
      eventKey: deps.eventKey,
    });
  }

  const kafkaProducer = deps.kafkaProducer ?? producer;
  const redisClient = deps.redisClient ?? redis.client;
  const pendingKey = deps.pendingKey ?? PAYMENT_OUTBOX_PENDING_KEY;

  try {
    await kafkaProducer.send(topic, { value }, key ? { key } : undefined);
    paymentMetrics.outboxEventsTotal.inc({ outcome: "published" });
    return "published";
  } catch (publishErr) {
    logger.warn(
      `Kafka publish failed for ${topic}; buffering event in durable State Redis outbox`,
      { error: String(publishErr), key: key ?? null },
    );

    const envelope: PaymentOutboxEnvelope = {
      id: randomUUID(),
      topic,
      ...(key ? { key } : {}),
      value,
      attempts: 0,
      createdAt: new Date().toISOString(),
      lastError:
        publishErr instanceof Error ? publishErr.message : String(publishErr),
    };

    await redisClient.rpush(pendingKey, JSON.stringify(envelope));
    paymentMetrics.outboxEventsTotal.inc({ outcome: "queued" });
    return "queued";
  }
}

/**
 * Drains buffered payment events from State Redis back into Kafka in FIFO order.
 * Uses peek (`LINDEX 0`) before pop (`LPOP`) so a pod crash mid-publish never drops an event.
 * Items exceeding `maxAttempts` are parked in `payment:outbox:dead` to avoid head-of-line blocking.
 */
export async function sweepPaymentRedisOutbox(
  maxBatch = 50,
  deps: PaymentOutboxDeps = {},
): Promise<{ published: number; deadLettered: number; remaining: boolean }> {
  const kafkaProducer = deps.kafkaProducer ?? producer;
  const redisClient = deps.redisClient ?? redis.client;
  const pendingKey = deps.pendingKey ?? PAYMENT_OUTBOX_PENDING_KEY;
  const deadKey = deps.deadKey ?? PAYMENT_OUTBOX_DEAD_KEY;
  const maxAttempts = deps.maxAttempts ?? PAYMENT_OUTBOX_MAX_ATTEMPTS;

  let published = 0;
  let deadLettered = 0;

  for (let i = 0; i < maxBatch; i++) {
    const raw = await redisClient.lindex(pendingKey, 0);
    if (!raw) {
      return { published, deadLettered, remaining: false };
    }

    let envelope: PaymentOutboxEnvelope;
    try {
      envelope = JSON.parse(raw) as PaymentOutboxEnvelope;
    } catch {
      logger.error(
        "Corrupted JSON entry in payment State Redis outbox; moving to dead list",
      );
      await redisClient.rpush(deadKey, raw);
      await redisClient.lpop(pendingKey);
      paymentMetrics.outboxEventsTotal.inc({ outcome: "dead_lettered" });
      deadLettered++;
      continue;
    }

    try {
      await kafkaProducer.send(
        envelope.topic,
        { value: envelope.value },
        envelope.key ? { key: envelope.key } : undefined,
      );
      await redisClient.lpop(pendingKey);
      paymentMetrics.outboxEventsTotal.inc({ outcome: "relayed" });
      published++;
    } catch (err) {
      const nextAttempts = (envelope.attempts ?? 0) + 1;
      const errorMsg = err instanceof Error ? err.message : String(err);
      const updated: PaymentOutboxEnvelope = {
        ...envelope,
        attempts: nextAttempts,
        lastError: errorMsg,
      };

      if (nextAttempts >= maxAttempts) {
        logger.error(
          `Payment outbox event ${envelope.id} (${envelope.topic}) exceeded ${maxAttempts} attempts; parking in ${deadKey}`,
          err,
        );
        await redisClient.rpush(deadKey, JSON.stringify(updated));
        await redisClient.lpop(pendingKey);
        paymentMetrics.outboxEventsTotal.inc({ outcome: "dead_lettered" });
        deadLettered++;
        continue;
      }

      logger.warn(
        `Payment outbox sweep failed for ${envelope.id} (${envelope.topic}) (attempt ${nextAttempts}/${maxAttempts}); deferring to next tick`,
        { error: errorMsg },
      );
      await redisClient.lset(pendingKey, 0, JSON.stringify(updated));
      return { published, deadLettered, remaining: true };
    }
  }

  const nextHead = await redisClient.lindex(pendingKey, 0);
  return { published, deadLettered, remaining: nextHead !== null };
}

let isSweeping = false;

/**
 * Starts the leader-fenced State Redis outbox sweeper for `payment-service`.
 */
export function startPaymentOutboxSweeper(
  intervalMs = Number.parseInt(
    process.env.PAYMENT_OUTBOX_POLL_INTERVAL_MS ?? "5000",
    10,
  ),
): () => void {
  if (intervalMs <= 0) {
    logger.info("Payment State Redis outbox sweeper is disabled");
    return () => { };
  }

  logger.info("Starting payment State Redis outbox sweeper", {
    intervalMs,
    workerId: PAYMENT_OUTBOX_WORKER_ID,
  });

  const sweep = async () => {
    if (isSweeping) return;
    isSweeping = true;
    try {
      await withClusterLock(
        redis.client,
        PAYMENT_OUTBOX_LEADER_KEY,
        PAYMENT_OUTBOX_WORKER_ID,
        async () => {
          try {
            const dbResult = await sweepPaymentDbOutbox();
            if (
              dbResult.claimed > 0 ||
              dbResult.published > 0 ||
              dbResult.deadLettered > 0
            ) {
              logger.info(
                "Drained PostgreSQL payment outbox events",
                dbResult,
              );
            }
          } catch (dbErr) {
            logger.error(
              "Error during payment PostgreSQL outbox sweep",
              dbErr,
            );
          }

          const result = await sweepPaymentRedisOutbox();
          if (result.published > 0 || result.deadLettered > 0) {
            logger.info("Drained legacy Redis payment outbox events", result);
          }
        },
        { ttlMs: PAYMENT_OUTBOX_LEADER_TTL_MS },
      );
    } catch (error) {
      logger.error("Error during payment outbox sweep", error);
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
    logger.info("Stopped payment State Redis outbox sweeper");
  };
}
