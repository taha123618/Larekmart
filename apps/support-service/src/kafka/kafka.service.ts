import {
  Injectable,
  Inject,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from "@nestjs/common";
import {
  createKafkaClient,
  createOutboxRelay,
  createPostgresOutboxStore,
  createPrismaOutboxExecutor,
  createProducer,
  enqueuePostgresOutboxEvent,
  type OutboxRelay,
  type OutboxSqlExecutor,
} from "@repo/kafka";
import { env } from "../config/env.js";
import { PrismaService } from "../database/prisma.service.js";

@Injectable()
export class KafkaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(KafkaService.name);
  private producer: ReturnType<typeof createProducer> | null = null;
  private isConnected = false;
  private readonly outboxExecutor: OutboxSqlExecutor;
  private outboxRelay: OutboxRelay | null = null;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {
    this.outboxExecutor = createPrismaOutboxExecutor(prisma);
  }

  async onModuleInit() {
    if (env.NODE_ENV === "test") {
      this.logger.log(
        "Kafka running in test mode - real broker connection skipped",
      );
      return;
    }

    try {
      const brokers = env.KAFKA_BROKERS.split(",").map((b) => b.trim());
      const kafka = createKafkaClient("support-service", brokers);
      this.producer = createProducer(kafka);
      await this.producer.connect();
      this.isConnected = true;
      this.logger.log("Kafka producer successfully connected");
    } catch (err) {
      this.logger.error("Failed to connect Kafka producer on startup", err);
    }

    // The polling relay drains outbox_events written in the same transaction
    // as the ticket mutation. It retries independently of broker availability.
    this.outboxRelay = createOutboxRelay({
      serviceName: "support-service",
      store: createPostgresOutboxStore(this.outboxExecutor),
      producer: {
        send: (topic, message, options) =>
          this.sendDirect(topic, message, options),
      },
      intervalMs: Number(process.env.SUPPORT_OUTBOX_INTERVAL_MS ?? 2_000),
      batchSize: Number(process.env.SUPPORT_OUTBOX_BATCH_SIZE ?? 50),
      leaseMs: Number(process.env.SUPPORT_OUTBOX_LEASE_MS ?? 30_000),
      retryDelayMs: Number(process.env.SUPPORT_OUTBOX_RETRY_DELAY_MS ?? 5_000),
    });
    this.outboxRelay.start();
    this.logger.log(
      `Support outbox relay started (worker ${this.outboxRelay.workerId})`,
    );
  }

  async onModuleDestroy() {
    if (this.outboxRelay) {
      await this.outboxRelay.stop();
      this.outboxRelay = null;
    }
    if (this.producer && this.isConnected) {
      try {
        await this.producer.disconnect();
        this.logger.log("Kafka producer disconnected");
      } catch (err) {
        this.logger.error("Error disconnecting Kafka producer", err);
      }
    }
  }

  private sendDirect(
    topic: string,
    message: object,
    options?: { key?: string; headers?: Record<string, string | Buffer> },
  ) {
    if (!this.producer) {
      return Promise.reject(new Error("Kafka producer is not initialized"));
    }
    return this.producer.send(topic, message, options);
  }

  async emitEvent(topic: string, payload: object): Promise<void> {
    try {
      await enqueuePostgresOutboxEvent(this.outboxExecutor, {
        topic,
        payload: payload as Record<string, unknown>,
      });
      this.outboxRelay?.trigger();
      this.logger.log(`Enqueued Kafka event for topic: ${topic}`);
      return;
    } catch (err) {
      if (env.NODE_ENV === "production") {
        this.logger.error(
          `Failed to enqueue Kafka event for topic ${topic}`,
          err,
        );
        throw err;
      }
      this.logger.warn(
        `Outbox unavailable for topic ${topic}; falling back to direct publish: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!this.isConnected || !this.producer) {
      this.logger.warn(
        `Kafka not connected. Dropping direct publish for topic: ${topic}`,
      );
      return;
    }

    try {
      // Golden rule: Follow the Kafka envelope convention: producer.send(topic, { value: payload })
      await this.producer.send(topic, { value: payload });
      this.logger.log(`Published Kafka event to topic: ${topic}`);
    } catch (err) {
      this.logger.error(`Failed to publish Kafka event to topic ${topic}`, err);
    }
  }
}
