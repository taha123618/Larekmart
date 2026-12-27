import {
  createKafkaClient,
  createProducer,
  type KafkaSendOptions,
} from "@repo/kafka";
import { createLogger } from "@repo/monitoring";
import {
  COMMISSION_TOPICS,
  type CommissionCalculatedEvent,
  type CommissionAccruedEvent,
  type CommissionAdjustedEvent,
  type CommissionReversedEvent,
} from "@repo/types";
import { env } from "../config/env.js";

const logger = createLogger("commission-service:kafka-producer");

const brokers = env.KAFKA_BROKERS.split(",").map((b) => b.trim());
const kafkaClient = createKafkaClient(env.KAFKA_CLIENT_ID, brokers);
export const kafkaProducer = createProducer(kafkaClient);

export class CommissionEventProducer {
  private connected = false;
  private connecting: Promise<void> | null = null;

  public isConnected(): boolean {
    return this.connected;
  }

  public async connect(): Promise<void> {
    if (this.connected) return;
    if (this.connecting) return this.connecting;

    this.connecting = kafkaProducer
      .connect()
      .then(() => {
        this.connected = true;
      })
      .catch((err) => {
        logger.error(
          "Failed to connect commission-service Kafka producer; outbox events will retry",
          { error: err instanceof Error ? err.message : String(err) },
        );
        throw err;
      })
      .finally(() => {
        this.connecting = null;
      });

    return this.connecting;
  }

  /**
   * Publishes a raw Kafka message. Throws when the broker is unavailable so
   * the outbox relay retries the event instead of silently dropping it.
   */
  public async send(
    topic: string,
    message: object,
    options?: KafkaSendOptions,
  ): Promise<void> {
    await this.connect();
    try {
      await kafkaProducer.send(topic, message, options);
    } catch (err) {
      const messageText = err instanceof Error ? err.message : String(err);
      if (/not connected|disconnected/i.test(messageText)) {
        this.connected = false;
      }
      throw err;
    }
  }

  public async publishCommissionCalculated(
    payload: CommissionCalculatedEvent,
  ): Promise<void> {
    await this.send(
      COMMISSION_TOPICS.CALCULATED,
      { value: payload },
      { key: payload.orderId },
    );
  }

  public async publishCommissionAccrued(
    payload: CommissionAccruedEvent,
  ): Promise<void> {
    await this.send(
      COMMISSION_TOPICS.ACCRUED,
      { value: payload },
      { key: payload.orderId },
    );
  }

  public async publishCommissionAdjusted(
    payload: CommissionAdjustedEvent,
  ): Promise<void> {
    await this.send(
      COMMISSION_TOPICS.ADJUSTED,
      { value: payload },
      { key: payload.orderId },
    );
  }

  public async publishCommissionReversed(
    payload: CommissionReversedEvent,
  ): Promise<void> {
    await this.send(
      COMMISSION_TOPICS.REVERSED,
      { value: payload },
      { key: payload.orderId },
    );
  }
}

export const commissionEventProducer = new CommissionEventProducer();
