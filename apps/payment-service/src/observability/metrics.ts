import {
  createCounter,
  createLogger,
  createMetricsRegistry,
} from "@repo/monitoring";

export const logger = createLogger("payment-service");
export const metrics = createMetricsRegistry("payment-service");

export const paymentMetrics = {
  outboxEventsTotal: createCounter(
    metrics,
    "payment_outbox_events_total",
    "Total number of payment outbox events by outcome (published, queued, relayed, dead_lettered)",
  ),
};
