import assert from "node:assert/strict";
import { getSharedMetricsRegistry } from "@repo/monitoring";
import {
  buildOutboxEvent,
  createOutboxRelay,
  derivePartitionKey,
  type ClaimOutboxBatchParams,
  type OutboxEventRecord,
  type OutboxStore,
} from "../src/outbox";

console.log("Starting Transactional Outbox relay tests...");

class InMemoryOutboxStore implements OutboxStore {
  public rows = new Map<string, OutboxEventRecord>();
  public failedMarks: Array<{
    id: string;
    error: string;
    retryDelayMs: number;
  }> = [];
  public publishedIds: string[] = [];
  public claimCalls = 0;

  constructor(
    private readonly leaseableIds: string[],
    private readonly maxAttempts = 3,
  ) {}

  seed(record: Omit<OutboxEventRecord, "attempts" | "maxAttempts" | "status">) {
    this.rows.set(record.id, {
      ...record,
      status: "PENDING",
      attempts: 0,
      maxAttempts: this.maxAttempts,
    });
  }

  async claimBatch({
    batchSize,
    workerId,
  }: ClaimOutboxBatchParams): Promise<OutboxEventRecord[]> {
    this.claimCalls++;
    const now = Date.now();
    const claimed: OutboxEventRecord[] = [];

    for (const id of this.leaseableIds) {
      if (claimed.length >= batchSize) break;
      const row = this.rows.get(id);
      if (!row) continue;

      const leaseActive =
        row.status === "PROCESSING" &&
        row.lockedUntil instanceof Date &&
        row.lockedUntil.getTime() > now;
      if (row.status !== "PENDING" && !leaseActive) continue;

      row.status = "PROCESSING";
      row.lockedBy = workerId;
      row.lockedUntil = new Date(now + 30_000);
      row.attempts += 1;
      claimed.push(row);
    }

    return claimed;
  }

  async markPublished({
    id,
    workerId,
  }: {
    id: string;
    workerId: string;
  }): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.status !== "PROCESSING" || row.lockedBy !== workerId) {
      return false;
    }
    row.status = "PUBLISHED";
    row.lockedBy = null;
    row.lockedUntil = null;
    row.publishedAt = new Date();
    this.publishedIds.push(id);
    return true;
  }

  async markFailed({
    id,
    workerId,
    error,
    retryDelayMs,
  }: {
    id: string;
    workerId: string;
    error: string;
    retryDelayMs: number;
  }): Promise<void> {
    const row = this.rows.get(id);
    if (!row || row.lockedBy !== workerId) return;
    this.failedMarks.push({ id, error, retryDelayMs });
    row.lastError = error;
    row.lockedBy = null;
    row.lockedUntil = null;
    row.status = row.attempts >= row.maxAttempts ? "FAILED" : "PENDING";
  }

  async countPending(): Promise<number> {
    let pending = 0;
    for (const row of this.rows.values()) {
      if (row.status === "PENDING" || row.status === "PROCESSING") pending++;
    }
    return pending;
  }
}

// 1. buildOutboxEvent derives envelope, partition key, and correlation headers
{
  const envelope = buildOutboxEvent({
    topic: "commission.accrued",
    payload: { orderId: "ord_123", sellerId: "seller_9", amount: 10 },
  });

  assert.ok(envelope.id.startsWith("ob_"), "Generated id must use ob_ prefix");
  assert.equal(envelope.partitionKey, "ord_123");
  assert.equal(envelope.headers["x-event-id"], envelope.id);
  assert.equal(envelope.headers["x-outbox-mechanism"], "polling");
  assert.equal(envelope.topic, "commission.accrued");

  const explicit = buildOutboxEvent({
    topic: "custom.topic",
    payload: { unrelated: true },
    partitionKey: "key_1",
    eventId: "fixed-id",
  });
  assert.equal(explicit.id, "fixed-id");
  assert.equal(explicit.partitionKey, "key_1");
  assert.equal(derivePartitionKey({ nothing: 1 }), null);
  console.log("  ✓ Outbox envelope builds deterministic id/partition/headers");
}

// 2. Relay publishes claimed rows and marks them published
{
  const store = new InMemoryOutboxStore(["ob_1", "ob_2"]);
  store.seed({
    id: "ob_1",
    topic: "commission.accrued",
    payload: { orderId: "ord_1" },
    partitionKey: "ord_1",
  });
  store.seed({
    id: "ob_2",
    topic: "commission.adjusted",
    payload: { orderId: "ord_2" },
    partitionKey: "ord_2",
  });

  const sent: Array<{ topic: string; message: unknown; options: unknown }> = [];
  const relay = createOutboxRelay({
    serviceName: "test-service",
    store,
    workerId: "worker-a",
    producer: {
      send: async (topic: string, message: unknown, options?: unknown) => {
        sent.push({ topic, message, options });
      },
    } as any,
  });

  const published = await relay.sweepOnce();
  assert.equal(published, 2);
  assert.equal(store.publishedIds.length, 2);
  assert.equal(sent.length, 2);
  assert.equal(sent[0]!.topic, "commission.accrued");
  assert.deepEqual(sent[0]!.message, {
    value: { orderId: "ord_1" },
  });
  const options = sent[0]!.options as {
    key?: string;
    headers?: Record<string, string>;
  };
  assert.equal(options.key, "ord_1");
  assert.equal(options.headers?.["x-event-id"], "ob_1");
  assert.equal(options.headers?.["x-outbox-service"], "test-service");
  assert.equal(store.rows.get("ob_1")?.status, "PUBLISHED");
  console.log(
    "  ✓ Relay publishes claimed rows, injects headers, marks PUBLISHED",
  );
}

// 3. Publish failure schedules a retry, terminal failure marks FAILED
{
  const store = new InMemoryOutboxStore(["ob_fail"], 2);
  store.seed({
    id: "ob_fail",
    topic: "vendor.payout.completed",
    payload: { payoutRequestId: "req_1" },
    partitionKey: "req_1",
  });

  let attempts = 0;
  const relay = createOutboxRelay({
    serviceName: "test-service",
    store,
    workerId: "worker-a",
    retryDelayMs: 1234,
    producer: {
      send: async () => {
        attempts++;
        throw new Error("broker unavailable");
      },
    } as any,
  });

  const first = await relay.sweepOnce();
  assert.equal(first, 0);
  assert.equal(store.rows.get("ob_fail")?.status, "PENDING");
  assert.equal(store.failedMarks[0]?.retryDelayMs, 1234);
  assert.match(store.failedMarks[0]?.error ?? "", /broker unavailable/);

  const exported = getSharedMetricsRegistry().toPrometheus();
  assert.match(
    exported,
    /outbox_events_failed_total\{service="test-service"\} 1/,
    "Failed publish must increment outbox_events_failed_total{service}",
  );
  assert.match(
    exported,
    /outbox_pending_backlog\{service="test-service"\} 1/,
    "Relay sweep must refresh outbox_pending_backlog{service}",
  );

  const second = await relay.sweepOnce();
  assert.equal(second, 0);
  assert.equal(store.rows.get("ob_fail")?.status, "FAILED");
  assert.equal(attempts, 2);
  const afterDeadLetter = getSharedMetricsRegistry().toPrometheus();
  assert.match(
    afterDeadLetter,
    /outbox_events_failed_total\{service="test-service"\} 2/,
  );
  assert.match(
    afterDeadLetter,
    /outbox_pending_backlog\{service="test-service"\} 0/,
    "Dead-lettered rows must no longer count as pending backlog",
  );
  console.log(
    "  ✓ Failed publishes retry with backoff and dead-letter at maxAttempts",
  );
}

// 4. Superseded lease does not crash and preserves retry semantics
{
  const store = new InMemoryOutboxStore(["ob_lease"]);
  store.seed({
    id: "ob_lease",
    topic: "vendor.escrow.released",
    payload: { vendorId: "v_1" },
    partitionKey: "v_1",
  });

  const relay = createOutboxRelay({
    serviceName: "test-service",
    store,
    workerId: "worker-a",
    producer: {
      send: async () => {
        // Simulate another worker stealing the lease before markPublished.
        const row = store.rows.get("ob_lease");
        if (row) row.lockedBy = "worker-b";
      },
    } as any,
  });

  const published = await relay.sweepOnce();
  // Kafka publish succeeded, so it still counts as published; markPublished returns false without throwing.
  assert.equal(published, 1);
  assert.equal(store.rows.get("ob_lease")?.status, "PROCESSING");
  console.log("  ✓ Superseded lease handled gracefully without crashing relay");
}

// 5. Concurrent sweeps coalesce and stop() awaits in-flight work
{
  const store = new InMemoryOutboxStore(["ob_drain"]);
  store.seed({
    id: "ob_drain",
    topic: "dispute.created",
    payload: { disputeId: "d_1" },
    partitionKey: "d_1",
  });

  let releasePublish: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => {
    releasePublish = resolve;
  });

  const relay = createOutboxRelay({
    serviceName: "test-service",
    store,
    workerId: "worker-a",
    producer: {
      send: async () => {
        await gate;
      },
    } as any,
  });

  const sweepA = relay.sweepOnce();
  const sweepB = relay.sweepOnce();
  await Promise.resolve();
  releasePublish!();
  const [countA, countB] = await Promise.all([sweepA, sweepB]);
  assert.equal(countA, 1);
  assert.equal(countB, 1);
  assert.equal(
    store.claimCalls,
    1,
    "Concurrent sweeps should coalesce onto one claim",
  );

  await relay.stop();
  console.log(
    "  ✓ Concurrent sweeps coalesce and stop settles in-flight drain",
  );
}

console.log("ALL TRANSACTIONAL OUTBOX TESTS PASSED");
