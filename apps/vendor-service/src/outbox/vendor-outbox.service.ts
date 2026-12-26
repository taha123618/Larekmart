import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from "@nestjs/common";
import { createOutboxRelay, type OutboxRelay } from "@repo/kafka";
import { PrismaService } from "../database/prisma.service.js";
import { KafkaService } from "../kafka/kafka.service.js";
import { createVendorOutboxStore } from "./vendor-outbox.store.js";

/**
 * Drains the vendor_db `outbox_events` table into Kafka. To make existing
 * business logic transactional, every domain event is enqueued inside the
 * same Prisma transaction as its state change and published by this relay.
 */
@Injectable()
export class VendorOutboxService
  implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(VendorOutboxService.name);
  private readonly relay: OutboxRelay;

  constructor(
    @Inject(PrismaService)
    prisma: PrismaService,
    @Inject(KafkaService)
    kafka: KafkaService,
  ) {
    this.relay = createOutboxRelay({
      serviceName: "vendor-service",
      store: createVendorOutboxStore(prisma),
      producer: {
        send: (topic, message, options) =>
          kafka.send(topic, message, options),
      },
      intervalMs: Number(process.env.VENDOR_OUTBOX_INTERVAL_MS ?? 2000),
      batchSize: Number(process.env.VENDOR_OUTBOX_BATCH_SIZE ?? 50),
      leaseMs: Number(process.env.VENDOR_OUTBOX_LEASE_MS ?? 30000),
      retryDelayMs: Number(process.env.VENDOR_OUTBOX_RETRY_DELAY_MS ?? 5000),
    });
  }

  onApplicationBootstrap(): void {
    if (this.isDisabled()) {
      this.logger.log("Vendor outbox relay disabled in test environment");
      return;
    }
    this.relay.start();
    this.logger.log(
      `Vendor outbox relay started (worker ${this.relay.workerId})`,
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.relay.stop();
  }

  /** Fire-and-forget sweep for post-commit latency shaping. */
  trigger(): void {
    if (this.isDisabled()) return;
    this.relay.trigger();
  }

  /** Claims and publishes due outbox rows once; exposed for ops and tests. */
  sweepOnce(): Promise<number> {
    return this.relay.sweepOnce();
  }

  private isDisabled(): boolean {
    return process.env.NODE_ENV === "test";
  }
}
