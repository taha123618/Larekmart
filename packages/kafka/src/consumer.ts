import type { Kafka, Consumer, Producer } from "kafkajs";
import {
  createLogger,
  captureError,
  measureAsync,
  extractTraceContext,
  runWithTraceContext,
  createCounter,
  createGauge,
  getSharedMetricsRegistry,
} from "@repo/monitoring";
import {
  getTopicPartitionCount,
  getTopicReplicationFactor,
  getTopicConfigEntries,
} from "./init-topics.js";
import { schemaRegistry } from "./schema-registry/client.js";

// Infrastructure metrics exposed automatically on every service `/metrics`
// endpoint via the shared registry (event age, consumption, DLQ routing).
const kafkaConsumerMetrics = getSharedMetricsRegistry();
const kafkaConsumerEventsTotal = createCounter(
  kafkaConsumerMetrics,
  "kafka_consumer_events_total",
  "Total Kafka messages consumed, partitioned by topic and consumer group",
);
const kafkaConsumerDlqMessagesTotal = createCounter(
  kafkaConsumerMetrics,
  "kafka_consumer_dlq_messages_total",
  "Total Kafka messages routed to a dead-letter queue",
);
const kafkaConsumerEventAgeSeconds = createGauge(
  kafkaConsumerMetrics,
  "kafka_consumer_event_age_seconds",
  "Age of the most recently consumed Kafka event (now - event timestamp)",
);

/** Delay before the first retry during consumer connect/subscribe; doubles on every attempt. */
const RETRY_BASE_DELAY_MS = 2_000;
/** Upper bound so a permanently down broker does not back off into a hang. */
const RETRY_MAX_DELAY_MS = 30_000;
/** Total retry budget for broker operations during cluster elections and cold monorepo boot. */
const RETRY_MAX_ATTEMPTS = 8;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface KafkaMessageMeta {
  headers: Record<string, string>;
  topic: string;
  partition: number;
  offset: string;
  key?: string;
}

export interface ConsumerRetryOptions {
  /**
   * Whether to route failed messages to `<topic>.dlq` upon terminal failure.
   * Defaults to `true`.
   */
  enableDlq?: boolean;
  /**
   * Maximum handler execution retries before terminal DLQ routing.
   * Defaults to `3`.
   */
  maxRetries?: number;
  /**
   * Initial backoff delay for handler retries in milliseconds.
   * Defaults to `1000`.
   */
  initialRetryDelayMs?: number;
  /**
   * Exponential backoff multiplier.
   * Defaults to `2`.
   */
  backoffMultiplier?: number;
  /**
   * Suffix appended to topic name for dead-letter queue.
   * Defaults to `".dlq"`.
   */
  dlqTopicSuffix?: string;
  /**
   * Explicit replay setting for new consumer groups without committed offsets.
   * Defaults to `false` (or `true` when `KAFKA_FROM_BEGINNING=true`) so side-effecting
   * business consumers do not accidentally replay historical events. Operational
   * replay or read-model backfill consumers should opt in explicitly.
   */
  fromBeginning?: boolean;
  /**
   * Controls whether the consumer may auto-create missing topics on startup.
   * Defaults to `false` when `NODE_ENV=production` (requiring topics to be provisioned
   * via `init-topics` or Strimzi `KafkaTopic` manifests) and `true` in non-production
   * environments, unless overridden via `KAFKA_AUTO_CREATE_TOPICS`.
   */
  autoCreateTopics?: boolean;
}

export interface KafkaBatchItem<T = unknown> {
  topic: string;
  partition: number;
  offset: string;
  key?: Buffer | string | null;
  value: T;
  rawPayload: string;
  timestamp: string;
  headers: Record<string, string | undefined>;
}

export interface KafkaBatchConsumerConfig<T = unknown> {
  topicName: string;
  batchSize?: number;
  /** Optional per-topic override for `fromBeginning` replay behavior. */
  fromBeginning?: boolean;
  topicHandler: (batch: KafkaBatchItem<T>[]) => Promise<void>;
}

/**
 * Identifies deterministic poison pills (e.g. malformed JSON or schema validation failures)
 * that should bypass retry loops and route immediately to the DLQ.
 */
function isPoisonPill(error: unknown): boolean {
  if (error instanceof SyntaxError) {
    return true; // Malformed JSON payload
  }
  if (error && typeof error === "object" && "name" in error) {
    const errName = String(error.name);
    if (errName === "ZodError" || errName === "ValidationError") {
      return true; // Schema decoding failure
    }
  }
  return false;
}

export const createConsumer = (
  kafka: Kafka,
  groupId: string,
  options: ConsumerRetryOptions = {},
) => {
  const logger = createLogger(`kafka-consumer:${groupId}`);
  const consumer: Consumer = kafka.consumer({
    groupId,
    retry: {
      retries: 8,
      initialRetryTime: 300,
      maxRetryTime: 30_000,
    },
    sessionTimeout: 45_000,
    rebalanceTimeout: 60_000,
    heartbeatInterval: 5_000,
    maxBytesPerPartition: 1_048_576,
  });

  const {
    enableDlq = true,
    maxRetries = 3,
    initialRetryDelayMs = 1_000,
    backoffMultiplier = 2,
    dlqTopicSuffix = ".dlq",
    fromBeginning: defaultFromBeginning = process.env.KAFKA_FROM_BEGINNING ===
      "true",
    autoCreateTopics = process.env.KAFKA_AUTO_CREATE_TOPICS === "true"
      ? true
      : process.env.KAFKA_AUTO_CREATE_TOPICS === "false"
        ? false
        : process.env.NODE_ENV !== "production",
  } = options;

  let dlqProducer: Producer | null = null;
  let dlqProducerPromise: Promise<Producer> | null = null;

  const getDlqProducer = async (): Promise<Producer> => {
    if (dlqProducer) {
      return dlqProducer;
    }
    if (!dlqProducerPromise) {
      dlqProducerPromise = (async () => {
        const nextProducer = kafka.producer({
          allowAutoTopicCreation: autoCreateTopics,
        });
        await nextProducer.connect();
        dlqProducer = nextProducer;
        logger.info(`Kafka DLQ producer connected for group [${groupId}]`);
        return nextProducer;
      })().catch((err) => {
        dlqProducerPromise = null;
        throw err;
      });
    }
    return dlqProducerPromise;
  };

  /**
   * Durably persists a failed message to `<topic><dlqTopicSuffix>`.
   *
   * CRITICAL DURABILITY INVARIANT:
   * - Never swallows DLQ publish errors and never returns silently when DLQ is disabled.
   * - Propagates errors to the caller (`eachMessage` / `eachBatch`) so KafkaJS NEVER
   *   commits offsets for messages that were neither processed nor persisted to the DLQ.
   */
  const dispatchToDlq = async (params: {
    topic: string;
    partition: number;
    offset: string;
    key?: Buffer | string | null;
    rawPayload: string;
    error: unknown;
    attemptCount: number;
    isPoisonPill: boolean;
  }): Promise<void> => {
    if (!enableDlq) {
      logger.error(
        `DLQ is disabled for group [${groupId}]; propagating failure for [${params.topic}] offset ${params.offset} so offset is not committed`,
      );
      throw params.error instanceof Error
        ? params.error
        : new Error(String(params.error));
    }

    const dlqTopic = `${params.topic}${dlqTopicSuffix}`;
    const errorMessage =
      params.error instanceof Error
        ? params.error.message
        : String(params.error);
    const errorName =
      params.error instanceof Error ? params.error.name : "UnknownError";
    const errorStack =
      params.error instanceof Error && params.error.stack
        ? params.error.stack.slice(0, 1000)
        : "";

    try {
      const producer = await getDlqProducer();
      await producer.send({
        topic: dlqTopic,
        messages: [
          {
            key: params.key ?? undefined,
            value: params.rawPayload,
            headers: {
              "x-original-topic": params.topic,
              "x-original-partition": String(params.partition),
              "x-original-offset": params.offset,
              "x-consumer-group": groupId,
              "x-error-message": errorMessage,
              "x-error-name": errorName,
              "x-error-stack": errorStack,
              "x-attempt-count": String(params.attemptCount),
              "x-is-poison-pill": String(params.isPoisonPill),
              "x-failed-at": new Date().toISOString(),
            },
          },
        ],
      });

      kafkaConsumerDlqMessagesTotal.inc({
        topic: params.topic,
        group: groupId,
      });
      logger.warn(`Forwarded message to DLQ topic [${dlqTopic}]`, {
        originalTopic: params.topic,
        partition: params.partition,
        offset: params.offset,
        attemptCount: params.attemptCount,
        isPoisonPill: params.isPoisonPill,
        error: errorMessage,
      });
    } catch (dlqErr) {
      captureError(dlqErr, {
        serviceName: `kafka-consumer:${groupId}`,
        logger,
        context: `consumer.dlq_dispatch_failed:${params.topic}`,
      });
      throw dlqErr;
    }
  };

  const retry = async <T>(
    operation: () => Promise<T>,
    context: string,
  ): Promise<T> => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= RETRY_MAX_ATTEMPTS; attempt++) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        if (attempt === RETRY_MAX_ATTEMPTS) break;
        const delay = Math.min(
          RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
          RETRY_MAX_DELAY_MS,
        );
        logger.warn(
          `Kafka consumer ${context} failed (attempt ${attempt}/${RETRY_MAX_ATTEMPTS}); retrying in ${delay}ms`,
          { error: String(error) },
        );
        await sleep(delay);
      }
    }
    throw lastError;
  };

  const ensureTopicsExist = async (topicNames: string[]) => {
    if (typeof (kafka as any).admin !== "function") return;
    const admin = kafka.admin();
    let connected = false;
    try {
      await admin.connect();
      connected = true;

      const existingTopics = await admin.listTopics();
      const existingSet = new Set(existingTopics);
      const existingNormalized = new Set(
        existingTopics.map((t) => t.replace(/\./g, "_")),
      );
      const missingTopics = topicNames.filter(
        (t) =>
          !existingSet.has(t) && !existingNormalized.has(t.replace(/\./g, "_")),
      );

      if (missingTopics.length === 0) return;

      if (!autoCreateTopics) {
        throw new Error(
          `Missing required Kafka topics for group [${groupId}] with autoCreateTopics disabled: ${missingTopics.join(", ")}. Provision topics via @repo/kafka topics:init or Strimzi KafkaTopic manifests.`,
        );
      }

      // Match central initializer replication & ISR policy instead of hardcoding RF=1
      let brokerCount = 1;
      if (typeof (admin as any).describeCluster === "function") {
        try {
          const cluster = await admin.describeCluster();
          brokerCount = Math.max(1, cluster.brokers.length);
        } catch (clusterErr) {
          logger.warn(
            `Could not describe Kafka cluster (${String(clusterErr)}); defaulting brokerCount=1`,
          );
        }
      }

      const replicationFactor = getTopicReplicationFactor(brokerCount);

      logger.info(
        `Auto-creating missing topics before consumer subscribe (brokers=${brokerCount}, rf=${replicationFactor}): ${missingTopics.join(", ")}`,
      );
      await admin.createTopics({
        topics: missingTopics.map((topic) => {
          const configEntries = getTopicConfigEntries(replicationFactor, topic);
          return {
            topic,
            numPartitions: getTopicPartitionCount(topic),
            replicationFactor,
            ...(configEntries.length > 0 ? { configEntries } : {}),
          };
        }),
        waitForLeaders: true,
        timeout: 15_000,
      });
      await sleep(500);
    } catch (err) {
      if (!autoCreateTopics) {
        throw err;
      }
      logger.warn(
        `Failed to verify or auto-create topics before subscription: ${String(err)}`,
      );
    } finally {
      if (connected) {
        await admin.disconnect().catch(() => {});
      }
    }
  };

  let isConsumerRunning = false;
  let autoRecoveryTimer: NodeJS.Timeout | null = null;
  const registeredHandlers = new Map<
    string,
    {
      topicHandler: (message: any, meta?: KafkaMessageMeta) => Promise<void>;
      fromBeginning: boolean;
    }
  >();
  let registeredBatchTopics: KafkaBatchConsumerConfig<any>[] = [];

  if (
    typeof (consumer as any).on === "function" &&
    (consumer as any).events?.CRASH
  ) {
    (consumer as any).on((consumer as any).events.CRASH, async (event: any) => {
      const err = event?.payload?.error;
      const willRestart = Boolean(event?.payload?.restart);
      if (willRestart) {
        logger.warn(
          `Kafka consumer group [${groupId}] encountered a recoverable connection reset and is auto-restarting: ${err?.message || String(err)}`,
        );
      } else {
        logger.error(
          `Kafka consumer crashed for group [${groupId}] (autoRestart=false):`,
          {
            error: err?.message || String(err),
            name: err?.name,
          },
        );
      }

      // If KafkaJS does not restart (e.g. KafkaJSGroupCoordinatorNotFound or transient network partitions)
      if (
        !willRestart &&
        (registeredHandlers.size > 0 || registeredBatchTopics.length > 0)
      ) {
        if (autoRecoveryTimer) {
          clearTimeout(autoRecoveryTimer);
        }
        isConsumerRunning = false;
        autoRecoveryTimer = setTimeout(async () => {
          try {
            logger.info(
              `Attempting auto-recovery for crashed consumer group [${groupId}]...`,
            );
            await connect();
            if (registeredBatchTopics.length > 0) {
              await subscribeBatch(registeredBatchTopics);
            } else {
              const topicsToResubscribe = Array.from(
                registeredHandlers.entries(),
              ).map(([topicName, entry]) => ({
                topicName,
                topicHandler: entry.topicHandler,
                fromBeginning: entry.fromBeginning,
              }));
              await subscribe(topicsToResubscribe);
            }
            logger.info(
              `Consumer group [${groupId}] successfully auto-recovered after crash`,
            );
          } catch (recoveryErr) {
            logger.warn(
              `Auto-recovery attempt failed for consumer group [${groupId}] (will retry on next event):`,
              { error: String(recoveryErr) },
            );
          }
        }, 5_000);
        if (typeof autoRecoveryTimer.unref === "function") {
          autoRecoveryTimer.unref();
        }
      }
    });
  }

  const connect = async () => {
    try {
      await retry(() => consumer.connect(), "connect");
      logger.info(`Kafka consumer connected for group [${groupId}]`);
    } catch (error) {
      captureError(error, {
        serviceName: `kafka-consumer:${groupId}`,
        logger,
        context: "consumer.connect",
      });
      throw error;
    }
  };

  const subscribeByReplayPolicy = async (
    entries: Array<{ topicName: string; fromBeginning: boolean }>,
  ) => {
    const replayTrue = entries
      .filter((e) => e.fromBeginning)
      .map((e) => e.topicName);
    const replayFalse = entries
      .filter((e) => !e.fromBeginning)
      .map((e) => e.topicName);

    if (replayTrue.length > 0) {
      await consumer.subscribe({
        topics: replayTrue,
        fromBeginning: true,
      });
    }
    if (replayFalse.length > 0) {
      await consumer.subscribe({
        topics: replayFalse,
        fromBeginning: false,
      });
    }
  };

  const subscribe = async (
    topics: {
      topicName: string;
      topicHandler: (message: any, meta?: KafkaMessageMeta) => Promise<void>;
      /** Optional per-topic override for `fromBeginning` replay behavior. */
      fromBeginning?: boolean;
    }[],
  ) => {
    for (const item of topics) {
      registeredHandlers.set(item.topicName, {
        topicHandler: item.topicHandler,
        fromBeginning: item.fromBeginning ?? defaultFromBeginning,
      });
    }

    if (isConsumerRunning) {
      logger.info(
        `Kafka consumer for group [${groupId}] is already running. Stopping consumer to update subscriptions: ${topics.map((t) => t.topicName).join(", ")}`,
      );
      if (typeof (consumer as any).stop === "function") {
        try {
          await consumer.stop();
        } catch (stopErr) {
          logger.warn(
            `Error stopping consumer before re-subscribe: ${String(stopErr)}`,
          );
        }
      }
      isConsumerRunning = false;
    }

    const allEntries = Array.from(registeredHandlers.entries()).map(
      ([topicName, entry]) => ({
        topicName,
        fromBeginning: entry.fromBeginning,
      }),
    );
    const allTopicNames = allEntries.map((e) => e.topicName);
    await ensureTopicsExist(allTopicNames);
    try {
      await retry(async () => {
        try {
          await subscribeByReplayPolicy(allEntries);
        } catch (subErr: any) {
          if (
            subErr?.name === "KafkaJSNonRetriableError" &&
            String(subErr?.message).includes(
              "Cannot subscribe to topic while consumer is running",
            ) &&
            typeof (consumer as any).stop === "function"
          ) {
            logger.warn(
              `Caught active consumer running state; stopping consumer and retrying subscribe...`,
            );
            await consumer.stop();
            await subscribeByReplayPolicy(allEntries);
            return;
          }
          if (
            String(subErr?.message).includes(
              "This server does not host this topic-partition",
            ) ||
            subErr?.name === "KafkaJSProtocolError"
          ) {
            logger.warn(
              `Kafka cluster metadata propagation delay detected (${subErr?.message}); verifying broker topics before retry...`,
            );
            await ensureTopicsExist(allTopicNames);
          }
          throw subErr;
        }
      }, "subscribe");

      isConsumerRunning = true;
      await consumer.run({
        eachMessage: async ({ topic, partition, message, heartbeat }) => {
          const entry = registeredHandlers.get(topic);
          const handler = entry?.topicHandler;
          if (!handler) return;

          const rawValue = message.value?.toString();
          if (!rawValue) return;

          kafkaConsumerEventsTotal.inc({ topic, group: groupId });
          if (message.timestamp) {
            const eventAgeSeconds = Math.max(
              0,
              (Date.now() - Number(message.timestamp)) / 1000,
            );
            if (Number.isFinite(eventAgeSeconds)) {
              kafkaConsumerEventAgeSeconds.set(eventAgeSeconds, {
                topic,
                group: groupId,
              });
            }
          }

          // Extract W3C Trace Context from Kafka message headers
          const carrier: Record<string, string> = {};
          if (message.headers) {
            for (const [k, v] of Object.entries(message.headers)) {
              if (v !== undefined && v !== null) {
                carrier[k] = Buffer.isBuffer(v)
                  ? v.toString("utf8")
                  : String(v);
              }
            }
          }
          const traceContext = extractTraceContext(carrier);

          await runWithTraceContext(traceContext, async () => {
            const offset = message.offset;
            let parsed: unknown;

            // Step 1: Parse Payload (Confluent Schema Registry wire-format & JSON)
            try {
              if (message.value) {
                const decoded = schemaRegistry.decodeMessage(message.value);
                parsed =
                  typeof decoded.payload === "string"
                    ? JSON.parse(decoded.payload)
                    : decoded.payload;
              } else {
                parsed = JSON.parse(rawValue);
              }
            } catch (parseError) {
              captureError(parseError, {
                serviceName: `kafka-consumer:${groupId}`,
                logger,
                context: `consumer.poison_pill_syntax_error:${topic}:partition-${partition}`,
              });

              await dispatchToDlq({
                topic,
                partition,
                offset,
                key: message.key,
                rawPayload: rawValue,
                error: parseError,
                attemptCount: 1,
                isPoisonPill: true,
              });
              return; // Poison pill handled; commit offset to prevent stalling partition
            }

            // Step 2: Handler execution with exponential backoff retries
            let lastError: unknown;
            let attempt = 1;

            while (attempt <= maxRetries) {
              try {
                await measureAsync(`kafka.handle.${topic}`, async () => {
                  await handler(parsed, {
                    headers: carrier,
                    topic,
                    partition,
                    offset,
                    key: message.key?.toString("utf8"),
                  });
                });
                return; // Success!
              } catch (handlerError) {
                lastError = handlerError;

                // Check if handler error is a deterministic poison pill (e.g. Zod validation failure)
                if (isPoisonPill(handlerError)) {
                  logger.warn(
                    `Detected deterministic poison pill in handler for [${topic}], skipping retries`,
                    { error: String(handlerError), attempt },
                  );
                  break;
                }

                if (attempt < maxRetries) {
                  const delay = Math.min(
                    initialRetryDelayMs * backoffMultiplier ** (attempt - 1),
                    30_000,
                  );
                  logger.warn(
                    `Handler for [${topic}] failed (attempt ${attempt}/${maxRetries}); retrying in ${delay}ms`,
                    { error: String(handlerError) },
                  );
                  await sleep(delay);
                  if (typeof heartbeat === "function") {
                    await heartbeat();
                  }
                }
                attempt++;
              }
            }

            // Step 3: Terminal failure -> dispatch to DLQ
            captureError(lastError, {
              serviceName: `kafka-consumer:${groupId}`,
              logger,
              context: `consumer.terminal_failure:${topic}:partition-${partition}`,
            });

            await dispatchToDlq({
              topic,
              partition,
              offset,
              key: message.key,
              rawPayload: rawValue,
              error: lastError,
              attemptCount: attempt > maxRetries ? maxRetries : attempt,
              isPoisonPill: isPoisonPill(lastError),
            });
          });
        },
      });
    } catch (error) {
      captureError(error, {
        serviceName: `kafka-consumer:${groupId}`,
        logger,
        context: "consumer.subscribe",
      });
      throw error;
    }
  };

  const subscribeBatch = async (topics: KafkaBatchConsumerConfig[]) => {
    registeredBatchTopics = topics;
    await ensureTopicsExist(topics.map((t) => t.topicName));
    const batchEntries = topics.map((topic) => ({
      topicName: topic.topicName,
      fromBeginning: topic.fromBeginning ?? defaultFromBeginning,
    }));
    try {
      await retry(
        () => subscribeByReplayPolicy(batchEntries),
        "subscribeBatch",
      );

      isConsumerRunning = true;
      await consumer.run({
        eachBatchAutoResolve: false,
        eachBatch: async ({
          batch,
          resolveOffset,
          heartbeat,
          commitOffsetsIfNecessary,
          isRunning,
          isStale,
        }) => {
          const topicConfig = topics.find((t) => t.topicName === batch.topic);
          if (!topicConfig) return;

          const batchChunkLimit = topicConfig.batchSize || 100;
          const validItems: KafkaBatchItem[] = [];

          for (const message of batch.messages) {
            if (!isRunning() || isStale()) break;

            const rawValue = message.value?.toString();
            if (!rawValue) {
              resolveOffset(message.offset);
              continue;
            }

            // Step 1: Poison-Pill syntax parsing check (Confluent wire-format & JSON)
            let parsed: unknown;
            try {
              if (message.value) {
                const decoded = schemaRegistry.decodeMessage(message.value);
                parsed =
                  typeof decoded.payload === "string"
                    ? JSON.parse(decoded.payload)
                    : decoded.payload;
              } else {
                parsed = JSON.parse(rawValue);
              }
            } catch (parseError) {
              captureError(parseError, {
                serviceName: `kafka-consumer:${groupId}`,
                logger,
                context: `consumer.batch_poison_pill:${batch.topic}:partition-${batch.partition}`,
              });

              await dispatchToDlq({
                topic: batch.topic,
                partition: batch.partition,
                offset: message.offset,
                key: message.key,
                rawPayload: rawValue,
                error: parseError,
                attemptCount: 1,
                isPoisonPill: true,
              });

              resolveOffset(message.offset);
              continue;
            }

            const headersRecord: Record<string, string | undefined> = {};
            if (message.headers) {
              for (const [k, v] of Object.entries(message.headers)) {
                headersRecord[k] = v?.toString();
              }
            }

            validItems.push({
              topic: batch.topic,
              partition: batch.partition,
              offset: message.offset,
              key: message.key,
              value: parsed,
              rawPayload: rawValue,
              timestamp: message.timestamp,
              headers: headersRecord,
            });
          }

          if (validItems.length === 0) {
            await commitOffsetsIfNecessary();
            return;
          }

          // Process in configured chunks
          for (let i = 0; i < validItems.length; i += batchChunkLimit) {
            if (!isRunning() || isStale()) break;

            const chunk = validItems.slice(i, i + batchChunkLimit);
            kafkaConsumerEventsTotal.inc(
              { topic: batch.topic, group: groupId },
              chunk.length,
            );
            const chunkEventAgeSeconds = chunk.reduce((maxAge, item) => {
              const timestampMs = Number(item.timestamp);
              if (!Number.isFinite(timestampMs)) return maxAge;
              return Math.max(maxAge, (Date.now() - timestampMs) / 1000);
            }, 0);
            kafkaConsumerEventAgeSeconds.set(
              Math.max(0, chunkEventAgeSeconds),
              {
                topic: batch.topic,
                group: groupId,
              },
            );
            await heartbeat();

            let attempt = 1;
            let lastError: unknown;

            while (attempt <= maxRetries) {
              try {
                await measureAsync(
                  `kafka.handle_batch.${batch.topic}`,
                  async () => {
                    await topicConfig.topicHandler(chunk);
                  },
                );
                lastError = undefined;
                break;
              } catch (handlerError) {
                lastError = handlerError;
                if (isPoisonPill(handlerError)) {
                  logger.warn(
                    `Detected deterministic poison pill in batch handler for [${batch.topic}], routing chunk to DLQ`,
                    { error: String(handlerError) },
                  );
                  break;
                }

                if (attempt < maxRetries) {
                  const delay = Math.min(
                    initialRetryDelayMs * backoffMultiplier ** (attempt - 1),
                    30_000,
                  );
                  logger.warn(
                    `Batch handler for [${batch.topic}] failed (attempt ${attempt}/${maxRetries}); retrying in ${delay}ms`,
                    { error: String(handlerError), batchSize: chunk.length },
                  );
                  await sleep(delay);
                  await heartbeat();
                }
                attempt++;
              }
            }

            if (lastError) {
              const poison = isPoisonPill(lastError);
              const effectiveAttempts =
                attempt > maxRetries ? maxRetries : attempt;
              captureError(lastError, {
                serviceName: `kafka-consumer:${groupId}`,
                logger,
                context: `consumer.batch_terminal_failure:${batch.topic}:partition-${batch.partition}`,
              });

              for (const item of chunk) {
                await dispatchToDlq({
                  topic: item.topic,
                  partition: item.partition,
                  offset: item.offset,
                  key: item.key,
                  rawPayload: item.rawPayload,
                  error: lastError,
                  attemptCount: effectiveAttempts,
                  isPoisonPill: poison,
                });
              }
            }

            for (const item of chunk) {
              resolveOffset(item.offset);
            }
            await heartbeat();
          }

          await commitOffsetsIfNecessary();
        },
      });
    } catch (error) {
      captureError(error, {
        serviceName: `kafka-consumer:${groupId}`,
        logger,
        context: "consumer.subscribeBatch",
      });
      throw error;
    }
  };

  const disconnect = async () => {
    try {
      if (autoRecoveryTimer) {
        clearTimeout(autoRecoveryTimer);
        autoRecoveryTimer = null;
      }
      isConsumerRunning = false;
      registeredHandlers.clear();
      registeredBatchTopics = [];
      dlqProducerPromise = null;
      if (dlqProducer) {
        await dlqProducer.disconnect();
        dlqProducer = null;
      }
      await consumer.disconnect();
      logger.info(`Kafka consumer disconnected for group [${groupId}]`);
    } catch (error) {
      captureError(error, {
        serviceName: `kafka-consumer:${groupId}`,
        logger,
        context: "consumer.disconnect",
      });
      throw error;
    }
  };

  return { connect, subscribe, subscribeBatch, disconnect };
};
