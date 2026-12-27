#!/usr/bin/env node
/**
 * Validates that autoscaling is driven by service-specific application signals
 * (in-flight requests, throughput, latency, reservation rate, queue depth,
 * live WebSocket connections) instead of CPU/memory only.
 *
 * Checks:
 *   1. api-gateway exports a real in-flight request gauge wired into request hooks.
 *   2. chat-service exports real WebSocket connection/message metrics.
 *   3. prometheus-adapter rules exist, are wired in kustomize and serve external
 *      and custom metrics APIs.
 *   4. api-gateway HPA (base + production overlay) consumes an external custom metric.
 *   5. KEDA ScaledObjects contain Prometheus triggers for order, inventory,
 *      payment, notification and chat.
 *
 * Exit 0 = valid, non-zero = violations found.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, "..");

const failures = [];
const oks = [];
const fail = (msg) => failures.push(msg);
const ok = (msg) => oks.push(msg);

function read(relPath) {
  const full = path.join(repoRoot, relPath);
  if (!fs.existsSync(full)) {
    fail(`missing file ${relPath}`);
    return "";
  }
  return fs.readFileSync(full, "utf8");
}

// 1. Gateway in-flight gauge
const gatewayMetrics = read("apps/api-gateway/src/observability/metrics.ts");
const gatewayApp = read("apps/api-gateway/src/app.ts");
if (!/createGauge\([\s\S]*"gateway_inflight_requests"/.test(gatewayMetrics)) {
  fail(
    "api-gateway metrics.ts does not define gateway_inflight_requests gauge",
  );
} else {
  ok("api-gateway exports gateway_inflight_requests gauge");
}
if (
  !gatewayApp.includes("gatewayInflightRequests.set(") ||
  !/onRequest[\s\S]*inflightRequests \+= 1/.test(gatewayApp) ||
  !/onResponse[\s\S]*inflightRequests = Math\.max\(0, inflightRequests - 1\)/.test(
    gatewayApp,
  )
) {
  fail(
    "api-gateway app.ts does not maintain gateway_inflight_requests in request hooks",
  );
} else {
  ok("api-gateway request hooks maintain in-flight gauge");
}

// 2. Chat real metrics
const chatMetrics = read("apps/chat-service/src/observability/metrics.ts");
const chatGateway = read("apps/chat-service/src/websocket/chat.gateway.ts");
const chatHealth = read("apps/chat-service/src/routes/health.routes.ts");
if (
  !chatMetrics.includes("chat_active_connections") ||
  !chatMetrics.includes("chat_messages_sent_total") ||
  !chatMetrics.includes("createMetricsRegistry")
) {
  fail(
    "chat-service observability metrics missing active connection/message metrics",
  );
} else {
  ok("chat-service exports real WebSocket metrics via @repo/monitoring");
}
if (
  !chatGateway.includes("recordConnectionOpened()") ||
  !chatGateway.includes("recordConnectionClosed()") ||
  !chatGateway.includes("recordMessageSent()")
) {
  fail("chat.gateway.ts does not record connection/message metrics");
} else {
  ok("chat.gateway.ts records connection lifecycle and message metrics");
}
if (
  !chatHealth.includes("chatMetrics.toPrometheus()") ||
  chatHealth.includes("chat_active_connections 0")
) {
  fail(
    "chat /metrics still serves hardcoded metrics instead of registry output",
  );
} else {
  ok("chat-service /metrics serves live registry output");
}

// 3. Prometheus adapter
const adapter = read(
  "infrastructure/kubernetes/base/autoscaling/prometheus-adapter.yaml",
);
const kustomization = read("infrastructure/kubernetes/base/kustomization.yaml");
if (!kustomization.includes("autoscaling/prometheus-adapter.yaml")) {
  fail("prometheus-adapter.yaml is not included in base kustomization");
} else {
  ok("prometheus-adapter.yaml included in base kustomization");
}
for (const required of [
  "kind: ConfigMap",
  "kind: Deployment",
  "kind: APIService",
  "v1beta1.external.metrics.k8s.io",
  "v1beta2.custom.metrics.k8s.io",
  "gateway_proxy_requests_per_second",
  "inventory_reservations_per_second",
  "inventory_gatekeeper_rejects_per_second",
  "order_requests_per_second",
  "payment_requests_per_second",
  "notification_active_websocket_connections",
  "notification_worker_queue_depth",
  "chat_active_connections",
  "gateway_inflight_requests",
  "kube-prometheus-stack-prometheus.observability.svc.cluster.local:9090",
]) {
  if (!adapter.includes(required)) {
    fail(`prometheus-adapter.yaml missing required token: ${required}`);
  }
}
if (!failures.some((f) => f.includes("prometheus-adapter.yaml missing"))) {
  ok("prometheus-adapter exposes external + custom service metrics");
}

// 4. Gateway HPA consumes external throughput metric
for (const hpaFile of [
  "infrastructure/kubernetes/base/autoscaling/hpa.yaml",
  "infrastructure/kubernetes/overlays/production/hpa-gateway.yaml",
]) {
  const content = read(hpaFile);
  const gatewaySection = content.split(/^---$/m).find((doc) => {
    return (
      doc.includes("kind: HorizontalPodAutoscaler") &&
      doc.includes("name: api-gateway-hpa")
    );
  });
  if (!gatewaySection) {
    fail(`${hpaFile}: api-gateway-hpa not found`);
    continue;
  }
  if (
    !gatewaySection.includes("type: External") ||
    !gatewaySection.includes("gateway_proxy_requests_per_second")
  ) {
    fail(`${hpaFile}: api-gateway-hpa missing external throughput metric`);
  } else {
    ok(`${hpaFile}: api-gateway-hpa scales on external request rate`);
  }
}

// 5. KEDA ScaledObjects
const keda = read(
  "infrastructure/kubernetes/base/autoscaling/keda-scaledobjects.yaml",
);
const expectedPrometheusTriggers = {
  "notification-service-scaledobject": [
    "active_websocket_connections",
    "worker_queue_depth",
  ],
  "order-service-scaledobject": [
    "http_requests_total",
    "http_request_duration_ms",
  ],
  "inventory-service-scaledobject": [
    "inventory_reservations_created_total",
    "inventory_gatekeeper_fast_rejects_total",
  ],
  "payment-service-scaledobject": ["http_requests_total"],
  "chat-service-scaledobject": ["chat_active_connections"],
};
const kedaDocs = keda.split(/^---$/m);
for (const [name, tokens] of Object.entries(expectedPrometheusTriggers)) {
  const doc = kedaDocs.find((d) => d.includes(`name: ${name}`));
  if (!doc) {
    fail(`KEDA ScaledObject missing: ${name}`);
    continue;
  }
  if (!doc.includes("type: prometheus")) {
    fail(`${name} has no prometheus trigger`);
    continue;
  }
  for (const token of tokens) {
    if (!doc.includes(token)) {
      fail(`${name} prometheus trigger missing signal: ${token}`);
    }
  }
  if (
    !doc.includes(
      "serverAddress: http://kube-prometheus-stack-prometheus.observability.svc.cluster.local:9090",
    )
  ) {
    fail(`${name} prometheus trigger has unexpected serverAddress`);
  }
  ok(`${name} scales on service-specific prometheus signals`);
}

const hpaBase = read("infrastructure/kubernetes/base/autoscaling/hpa.yaml");
if (hpaBase.includes("name: chat-service-hpa")) {
  fail("chat-service still has both HPA and KEDA ScaledObject ownership");
} else {
  ok("chat-service autoscaling ownership moved exclusively to KEDA");
}

if (failures.length > 0) {
  console.error("Scaling policy validation FAILED:");
  for (const f of failures) console.error(`  FAIL: ${f}`);
  process.exit(1);
}

for (const msg of oks) console.log(`OK: ${msg}`);
console.log("OK: service-specific scaling policies validated");
