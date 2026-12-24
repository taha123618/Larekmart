import assert from "node:assert/strict";
import { InMemoryPaymentLedgerStore } from "../src/db/payment-ledger.store.js";
import { publishPaymentEventDurably } from "../src/outbox/payment-redis-outbox.js";
import { sweepPaymentDbOutbox } from "../src/outbox/payment-db-outbox.js";
import type { PaymentKafkaProducerLike } from "../src/outbox/payment-db-outbox.js";
import { redis } from "../src/utils/redis.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function createProducer() {
  const sent: Array<{ topic: string; key?: string; value: unknown }> = [];
  let down = false;
  const producer: PaymentKafkaProducerLike = {
    async send(topic, message, options) {
      if (down) throw new Error("Kafka broker unavailable");
      sent.push({ topic, key: options?.key, value: message.value });
    },
  };
  return {
    producer,
    sent,
    setDown(value: boolean) {
      down = value;
    },
  };
}

async function runPaymentInboxOutboxTests(): Promise<void> {
  console.log("==================================================");
  console.log("💳 Payment Durable Inbox & Transactional Outbox Suite");
  console.log("==================================================");

  try {
    // -------------------------------------------------------------------------
    // 1. Durable inbox claim, duplicate replay, in-flight rejection & fencing
    // -------------------------------------------------------------------------
    console.log("\n1. Testing durable webhook inbox claim fencing...");
    {
      const store = new InMemoryPaymentLedgerStore();

      const c1 = await store.claimWebhookEvent(
        "stripe",
        "evt_fence_1",
        "tok-a",
        {
          leaseTtlMs: 10_000,
        },
      );
      assert.equal(c1.outcome, "ACQUIRED");
      assert.equal(c1.claimToken, "tok-a");

      const inFlight = await store.claimWebhookEvent(
        "stripe",
        "evt_fence_1",
        "tok-b",
        { leaseTtlMs: 10_000 },
      );
      assert.equal(inFlight.outcome, "IN_FLIGHT");

      assert.equal(
        await store.completeWebhookEvent("stripe", "evt_fence_1", "tok-b"),
        false,
        "Non-owning token must not complete the inbox claim",
      );
      assert.equal(
        await store.completeWebhookEvent("stripe", "evt_fence_1", "tok-a"),
        true,
        "Owning token must complete the inbox claim",
      );
      assert.equal(
        (await store.claimWebhookEvent("stripe", "evt_fence_1", "tok-c"))
          .outcome,
        "DUPLICATE",
        "Completed event must be reported as duplicate",
      );

      // Stale claim takeover is fenced against the original owner (minimum
      // lease resolution is 1000ms).
      const stale = await store.claimWebhookEvent(
        "stripe",
        "evt_fence_stale",
        "tok-old",
        { leaseTtlMs: 1000 },
      );
      assert.equal(stale.outcome, "ACQUIRED");
      await sleep(1200);
      const takeover = await store.claimWebhookEvent(
        "stripe",
        "evt_fence_stale",
        "tok-new",
        { leaseTtlMs: 1000 },
      );
      assert.equal(takeover.outcome, "ACQUIRED");
      assert.equal(
        await store.completeWebhookEvent(
          "stripe",
          "evt_fence_stale",
          "tok-old",
        ),
        false,
        "Stale owner must be fenced out after takeover",
      );
      assert.equal(
        await store.completeWebhookEvent(
          "stripe",
          "evt_fence_stale",
          "tok-new",
        ),
        true,
      );

      // Release only succeeds for the current owner and allows a retry
      const r1 = await store.claimWebhookEvent(
        "stripe",
        "evt_release",
        "tok-1",
        {
          leaseTtlMs: 10_000,
        },
      );
      assert.equal(r1.outcome, "ACQUIRED");
      assert.equal(
        await store.releaseWebhookEventClaim(
          "stripe",
          "evt_release",
          "tok-wrong",
          "boom",
        ),
        false,
      );
      assert.equal(
        await store.releaseWebhookEventClaim(
          "stripe",
          "evt_release",
          "tok-1",
          "boom",
        ),
        true,
      );
      const retried = await store.claimWebhookEvent(
        "stripe",
        "evt_release",
        "tok-2",
        { leaseTtlMs: 10_000 },
      );
      assert.equal(retried.outcome, "ACQUIRED");
      console.log(
        "  ✓ Inbox claim, duplicate, in-flight, stale takeover, and fenced complete/release verified",
      );
    }

    // -------------------------------------------------------------------------
    // 2. Transactional outbox: idempotent enqueue + immediate publish
    // -------------------------------------------------------------------------
    console.log("\n2. Testing idempotent outbox enqueue and publish...");
    {
      const store = new InMemoryPaymentLedgerStore();
      const { producer, sent } = createProducer();

      const first = await publishPaymentEventDurably(
        "payment.successful",
        { sessionId: "cs_outbox_1", amount: 5000 },
        "cs_outbox_1",
        {
          store,
          kafkaProducer: producer,
          eventKey: "stripe:evt_outbox_1:payment.successful",
        },
      );
      assert.equal(first, "published");
      assert.equal(sent.length, 1);

      const repeat = await publishPaymentEventDurably(
        "payment.successful",
        { sessionId: "cs_outbox_1", amount: 5000 },
        "cs_outbox_1",
        {
          store,
          kafkaProducer: producer,
          eventKey: "stripe:evt_outbox_1:payment.successful",
        },
      );
      assert.equal(repeat, "published");
      assert.equal(
        sent.length,
        1,
        "Re-enqueuing the same event key must not publish a duplicate",
      );
      console.log(
        "  ✓ Outbox deduplicates by event key and immediately publishes",
      );
    }

    // -------------------------------------------------------------------------
    // 3. Kafka outage leaves event PENDING; sweeper relays after recovery
    // -------------------------------------------------------------------------
    console.log("\n3. Testing Kafka outage retry through PostgreSQL outbox...");
    {
      const store = new InMemoryPaymentLedgerStore();
      const { producer, sent, setDown } = createProducer();
      setDown(true);

      const queued = await publishPaymentEventDurably(
        "payment.refund.succeeded",
        { returnId: "ret_outbox_1", orderId: "ord_outbox_1" },
        "ret_outbox_1",
        {
          store,
          kafkaProducer: producer,
          eventKey: "refund:ret_outbox_1",
          retryDelayMs: 0,
        },
      );
      assert.equal(queued, "queued");
      assert.equal(sent.length, 0);

      const failedSweep = await sweepPaymentDbOutbox(10, {
        store,
        kafkaProducer: producer,
        retryDelayMs: 0,
      });
      assert.equal(failedSweep.claimed, 1);
      assert.equal(failedSweep.published, 0);
      assert.equal(failedSweep.retried, 1);
      assert.equal(failedSweep.deadLettered, 0);

      setDown(false);
      const recoveredSweep = await sweepPaymentDbOutbox(10, {
        store,
        kafkaProducer: producer,
        retryDelayMs: 0,
      });
      assert.equal(recoveredSweep.claimed, 1);
      assert.equal(recoveredSweep.published, 1);
      assert.equal(sent.length, 1);
      assert.equal(sent[0]?.topic, "payment.refund.succeeded");
      assert.deepEqual(sent[0]?.value, {
        returnId: "ret_outbox_1",
        orderId: "ord_outbox_1",
      });

      const emptySweep = await sweepPaymentDbOutbox(10, {
        store,
        kafkaProducer: producer,
      });
      assert.equal(emptySweep.claimed, 0);
      console.log(
        "  ✓ Kafka outage queues durably in DB and sweeper relays after recovery",
      );
    }

    // -------------------------------------------------------------------------
    // 4. Max-attempt poison-pill dead-lettering
    // -------------------------------------------------------------------------
    console.log(
      "\n4. Testing poison-pill dead-lettering after max attempts...",
    );
    {
      const store = new InMemoryPaymentLedgerStore();
      const { producer, setDown } = createProducer();
      setDown(true);

      const queued = await publishPaymentEventDurably(
        "payment.dispute.created",
        { stripeDisputeId: "dp_poison_1" },
        "dp_poison_1",
        {
          store,
          kafkaProducer: producer,
          eventKey: "dispute:dp_poison_1",
          maxAttempts: 2,
          retryDelayMs: 0,
        },
      );
      assert.equal(queued, "queued");

      const sweep = await sweepPaymentDbOutbox(10, {
        store,
        kafkaProducer: producer,
        retryDelayMs: 0,
      });
      assert.equal(sweep.claimed, 1);
      assert.equal(sweep.deadLettered, 1);
      assert.equal(sweep.retried, 0);
      assert.equal(sweep.published, 0);

      await assert.rejects(
        () =>
          publishPaymentEventDurably(
            "payment.dispute.created",
            { stripeDisputeId: "dp_poison_1" },
            "dp_poison_1",
            {
              store,
              kafkaProducer: producer,
              eventKey: "dispute:dp_poison_1",
            },
          ),
        /dead-lettered/i,
        "Re-publishing a dead-lettered event must surface the failure",
      );
      console.log(
        "  ✓ Events exceeding maxAttempts are dead-lettered and never silently dropped",
      );
    }

    console.log(
      "\n==================================================\n🎉 All Payment Inbox/Outbox Regression Tests Passed\n==================================================",
    );
  } finally {
    await redis.close().catch(() => { });
  }
}

runPaymentInboxOutboxTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("❌ Payment inbox/outbox regression tests failed:", err);
    process.exit(1);
  });
