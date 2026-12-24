import assert from "node:assert";
import type {
  Kafka,
  Consumer,
  Producer,
  EachMessagePayload,
  ProducerRecord,
  ConsumerRunConfig,
} from "kafkajs";
import { createConsumer } from "../src/consumer.js";

async function runConsumerDlqTests(): Promise<void> {
  console.log("==================================================");
  console.log("🛡️ Kafka Consumer DLQ & Poison-Pill Test Suite");
  console.log("==================================================");

  let capturedEachMessage:
    | ((payload: EachMessagePayload) => Promise<void>)
    | null = null;
  const sentDlqMessages: Array<{ topic: string; messages: any[] }> = [];

  const invokeMessage = async (payload: EachMessagePayload): Promise<void> => {
    if (!capturedEachMessage) {
      throw new Error("Consumer run eachMessage must be registered");
    }
    await capturedEachMessage(payload);
  };

  // Mock Producer
  const mockProducer: Producer = {
    connect: async () => { },
    disconnect: async () => { },
    send: async (record: ProducerRecord) => {
      sentDlqMessages.push(record as any);
      return [];
    },
  } as unknown as Producer;

  // Mock Consumer
  const mockConsumer: Consumer = {
    connect: async () => { },
    disconnect: async () => { },
    subscribe: async () => { },
    run: async (config?: ConsumerRunConfig) => {
      capturedEachMessage = config?.eachMessage ?? null;
    },
  } as unknown as Consumer;

  // Mock Kafka Client
  const mockKafka: Kafka = {
    consumer: () => mockConsumer,
    producer: () => mockProducer,
  } as unknown as Kafka;

  try {
    // -------------------------------------------------------------------------
    // TEST 1: Happy Path Execution (No Retries, No DLQ)
    // -------------------------------------------------------------------------
    console.log("\n1. Testing happy path message consumption...");
    let handlerInvocations = 0;
    const testTopic = "order.created";

    const consumer = createConsumer(mockKafka, "test-order-group", {
      initialRetryDelayMs: 10, // Short delay for test speed
    });

    await consumer.subscribe([
      {
        topicName: testTopic,
        topicHandler: async (msg: { orderId?: string }) => {
          handlerInvocations++;
          assert.equal(msg.orderId, "ord_123");
        },
      },
    ]);

    assert.ok(
      capturedEachMessage,
      "Consumer run eachMessage must be registered",
    );

    // Simulate incoming message
    await invokeMessage({
      topic: testTopic,
      partition: 0,
      message: {
        key: Buffer.from("key_1"),
        value: Buffer.from(JSON.stringify({ orderId: "ord_123" })),
        headers: {},
        offset: "100",
        attributes: 0,
        timestamp: String(Date.now()),
      },

      heartbeat: async () => { },
      pause: () => () => { },
    });

    assert.equal(handlerInvocations, 1, "Handler must be called once");
    assert.equal(
      sentDlqMessages.length,
      0,
      "No DLQ message should be dispatched on success",
    );
    console.log(
      "  ✓ Happy path processed with zero retries and zero DLQ dispatch",
    );

    // -------------------------------------------------------------------------
    // TEST 2: Transient Error with Successful Retry
    // -------------------------------------------------------------------------
    console.log(
      "\n2. Testing transient error with successful retry backoff...",
    );
    let transientAttempts = 0;
    const transientTopic = "payment.successful";

    const consumerTransient = createConsumer(mockKafka, "test-payment-group", {
      maxRetries: 3,
      initialRetryDelayMs: 20,
    });

    await consumerTransient.subscribe([
      {
        topicName: transientTopic,
        topicHandler: async () => {
          transientAttempts++;
          if (transientAttempts < 2) {
            throw new Error("Transient DB connection timeout");
          }
        },
      },
    ]);

    await invokeMessage({
      topic: transientTopic,
      partition: 1,
      message: {
        key: null,
        value: Buffer.from(JSON.stringify({ sessionId: "cs_test_123" })),
        headers: {},
        offset: "205",
        attributes: 0,
        timestamp: String(Date.now()),
      },
      heartbeat: async () => { },
      pause: () => () => { },
    });

    assert.equal(
      transientAttempts,
      2,
      "Handler must retry and succeed on attempt 2",
    );
    assert.equal(
      sentDlqMessages.length,
      0,
      "No DLQ message should be dispatched on recovery",
    );
    console.log("  ✓ Transient failure recovered on attempt 2; offset cleared");

    // -------------------------------------------------------------------------
    // TEST 3: Terminal Failure Exhausting Retries -> Forwarded to DLQ
    // -------------------------------------------------------------------------
    console.log(
      "\n3. Testing terminal failure exceeding maxRetries routing to DLQ...",
    );
    let terminalAttempts = 0;
    const terminalTopic = "shipping.shipped";

    const consumerTerminal = createConsumer(mockKafka, "test-shipping-group", {
      maxRetries: 3,
      initialRetryDelayMs: 15,
      dlqTopicSuffix: ".dlq",
    });

    await consumerTerminal.subscribe([
      {
        topicName: terminalTopic,
        topicHandler: async () => {
          terminalAttempts++;
          throw new Error("Downstream service permanently unavailable");
        },
      },
    ]);

    await invokeMessage({
      topic: terminalTopic,
      partition: 2,
      message: {
        key: Buffer.from("ship_001"),
        value: Buffer.from(JSON.stringify({ shipmentId: "ship_001" })),
        headers: {},
        offset: "340",
        attributes: 0,
        timestamp: String(Date.now()),
      },
      heartbeat: async () => { },
      pause: () => () => { },
    });

    assert.equal(
      terminalAttempts,
      3,
      "Handler must retry up to maxRetries (3)",
    );
    assert.equal(
      sentDlqMessages.length,
      1,
      "Exactly one DLQ message must be emitted",
    );

    const dlqRecord = sentDlqMessages[0]!;
    assert.equal(
      dlqRecord.topic,
      "shipping.shipped.dlq",
      "Must route to topic.dlq",
    );
    assert.equal(
      dlqRecord.messages[0].headers["x-original-topic"],
      "shipping.shipped",
    );
    assert.equal(dlqRecord.messages[0].headers["x-attempt-count"], "3");
    assert.equal(dlqRecord.messages[0].headers["x-is-poison-pill"], "false");
    assert.equal(
      dlqRecord.messages[0].headers["x-error-message"],
      "Downstream service permanently unavailable",
    );
    console.log(
      "  ✓ Terminal failure exhausted 3 retries and dispatched to shipping.shipped.dlq",
    );

    // -------------------------------------------------------------------------
    // TEST 4: Poison-Pill Isolation (Malformed JSON Payload)
    // -------------------------------------------------------------------------
    console.log(
      "\n4. Testing poison-pill fast-fail on malformed JSON payload...",
    );
    sentDlqMessages.length = 0; // Clear
    let poisonHandlerCalled = false;
    const poisonTopic = "catalog.product.indexed";

    const consumerPoison = createConsumer(mockKafka, "test-catalog-group", {
      maxRetries: 3,
      initialRetryDelayMs: 20,
    });

    await consumerPoison.subscribe([
      {
        topicName: poisonTopic,
        topicHandler: async () => {
          poisonHandlerCalled = true;
        },
      },
    ]);

    // Send corrupted non-JSON payload
    await invokeMessage({
      topic: poisonTopic,
      partition: 0,
      message: {
        key: null,
        value: Buffer.from("{ malformed-corrupted-json-payload-not-closed"),
        headers: {},
        offset: "499",
        attributes: 0,
        timestamp: String(Date.now()),
      },
      heartbeat: async () => { },
      pause: () => () => { },
    });

    assert.equal(
      poisonHandlerCalled,
      false,
      "Handler must never be called for corrupted JSON payload",
    );
    assert.equal(
      sentDlqMessages.length,
      1,
      "Poison pill must be routed to DLQ immediately",
    );

    const poisonDlq = sentDlqMessages[0]!;
    assert.equal(poisonDlq.topic, "catalog.product.indexed.dlq");
    assert.equal(poisonDlq.messages[0].headers["x-attempt-count"], "1");
    assert.equal(poisonDlq.messages[0].headers["x-is-poison-pill"], "true");
    assert.equal(poisonDlq.messages[0].headers["x-error-name"], "SyntaxError");
    console.log(
      "  ✓ Poison pill fast-failed on attempt 1 directly to DLQ without stalling partition",
    );

    // -------------------------------------------------------------------------
    // TEST 5: Deterministic Schema Validation Poison-Pill
    // -------------------------------------------------------------------------
    console.log(
      "\n5. Testing deterministic schema decode error bypasses retries...",
    );
    sentDlqMessages.length = 0;
    let schemaAttempts = 0;
    const schemaTopic = "tax.calculation.completed";

    const consumerSchema = createConsumer(mockKafka, "test-tax-group", {
      maxRetries: 3,
      initialRetryDelayMs: 20,
    });

    await consumerSchema.subscribe([
      {
        topicName: schemaTopic,
        topicHandler: async () => {
          schemaAttempts++;
          const zodErr = new Error("Invalid schema fields");
          zodErr.name = "ZodError";
          throw zodErr;
        },
      },
    ]);

    await invokeMessage({
      topic: schemaTopic,
      partition: 1,
      message: {
        key: null,
        value: Buffer.from(JSON.stringify({ invalid: true })),
        headers: {},
        offset: "777",
        attributes: 0,
        timestamp: String(Date.now()),
      },
      heartbeat: async () => { },
      pause: () => () => { },
    });

    assert.equal(schemaAttempts, 1, "Deterministic ZodError must skip retries");
    assert.equal(
      sentDlqMessages.length,
      1,
      "Schema failure must route to DLQ immediately",
    );
    assert.equal(
      sentDlqMessages[0]!.messages[0].headers["x-error-name"],
      "ZodError",
    );
    assert.equal(
      sentDlqMessages[0]!.messages[0].headers["x-is-poison-pill"],
      "true",
    );
    console.log(
      "  ✓ Schema validation failure classified as poison pill; retries bypassed",
    );

    // -------------------------------------------------------------------------
    // TEST 6: DLQ Producer Failure MUST Propagate (Prevent Silent Offset Commit)
    // -------------------------------------------------------------------------
    console.log(
      "\n6. Testing DLQ producer failure propagates error instead of advancing offset...",
    );
    const failingDlqKafka: Kafka = {
      consumer: () => mockConsumer,
      producer: () =>
        ({
          connect: async () => { },
          disconnect: async () => { },
          send: async () => {
            throw new Error("Kafka broker unreachable during DLQ send");
          },
        }) as unknown as Producer,
    } as unknown as Kafka;

    const consumerDlqFail = createConsumer(
      failingDlqKafka,
      "test-dlq-fail-group",
      {
        maxRetries: 2,
        initialRetryDelayMs: 10,
      },
    );

    await consumerDlqFail.subscribe([
      {
        topicName: "order.dlq.fail",
        topicHandler: async () => {
          throw new Error("Downstream DB write failed");
        },
      },
    ]);

    await assert.rejects(
      () =>
        invokeMessage({
          topic: "order.dlq.fail",
          partition: 0,
          message: {
            key: Buffer.from("ord_999"),
            value: Buffer.from(JSON.stringify({ orderId: "ord_999" })),
            headers: {},
            offset: "900",
            attributes: 0,
            timestamp: String(Date.now()),
          },
          heartbeat: async () => { },
          pause: () => () => { },
        }),
      /Kafka broker unreachable during DLQ send/,
      "eachMessage MUST reject when DLQ publish fails so KafkaJS does not commit offset",
    );
    console.log(
      "  ✓ DLQ publish failure propagated out of eachMessage (offset protected)",
    );

    // -------------------------------------------------------------------------
    // TEST 7: DLQ Producer Failure on Malformed JSON Poison Pill MUST Propagate
    // -------------------------------------------------------------------------
    console.log(
      "\n7. Testing DLQ producer failure on malformed JSON poison pill propagates...",
    );
    await assert.rejects(
      () =>
        invokeMessage({
          topic: "order.dlq.fail",
          partition: 0,
          message: {
            key: null,
            value: Buffer.from("{bad-json-payload"),
            headers: {},
            offset: "901",
            attributes: 0,
            timestamp: String(Date.now()),
          },
          heartbeat: async () => { },
          pause: () => () => { },
        }),
      /Kafka broker unreachable during DLQ send/,
      "Poison-pill DLQ publish failure MUST reject so offset is not committed",
    );
    console.log("  ✓ Poison-pill DLQ failure propagated cleanly");

    // -------------------------------------------------------------------------
    // TEST 8: enableDlq: false MUST Propagate Failure (Never Silently Drop)
    // -------------------------------------------------------------------------
    console.log(
      "\n8. Testing enableDlq: false propagates handler failure instead of dropping...",
    );
    const consumerNoDlq = createConsumer(mockKafka, "test-no-dlq-group", {
      enableDlq: false,
      maxRetries: 1,
      initialRetryDelayMs: 5,
    });

    await consumerNoDlq.subscribe([
      {
        topicName: "payment.no_dlq",
        topicHandler: async () => {
          throw new Error("Critical handler failure without DLQ");
        },
      },
    ]);

    await assert.rejects(
      () =>
        invokeMessage({
          topic: "payment.no_dlq",
          partition: 0,
          message: {
            key: null,
            value: Buffer.from(JSON.stringify({ id: "pay_1" })),
            headers: {},
            offset: "902",
            attributes: 0,
            timestamp: String(Date.now()),
          },
          heartbeat: async () => { },
          pause: () => () => { },
        }),
      /Critical handler failure without DLQ/,
      "When enableDlq is false, handler error MUST propagate to prevent silent commit",
    );
    console.log("  ✓ enableDlq: false propagates error without silent drop");

    // -------------------------------------------------------------------------
    // TEST 9: Explicit Replay Policy (fromBeginning) & Dynamic RF Provisioning
    // -------------------------------------------------------------------------
    console.log(
      "\n9. Testing explicit fromBeginning policy and dynamic RF topic provisioning...",
    );
    const subscribeCalls: Array<{ topics: any; fromBeginning?: boolean }> = [];
    const createdTopicSpecs: any[] = [];

    const provisioningMockKafka: Kafka = {
      consumer: () =>
        ({
          connect: async () => { },
          disconnect: async () => { },
          subscribe: async (cfg: any) => {
            subscribeCalls.push(cfg);
          },
          run: async (config?: ConsumerRunConfig) => {
            capturedEachMessage = config?.eachMessage ?? null;
          },
        }) as unknown as Consumer,
      producer: () => mockProducer,
      admin: () =>
        ({
          connect: async () => { },
          disconnect: async () => { },
          listTopics: async () => [],
          describeCluster: async () => ({
            brokers: [
              { nodeId: 1, host: "b1", port: 9092 },
              { nodeId: 2, host: "b2", port: 9092 },
              { nodeId: 3, host: "b3", port: 9092 },
            ],
          }),
          createTopics: async (req: any) => {
            createdTopicSpecs.push(...req.topics);
            return true;
          },
        }) as any,
    } as unknown as Kafka;

    const prevRf = process.env.KAFKA_REPLICATION_FACTOR;
    const prevIsr = process.env.KAFKA_MIN_INSYNC_REPLICAS;
    delete process.env.KAFKA_REPLICATION_FACTOR;
    delete process.env.KAFKA_MIN_INSYNC_REPLICAS;

    try {
      const rfConsumer = createConsumer(
        provisioningMockKafka,
        "test-rf-policy-group",
        {
          autoCreateTopics: true,
        },
      );
      await rfConsumer.subscribe([
        { topicName: "order.created", topicHandler: async () => { } },
        {
          topicName: "catalog.backfill",
          fromBeginning: true,
          topicHandler: async () => { },
        },
      ]);

      assert.equal(createdTopicSpecs.length, 2, "Both missing topics created");
      for (const spec of createdTopicSpecs) {
        assert.equal(
          spec.replicationFactor,
          3,
          `Topic ${spec.topic} must use dynamic RF=3 on 3-broker cluster (never hardcoded RF=1)`,
        );
        const configMap = new Map<string, string>(
          (spec.configEntries ?? []).map((entry: any) => [
            entry.name,
            entry.value,
          ]),
        );
        assert.equal(
          configMap.get("min.insync.replicas"),
          "2",
          `Topic ${spec.topic} must enforce min.insync.replicas=2 at RF=3`,
        );
        assert.ok(
          configMap.has("retention.ms"),
          `Topic ${spec.topic} must apply tiered retention.ms budget`,
        );
        assert.equal(
          configMap.get("cleanup.policy"),
          "delete",
          `Topic ${spec.topic} must use delete cleanup policy`,
        );
      }

      const replayTrueCall = subscribeCalls.find(
        (c) => c.fromBeginning === true,
      );
      const replayFalseCall = subscribeCalls.find(
        (c) => c.fromBeginning === false,
      );
      assert.deepEqual(
        replayTrueCall?.topics,
        ["catalog.backfill"],
        "Only explicit replay topic subscribes with fromBeginning: true",
      );
      assert.deepEqual(
        replayFalseCall?.topics,
        ["order.created"],
        "Default business consumer topic subscribes with fromBeginning: false",
      );

      // Verify autoCreateTopics: false fails clearly when required topics are absent
      const strictProdConsumer = createConsumer(
        provisioningMockKafka,
        "test-strict-prod-group",
        { autoCreateTopics: false },
      );
      await assert.rejects(
        () =>
          strictProdConsumer.subscribe([
            { topicName: "unprovisioned.topic", topicHandler: async () => { } },
          ]),
        /Missing required Kafka topics.*unprovisioned\.topic/,
        "Consumer with autoCreateTopics: false must fail clearly on missing topics",
      );
    } finally {
      if (prevRf !== undefined) process.env.KAFKA_REPLICATION_FACTOR = prevRf;
      if (prevIsr !== undefined)
        process.env.KAFKA_MIN_INSYNC_REPLICAS = prevIsr;
    }
    console.log(
      "  ✓ Dynamic RF=3 + min.insync.replicas=2, strict production missing-topic check, and explicit fromBeginning verified",
    );

    console.log("\n==================================================");
    console.log("🎉 All Kafka Consumer DLQ & Poison-Pill Tests Passed!");
    console.log("==================================================");
  } finally {
  }
}

runConsumerDlqTests().catch((err: unknown) => {
  console.error("Test failed with error:", err);
  process.exit(1);
});
