import {
  createCounter,
  createGauge,
  createMetricsRegistry,
} from "@repo/monitoring";

export const chatMetrics = createMetricsRegistry("chat-service");

export const chatActiveConnectionsGauge = createGauge(
  chatMetrics,
  "chat_active_connections",
  "Current number of active WebSocket connections held by this pod",
);

export const chatMessagesSentTotal = createCounter(
  chatMetrics,
  "chat_messages_sent_total",
  "Total chat messages sent through the realtime gateway",
);

export const chatConnectionEventsTotal = createCounter(
  chatMetrics,
  "chat_connection_events_total",
  "WebSocket connection lifecycle events partitioned by event type",
);

let activeConnections = 0;

// Initialize the gauge so the metric family is exported before the first socket connects.
chatActiveConnectionsGauge.set(0);

export function recordConnectionOpened(): void {
  activeConnections += 1;
  chatActiveConnectionsGauge.set(activeConnections);
  chatConnectionEventsTotal.inc({ event: "connected" });
}

export function recordConnectionClosed(): void {
  activeConnections = Math.max(0, activeConnections - 1);
  chatActiveConnectionsGauge.set(activeConnections);
  chatConnectionEventsTotal.inc({ event: "disconnected" });
}

export function recordMessageSent(): void {
  chatMessagesSentTotal.inc();
}

export function getActiveConnectionCount(): number {
  return activeConnections;
}
