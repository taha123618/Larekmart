import {
  createMysqlOutboxExecutor,
  createMysqlOutboxStore,
  createOutboxRelay,
  enqueueMysqlOutboxEvent,
  type OutboxEventEnvelope,
  type OutboxEventInput,
  type OutboxRelay,
  type OutboxSqlExecutor,
} from "@repo/kafka";
import { getPool } from "../db/connection.js";
import { producer } from "../utils/kafka.js";

// Resolve the pool lazily so a pool recreated after `closeDatabase()` is used.
const executor: OutboxSqlExecutor = {
  query: (sql, params) =>
    createMysqlOutboxExecutor(getPool()).query(sql, params),
  transaction: (fn) => createMysqlOutboxExecutor(getPool()).transaction!(fn),
};

export const taxOutboxRelay: OutboxRelay = createOutboxRelay({
  serviceName: "tax-service",
  store: createMysqlOutboxStore(executor),
  producer,
  intervalMs: Number(process.env.TAX_OUTBOX_INTERVAL_MS ?? 2_000),
  batchSize: Number(process.env.TAX_OUTBOX_BATCH_SIZE ?? 50),
  leaseMs: Number(process.env.TAX_OUTBOX_LEASE_MS ?? 30_000),
  retryDelayMs: Number(process.env.TAX_OUTBOX_RETRY_DELAY_MS ?? 5_000),
});

export function startTaxOutboxRelay(): void {
  if (process.env.NODE_ENV === "test") return;
  taxOutboxRelay.start();
}

export function stopTaxOutboxRelay(): Promise<void> {
  return taxOutboxRelay.stop();
}

/** Durably enqueues a tax lifecycle event and nudges the polling relay. */
export async function enqueueTaxOutboxEvent(
  input: OutboxEventInput,
): Promise<OutboxEventEnvelope> {
  const envelope = await enqueueMysqlOutboxEvent(executor, input);
  if (process.env.NODE_ENV !== "test") taxOutboxRelay.trigger();
  return envelope;
}
