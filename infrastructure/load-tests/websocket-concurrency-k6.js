import ws from "k6/ws";
import { check } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

/**
 * Larekmart Phase 3 Benchmark: WebSocket Concurrency & Redis Pub/Sub Fan-Out
 *
 * Opens sustained concurrent WebSocket connections to `notification-service`
 * (or `chat-service`) through API Gateway to measure handshake latency,
 * connection stability, ping/pong heartbeats, and file-descriptor headroom.
 *
 * Usage:
 *   k6 run -e WS_URL=ws://localhost:8090/ws/notifications -e AUTH_TOKEN=<jwt> infrastructure/load-tests/websocket-concurrency-k6.js
 */

const WS_URL = __ENV.WS_URL || "ws://localhost:8090/ws/notifications";
const AUTH_TOKEN = __ENV.AUTH_TOKEN || "";

const wsConnectDuration = new Trend("ws_connect_duration_ms", true);
const wsConnectedCount = new Counter("ws_connections_established_total");
const wsErrorRate = new Rate("ws_connection_error_rate");

export const options = {
  scenarios: {
    concurrent_sockets: {
      executor: "ramping-vus",
      startVUs: 20,
      stages: [
        { duration: "30s", target: 200 },
        { duration: "1m", target: 500 },
        { duration: "30s", target: 0 },
      ],
    },
  },
  thresholds: {
    ws_connect_duration_ms: ["p(95)<500", "p(99)<1200"],
    ws_connection_error_rate: ["rate<0.02"],
  },
};

export default function () {
  const params = AUTH_TOKEN
    ? { headers: { Authorization: `Bearer ${AUTH_TOKEN}` } }
    : {};
  const start = Date.now();

  const res = ws.connect(WS_URL, params, (socket) => {
    socket.on("open", () => {
      wsConnectDuration.add(Date.now() - start);
      wsConnectedCount.add(1);
      socket.send(JSON.stringify({ type: "ping", ts: Date.now() }));
    });

    socket.on("error", () => {
      wsErrorRate.add(1);
    });

    socket.setTimeout(() => {
      socket.close();
    }, 15000);
  });

  const ok = check(res, {
    "ws handshake 101 Switching Protocols": (r) => r && r.status === 101,
  });
  wsErrorRate.add(!ok);
}
