import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { createLogger } from "@repo/monitoring";
import {
  getPaymentLedgerStore,
  type PaymentLedgerStore,
  type PaymentOutboxRecord,
} from "../db/payment-ledger.store.js";
import { paymentMetrics } from "../observability/metrics.js";
import { producer } from "../utils/kafka.js";

const logger = createLogger("payment-service:db-outbox");

export const PAYMENT_DB_OUTBOX_CLAIM_LEASE_MS = Number.parseInt(
  process.env.PAYMENT_DB_OUTBOX_LEASE_MS ?? "30000",
  10,
);
export const PAYMENT_DB_OUTBOX_MAX_ATTEMPTS = Number.parseInt(
  process.env.PAYMENT_DB_OUTBOX_MAX_ATTEMPTS ?? "10",
  10,
);
export const PAYMENT_DB_OUTBOX_RETRY_DELAY_MS = Number.parseInt(
  process.env.PAYMENT_DB_OUTBOX_RETRY_DELAY_MS ?? "2000",
  10,
);
export const PAYMENT_DB_OUTBOX_WORKER_ID = `${process.env.HOSTNAME || os.hostname() || "payment-worker"}:${process.pid}:${randomUUID().slice(0, 8)}`;

export interface PaymentKafkaProducerLike {
  send: (
    topic: string,
    message: { value: unknown },
    options?: { key?: string },
  ) => Promise<unknown>;
}

export interface PaymentDbOutboxDeps {
  store?: PaymentLedgerStore;
  kafkaProducer?: PaymentKafkaProducerLike;
  maxAttempts?: number;
  retryDelayMs?: number;
  eventKey?: string;
  workerId?: string;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort((a, b) => a.localeCompare(b));
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

/**
 * Deterministic outbox event key. When the caller supplies an explicit
 * `eventKey` (for example the Stripe event id) it is used verbatim; otherwise
 * the key is derived from topic + message key + canonical payload hash so
 * retries of the same logical event collapse onto one outbox row.
 */
export function buildPaymentOutboxEventKey(
  topic: string,
  messageKey: string | undefined,
  payload: Record<string, unknown>,
): string {
  const hash = createHash("sha256")
    .update(stableStringify(payload))
    .digest("hex");
  return `${topic}:${messageKey ?? "nokey"}:${hash}`;
}

/**
 * Transactional PostgreSQL outbox publish:
 * 1. Enqueue the event durably (`payment_event_outbox`, unique `event_key`).
 * 2. Claim the row with a fenced lease token.
 * 3. Publish to Kafka and mark PUBLISHED with the same token.
 * 4. On Kafka failure, record the attempt and leave the row PENDING for the
 *    leader-fenced sweeper (or dead-letter after `max_attempts`).
 *
 * If another worker already holds the row lease, the event is safe in the
 * database and this call returns `"queued"`.
 */
export async function publishPaymentEventToDbOutbox(
  topic: string,
  value: Record<string, unknown>,
  key?: string,
  deps: PaymentDbOutboxDeps = {},
): Promise<"published" | "queued"> {
  const store = deps.store ?? getPaymentLedgerStore();
  const kafkaProducer = deps.kafkaProducer ?? producer;
  const eventKey =
    deps.eventKey ?? buildPaymentOutboxEventKey(topic, key, value);
  const maxAttempts = Math.max(
    1,
    Math.floor(deps.maxAttempts ?? PAYMENT_DB_OUTBOX_MAX_ATTEMPTS),
  );

  const record = await store.enqueuePaymentOutboxEvent({
    eventKey,
    topic,
    messageKey: key,
    payload: value,
    maxAttempts,
  });

  if (record.status === "PUBLISHED") {
    paymentMetrics.outboxEventsTotal.inc({ outcome: "published" });
    return "published";
  }
  if (record.status === "DEAD_LETTERED") {
    paymentMetrics.outboxEventsTotal.inc({ outcome: "dead_lettered" });
    throw new Error(
      `Payment outbox event ${record.id} (${topic}) was dead-lettered: ${record.lastError ?? "unknown error"}`,
    );
  }

  const claimToken = `${deps.workerId ?? PAYMENT_DB_OUTBOX_WORKER_ID}:${randomUUID().slice(0, 8)}`;
  const claimed = await store.claimPaymentOutboxEvent(record.id, claimToken, {
    leaseTtlMs: PAYMENT_DB_OUTBOX_CLAIM_LEASE_MS,
  });
  if (!claimed) {
    paymentMetrics.outboxEventsTotal.inc({ outcome: "queued" });
    return "queued";
  }

  try {
    await kafkaProducer.send(topic, { value }, key ? { key } : undefined);
    const marked = await store.markPaymentOutboxPublished(
      record.id,
      claimToken,
    );
    if (!marked) {
      logger.warn(
        `Payment outbox event ${record.id} (${topic}) published to Kafka but its DB lease was lost before completion; sweeper may re-deliver`,
      );
    }
    paymentMetrics.outboxEventsTotal.inc({ outcome: "published" });
    return "published";
  } catch (publishErr) {
    const errorMsg =
      publishErr instanceof Error ? publishErr.message : String(publishErr);
    const outcome = await store.markPaymentOutboxFailed(
      record.id,
      claimToken,
      errorMsg,
      { retryDelayMs: deps.retryDelayMs ?? PAYMENT_DB_OUTBOX_RETRY_DELAY_MS },
    );

    if (outcome === "dead_lettered") {
      logger.error(
        `Payment outbox event ${record.id} (${topic}) exceeded ${maxAttempts} attempts; moved to DEAD_LETTERED`,
        publishErr,
      );
      paymentMetrics.outboxEventsTotal.inc({ outcome: "dead_lettered" });
      throw new Error(
        `Failed to publish payment outbox event ${topic} after ${maxAttempts} attempts: ${errorMsg}`,
      );
    }

    logger.warn(
      `Kafka publish failed for ${topic}; event ${record.id} remains PENDING in PostgreSQL outbox (attempt ${record.attempts + 1}/${maxAttempts})`,
      { error: errorMsg, key: key ?? null },
    );
    paymentMetrics.outboxEventsTotal.inc({ outcome: "queued" });
    return "queued";
  }
}

/**
 * Drains due PENDING rows from the PostgreSQL outbox in FIFO order using
 * `FOR UPDATE SKIP LOCKED` leases so multiple service replicas can sweep
 * concurrently without double-publishing the same claimed batch.
 */
export async function sweepPaymentDbOutbox(
  maxBatch = 50,
  deps: PaymentDbOutboxDeps = {},
): Promise<{
  claimed: number;
  published: number;
  retried: number;
  deadLettered: number;
}> {
  const store = deps.store ?? getPaymentLedgerStore();
  const kafkaProducer = deps.kafkaProducer ?? producer;
  const claimToken = `${deps.workerId ?? PAYMENT_DB_OUTBOX_WORKER_ID}:${randomUUID().slice(0, 8)}`;

  const records = await store.claimDuePaymentOutboxEvents(claimToken, {
    limit: maxBatch,
    leaseTtlMs: PAYMENT_DB_OUTBOX_CLAIM_LEASE_MS,
  });

  let published = 0;
  let retried = 0;
  let deadLettered = 0;

  for (const record of records) {
    await deliverClaimedRecord({
      record,
      claimToken,
      store,
      kafkaProducer,
      retryDelayMs: deps.retryDelayMs ?? PAYMENT_DB_OUTBOX_RETRY_DELAY_MS,
      onPublished: () => {
        published++;
      },
      onRetried: () => {
        retried++;
      },
      onDeadLettered: () => {
        deadLettered++;
      },
    });
  }

  return { claimed: records.length, published, retried, deadLettered };
}

async function deliverClaimedRecord(params: {
  record: PaymentOutboxRecord;
  claimToken: string;
  store: PaymentLedgerStore;
  kafkaProducer: PaymentKafkaProducerLike;
  retryDelayMs: number;
  onPublished: () => void;
  onRetried: () => void;
  onDeadLettered: () => void;
}): Promise<void> {
  const {
    record,
    claimToken,
    store,
    kafkaProducer,
    retryDelayMs,
    onPublished,
    onRetried,
    onDeadLettered,
  } = params;

  try {
    await kafkaProducer.send(
      record.topic,
      { value: record.payload },
      record.messageKey ? { key: record.messageKey } : undefined,
    );
    const marked = await store.markPaymentOutboxPublished(
      record.id,
      claimToken,
    );
    if (marked) {
      paymentMetrics.outboxEventsTotal.inc({ outcome: "relayed" });
      onPublished();
    }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    const outcome = await store.markPaymentOutboxFailed(
      record.id,
      claimToken,
      errorMsg,
      { retryDelayMs },
    );
    if (outcome === "dead_lettered") {
      logger.error(
        `Payment outbox event ${record.id} (${record.topic}) exceeded ${record.maxAttempts} attempts; parked as DEAD_LETTERED`,
        err,
      );
      paymentMetrics.outboxEventsTotal.inc({ outcome: "dead_lettered" });
      onDeadLettered();
    } else if (outcome === "retried") {
      logger.warn(
        `Payment outbox relay failed for ${record.id} (${record.topic}) (attempt ${record.attempts + 1}/${record.maxAttempts}); deferring next retry`,
        { error: errorMsg },
      );
      onRetried();
    }
  }
}
