import { randomUUID } from "node:crypto";
import os from "node:os";
import {
  createCounter,
  createGauge,
  createLogger,
  getSharedMetricsRegistry,
  injectTraceContext,
} from "@repo/monitoring";
import type { KafkaProducer } from "./producer";

const logger = createLogger("kafka-outbox");

// Infrastructure metrics exposed on every hosting service's `/metrics`
// endpoint via the shared registry. The PollingOutboxPublishFailureSpike and
// PollingOutboxBacklogHigh alert rules consume these series, labelled by
// `service` so one dashboard/alert covers every polling-outbox producer.
const outboxMetricsRegistry = getSharedMetricsRegistry();
const outboxFailedTotal = createCounter(
  outboxMetricsRegistry,
  "outbox_events_failed_total",
  "Total polling outbox publish attempts that failed",
);
const outboxPendingBacklog = createGauge(
  outboxMetricsRegistry,
  "outbox_pending_backlog",
  "Number of unpublished polling outbox events awaiting delivery",
);

export const OUTBOX_STATUSES = [
  "PENDING",
  "PROCESSING",
  "PUBLISHED",
  "FAILED",
] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/**
 * Normalized view of a single outbox row. Service-specific stores map their
 * persistence columns onto this shape so the relay stays database-agnostic.
 */
export interface OutboxEventRecord {
  id: string;
  topic: string;
  payload: unknown;
  headers?: Record<string, string> | null;
  partitionKey?: string | null;
  status: OutboxStatus | string;
  attempts: number;
  maxAttempts: number;
  lockedBy?: string | null;
  lockedUntil?: Date | string | null;
  lastError?: string | null;
  publishedAt?: Date | string | null;
  createdAt?: Date | string;
}

export interface ClaimOutboxBatchParams {
  batchSize: number;
  leaseMs: number;
  workerId: string;
}

/**
 * Persistence contract every service adapter implements on top of its own
 * `outbox_events` table. Claims must be atomic (`FOR UPDATE SKIP LOCKED` or an
 * equivalent conditional update) and lease-based so concurrent replicas never
 * publish the same row at the same time.
 */
export interface OutboxStore {
  claimBatch(params: ClaimOutboxBatchParams): Promise<OutboxEventRecord[]>;
  /** Returns false when the row was no longer claimed by `workerId` (lease lost). */
  markPublished(params: { id: string; workerId: string }): Promise<boolean>;
  markFailed(params: {
    id: string;
    workerId: string;
    error: string;
    retryDelayMs: number;
  }): Promise<void>;
  /**
   * Optional count of unpublished rows (PENDING + PROCESSING). When present,
   * the relay refreshes the `outbox_pending_backlog{service=...}` gauge after
   * every sweep so PollingOutboxBacklogHigh can fire before lag compounds.
   */
  countPending?(): Promise<number>;
}

export interface OutboxEventInput {
  topic: string;
  payload: Record<string, unknown>;
  partitionKey?: string | null;
  headers?: Record<string, string>;
  eventId?: string;
}

export interface OutboxEventEnvelope {
  id: string;
  topic: string;
  payload: Record<string, unknown>;
  partitionKey: string | null;
  headers: Record<string, string>;
}

const PARTITION_KEY_FIELDS = [
  "orderId",
  "paymentSessionId",
  "sessionId",
  "reservationId",
  "disputeId",
  "returnId",
  "payoutRequestId",
  "calculationId",
  "vendorId",
  "sellerId",
  "productId",
  "userId",
] as const;

/**
 * Derives a deterministic partition key from the event payload so related
 * lifecycle events for one aggregate keep their ordering on a single partition.
 */
export function derivePartitionKey(
  payload: Record<string, unknown>,
): string | null {
  for (const field of PARTITION_KEY_FIELDS) {
    const value = payload[field];
    if (typeof value === "string" && value.length > 0) return value;
    if (typeof value === "number" && Number.isFinite(value))
      return String(value);
  }
  return null;
}

/**
 * Builds the canonical outbox row envelope. Trace context is snapshotted at
 * write time (inside the business transaction) so the eventual asynchronous
 * publish stays correlated with the originating request.
 */
export function buildOutboxEvent(input: OutboxEventInput): OutboxEventEnvelope {
  const id = input.eventId || `ob_${randomUUID()}`;
  const headers: Record<string, string> = { ...(input.headers ?? {}) };
  injectTraceContext(headers);
  headers["x-event-id"] = id;
  headers["x-outbox-mechanism"] = "polling";

  return {
    id,
    topic: input.topic,
    payload: input.payload,
    partitionKey: input.partitionKey ?? derivePartitionKey(input.payload),
    headers,
  };
}

export interface OutboxRelayOptions {
  serviceName: string;
  store: OutboxStore;
  producer: Pick<KafkaProducer, "send">;
  workerId?: string;
  /** Poll cadence in milliseconds. Defaults to 2000ms. */
  intervalMs?: number;
  /** Maximum rows claimed per batch. Defaults to 50. */
  batchSize?: number;
  /** Lease duration for claimed rows. Defaults to 30000ms. */
  leaseMs?: number;
  /** Backoff applied after a failed publish. Defaults to 5000ms. */
  retryDelayMs?: number;
  /** Upper bound on drain iterations per sweep to protect the event loop. */
  maxBatchesPerSweep?: number;
}

export interface OutboxRelay {
  readonly workerId: string;
  /** Starts periodic draining. Safe to call once; subsequent calls are no-ops. */
  start(): void;
  /** Stops polling and waits for any in-flight sweep to settle. */
  stop(): Promise<void>;
  /** Claims and publishes pending rows once. Concurrent calls coalesce. */
  sweepOnce(): Promise<number>;
  /** Fire-and-forget immediate sweep for post-commit latency shaping. */
  trigger(): void;
  /** Publishes a single claimed record and updates its stored state. */
  publishRecord(record: OutboxEventRecord): Promise<boolean>;
}

export function createOutboxRelay(options: OutboxRelayOptions): OutboxRelay {
  const {
    serviceName,
    store,
    producer,
    intervalMs = 2_000,
    batchSize = 50,
    leaseMs = 30_000,
    retryDelayMs = 5_000,
    maxBatchesPerSweep = 20,
  } = options;

  const workerId =
    options.workerId ||
    `${process.env.HOSTNAME || os.hostname() || serviceName}:${process.pid}:${randomUUID().slice(0, 8)}`;

  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<number> | null = null;
  let stopped = false;

  const publishRecord = async (record: OutboxEventRecord): Promise<boolean> => {
    const headers: Record<string, string> = { ...(record.headers ?? {}) };
    headers["x-event-id"] = headers["x-event-id"] || record.id;
    headers["x-outbox-service"] = serviceName;
    headers["x-outbox-mechanism"] = "polling";

    try {
      await producer.send(
        record.topic,
        { value: record.payload },
        {
          ...(record.partitionKey ? { key: String(record.partitionKey) } : {}),
          headers,
        },
      );

      const marked = await store.markPublished({ id: record.id, workerId });
      if (marked) {
        logger.debug("Outbox event published", {
          serviceName,
          id: record.id,
          topic: record.topic,
          workerId,
        });
      } else {
        logger.warn(
          "Outbox event published but lease claim was superseded by another worker",
          {
            serviceName,
            id: record.id,
            topic: record.topic,
            workerId,
          },
        );
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      outboxFailedTotal.inc({ service: serviceName });
      logger.warn("Outbox publish failed; scheduling retry", {
        serviceName,
        id: record.id,
        topic: record.topic,
        attempts: record.attempts,
        maxAttempts: record.maxAttempts,
        error: message,
      });
      try {
        await store.markFailed({
          id: record.id,
          workerId,
          error: message,
          retryDelayMs,
        });
      } catch (markErr) {
        logger.error("Failed to record outbox publish failure", {
          serviceName,
          id: record.id,
          topic: record.topic,
          error: markErr instanceof Error ? markErr.message : String(markErr),
        });
      }
      return false;
    }
  };

  const sweepOnce = async (): Promise<number> => {
    if (inFlight) return inFlight;

    const run = async (): Promise<number> => {
      let published = 0;

      for (let iteration = 0; iteration < maxBatchesPerSweep; iteration++) {
        if (stopped) break;

        const batch = await store.claimBatch({ batchSize, leaseMs, workerId });
        if (batch.length === 0) break;

        const results = await Promise.allSettled(
          batch.map((record) => publishRecord(record)),
        );
        for (const result of results) {
          if (result.status === "fulfilled" && result.value) {
            published++;
          }
        }

        if (batch.length < batchSize) break;
      }

      if (typeof store.countPending === "function") {
        try {
          const pending = await store.countPending();
          outboxPendingBacklog.set(pending, { service: serviceName });
        } catch (err) {
          logger.warn("Failed to compute outbox pending backlog", {
            serviceName,
            workerId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return published;
    };

    inFlight = run().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const start = (): void => {
    if (timer) return;
    stopped = false;

    timer = setInterval(() => {
      void sweepOnce().catch((err) => {
        logger.error("Outbox sweep tick failed", {
          serviceName,
          workerId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, intervalMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }

    void sweepOnce().catch((err) => {
      logger.error("Initial outbox sweep failed", {
        serviceName,
        workerId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  };

  const stop = async (): Promise<void> => {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (inFlight) {
      try {
        await inFlight;
      } catch {
        // Sweep errors are already logged; shutdown proceeds regardless.
      }
    }
  };

  const trigger = (): void => {
    if (stopped) return;
    void sweepOnce().catch((err) => {
      logger.error("Triggered outbox sweep failed", {
        serviceName,
        workerId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  };

  return { workerId, start, stop, sweepOnce, trigger, publishRecord };
}
