import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from "@nestjs/common";
import {
  createKafkaClient,
  createProducer,
  type KafkaProducer,
  type KafkaSendOptions,
} from "@repo/kafka";
import { env } from "../config/env.js";

@Injectable()
export class KafkaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(KafkaService.name);
  private producer: KafkaProducer | null = null;
  private isConnected = false;
  private connecting: Promise<void> | null = null;

  async onModuleInit() {
    if (env.NODE_ENV === "test") {
      this.logger.log(
        "Kafka running in test mode - real broker connection skipped",
      );
      return;
    }

    try {
      await this.connect();
    } catch (err) {
      // Startup must not crash on a transient broker outage: the outbox relay
      // retries publishing and reconnects on the next send attempt.
      this.logger.error(
        "Failed to connect Kafka producer on startup; outbox relay will retry",
        err,
      );
    }
  }

  async onModuleDestroy() {
    if (this.producer && this.isConnected) {
      try {
        await this.producer.disconnect();
        this.logger.log("Kafka producer disconnected");
      } catch (err) {
        this.logger.error("Error disconnecting Kafka producer", err);
      }
    }
  }

  /**
   * Lazily (re)connects the producer. Concurrent callers share one connect
   * attempt so relay sweeps never open duplicate connections.
   */
  private async connect(): Promise<void> {
    if (this.isConnected && this.producer) return;
    if (!this.connecting) {
      this.connecting = (async () => {
        const brokers = env.KAFKA_BROKERS.split(",").map((b) => b.trim());
        const kafka = createKafkaClient("vendor-service", brokers);
        const producer = createProducer(kafka);
        await producer.connect();
        this.producer = producer;
        this.isConnected = true;
        this.logger.log("Kafka producer successfully connected");
      })().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  /**
   * Publishes a message and throws on failure. Domain events must be persisted
   * through the transactional outbox instead of calling this directly; the
   * outbox relay relies on the thrown error to schedule retries.
   */
  async send(
    topic: string,
    message: object,
    options?: KafkaSendOptions,
  ): Promise<void> {
    try {
      await this.connect();
      await this.producer!.send(topic, message, options);
    } catch (err) {
      const messageText = err instanceof Error ? err.message : String(err);
      if (/not connected|disconnected/i.test(messageText)) {
        this.isConnected = false;
        this.producer = null;
      }
      this.logger.error(`Failed to publish Kafka event to topic ${topic}`, err);
      throw err;
    }
  }

  /**
   * @deprecated Persist domain events via `enqueueVendorOutboxEvent` inside the
   * business transaction instead. Retained for non-transactional notifications;
   * now fails loudly rather than silently dropping events.
   */
  async emitEvent(topic: string, payload: object): Promise<void> {
    await this.send(topic, { value: payload });
  }
}
