import {
  createKafkaClient,
  createOutboxRelay,
  createPgOutboxExecutor,
  createPostgresOutboxStore,
  createProducer,
  enqueuePostgresOutboxEvent,
  type OutboxRelay,
} from "@repo/kafka";
import {
  SELLER_TOPICS,
  type SellerCreatedEvent,
  type SellerActivatedEvent,
  type SellerUpdatedEvent,
  type SellerSuspendedEvent,
  type SellerStorefrontUpdatedEvent,
  type SystemSettingsUpdatedEvent,
  type AdminDelegationEvent,
} from "@repo/types";
import { env } from "../config/env.js";
import { pool } from "../db/connection.js";

const brokers = env.KAFKA_BROKERS.split(",").map((b) => b.trim());
const kafkaClient = createKafkaClient("seller-service", brokers);
export const kafkaProducer = createProducer(kafkaClient);

const outboxExecutor = createPgOutboxExecutor(pool);

export const sellerOutboxRelay: OutboxRelay = createOutboxRelay({
  serviceName: "seller-service",
  store: createPostgresOutboxStore(outboxExecutor),
  producer: kafkaProducer,
  intervalMs: Number(process.env.SELLER_OUTBOX_INTERVAL_MS ?? 2_000),
  batchSize: Number(process.env.SELLER_OUTBOX_BATCH_SIZE ?? 50),
  leaseMs: Number(process.env.SELLER_OUTBOX_LEASE_MS ?? 30_000),
  retryDelayMs: Number(process.env.SELLER_OUTBOX_RETRY_DELAY_MS ?? 5_000),
});

export function startSellerOutboxRelay(): void {
  if (process.env.NODE_ENV === "test") return;
  sellerOutboxRelay.start();
}

export function stopSellerOutboxRelay(): Promise<void> {
  return sellerOutboxRelay.stop();
}

export class SellerEventProducer {
  private connected = false;

  public async connect(): Promise<void> {
    try {
      await kafkaProducer.connect();
      this.connected = true;
    } catch {
      // In development or test where Kafka may be absent, tolerate connection failure
      this.connected = false;
    }
  }

  private async send(topic: string, payload: object): Promise<void> {
    try {
      await enqueuePostgresOutboxEvent(outboxExecutor, {
        topic,
        payload: payload as Record<string, unknown>,
      });
      if (process.env.NODE_ENV !== "test") sellerOutboxRelay.trigger();
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw err;
      }
      // Non-production degradation when the DB/outbox is unavailable: keep the
      // legacy best-effort direct send so offline/dev flows still work.
      console.warn(
        `[Kafka] Outbox unavailable for topic '${topic}'; sending directly:`,
        err,
      );
      if (!this.connected) {
        return;
      }
      try {
        await kafkaProducer.send(topic, { value: payload });
      } catch (sendErr) {
        console.warn(
          `[Kafka] Warning: Failed to publish event to topic '${topic}':`,
          sendErr,
        );
      }
    }
  }

  public async publishSellerCreated(
    payload: SellerCreatedEvent,
  ): Promise<void> {
    await this.send(SELLER_TOPICS.CREATED, payload);
  }

  public async publishSellerActivated(
    payload: SellerActivatedEvent,
  ): Promise<void> {
    await this.send(SELLER_TOPICS.ACTIVATED, payload);
  }

  public async publishSellerUpdated(
    payload: SellerUpdatedEvent,
  ): Promise<void> {
    await this.send(SELLER_TOPICS.UPDATED, payload);
  }

  public async publishSellerSuspended(
    payload: SellerSuspendedEvent,
  ): Promise<void> {
    await this.send(SELLER_TOPICS.SUSPENDED, payload);
  }

  public async publishSellerStorefrontUpdated(
    payload: SellerStorefrontUpdatedEvent,
  ): Promise<void> {
    await this.send(SELLER_TOPICS.STOREFRONT_UPDATED, payload);
  }

  public async publishSettingsUpdated(
    payload: SystemSettingsUpdatedEvent,
  ): Promise<void> {
    await this.send(SELLER_TOPICS.SETTINGS_UPDATED, payload);
  }

  public async publishDelegationGranted(
    payload: AdminDelegationEvent,
  ): Promise<void> {
    await this.send(SELLER_TOPICS.DELEGATION_GRANTED, payload);
  }

  public async publishDelegationRevoked(
    payload: AdminDelegationEvent,
  ): Promise<void> {
    await this.send(SELLER_TOPICS.DELEGATION_REVOKED, payload);
  }
}

export const sellerEventProducer = new SellerEventProducer();
