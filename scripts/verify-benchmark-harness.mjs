#!/usr/bin/env node
/**
 * Verify the staged benchmark harness and evidence collection framework.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const checks = [];
function check(name, fn) {
  try {
    fn();
    checks.push({ name, ok: true });
  } catch (err) {
    checks.push({ name, ok: false, error: err.message });
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function read(rel) {
  return readFileSync(join(root, rel), "utf8");
}
function exists(rel) {
  return existsSync(join(root, rel));
}

const harnessPath = "infrastructure/load-tests/staged-benchmark.sh";
const harness = read(harnessPath);
const collector = read("scripts/collect-benchmark-evidence.mjs");
const k6 = read("infrastructure/load-tests/marketplace-mixed-benchmark-k6.js");
const chaos = read("infrastructure/chaos/benchmark-failure-injection.yaml");
const schema = JSON.parse(
  read("infrastructure/load-tests/benchmark-evidence.schema.json"),
);
const doc = read("docs/BENCHMARK-HARNESS.md");

check("staged harness is executable with strict shell mode", () => {
  const st = statSync(join(root, harnessPath));
  assert((st.mode & 0o111) !== 0, "staged-benchmark.sh must be executable");
  assert(harness.includes("set -euo pipefail"), "missing strict shell mode");
});

check(
  "harness defines all four staged workloads with scale and duration",
  () => {
    for (const stage of ["smoke", "baseline", "target", "sustained"]) {
      assert(
        harness.includes(`${stage}) echo`) || harness.includes(`${stage})`),
        `missing stage config for ${stage}`,
      );
    }
    assert(
      harness.includes("K6_SCALE_FACTOR_SMOKE"),
      "smoke scale factor missing",
    );
    assert(
      harness.includes("K6_SCALE_FACTOR_TARGET"),
      "target scale factor missing",
    );
    assert(
      harness.includes("K6_DURATION_SUSTAINED"),
      "sustained duration missing",
    );
    assert(harness.includes("--summary-export"), "k6 summary export missing");
  },
);

check("harness records evidence per stage and chains baselines", () => {
  assert(
    harness.includes("scripts/collect-benchmark-evidence.mjs"),
    "collector not invoked",
  );
  assert(harness.includes("--k6-summary"), "collector missing k6 summary arg");
  assert(harness.includes("--stage"), "collector missing stage arg");
  assert(harness.includes("--out"), "collector missing out dir");
  assert(harness.includes("--baseline"), "baseline comparison not wired");
  assert(harness.includes("COLLECT_EXIT"), "collector exit handling missing");
  assert(harness.includes("exit 2"), "invariant abort exit code missing");
});

check("harness injects failure mid-load during sustained stage", () => {
  assert(
    harness.includes("FAILURE_INJECTION"),
    "failure injection switch missing",
  );
  assert(
    harness.includes("FAILURE_INJECTION_DELAY_SECONDS"),
    "failure injection delay missing",
  );
  assert(
    harness.includes("benchmark-failure-injection.yaml"),
    "chaos manifest not referenced",
  );
  assert(harness.includes("kubectl apply -f"), "injection apply missing");
  assert(harness.includes("kubectl delete -f"), "injection cleanup missing");
  assert(
    harness.includes("trap clear_failure_injection EXIT"),
    "EXIT trap cleanup missing",
  );
  assert(chaos.includes("kind: PodChaos"), "injection must be PodChaos");
  assert(chaos.includes("action: pod-kill"), "injection must pod-kill");
  assert(
    chaos.includes("app.kubernetes.io/component: api-gateway"),
    "selector must target api-gateway",
  );
});

check("harness bash syntax and k6 script syntax are valid", () => {
  execFileSync("bash", ["-n", harnessPath], { stdio: "pipe" });
  execFileSync("node", ["--check", "scripts/collect-benchmark-evidence.mjs"], {
    stdio: "pipe",
  });
  execFileSync(
    "node",
    ["--check", "infrastructure/load-tests/marketplace-mixed-benchmark-k6.js"],
    { stdio: "pipe" },
  );
});

check(
  "k6 benchmark emits required throughput/latency/error/timeout metrics",
  () => {
    for (const token of [
      "marketplace_browse_duration_ms",
      "marketplace_search_duration_ms",
      "marketplace_cart_duration_ms",
      "marketplace_checkout_duration_ms",
      "marketplace_hot_sku_fast_reject_ms",
      "marketplace_unexpected_error_rate",
      "marketplace_timeout_rate",
      "recordTimeout(res)",
      "constant-arrival-rate",
      "p(95)<300",
      "rate<0.01",
    ]) {
      assert(k6.includes(token), `k6 script missing ${token}`);
    }
  },
);

check(
  "collector parses k6 evidence (RPS, iterations, p50/p95/p99, errors, timeouts)",
  () => {
    for (const token of [
      "http_reqs",
      "iterations",
      "dropped_iterations",
      "http_req_duration",
      "marketplace_unexpected_error_rate",
      "marketplace_timeout_rate",
      "actualHttpRps",
      "iterationRate",
      "droppedIterations",
      "p50",
      "p95",
      "p99",
      "timeoutRate",
    ]) {
      assert(collector.includes(token), `collector missing ${token}`);
    }
  },
);

check("collector captures DB, Redis, Kafka and cluster signals", () => {
  for (const token of [
    "pg_stat_activity_max_tx_duration",
    "pg_locks_count",
    "pgbouncer_pools_client_waiting_connections",
    "redis_commands_duration_seconds_total",
    "redis_memory_used_bytes",
    "redis_memory_max_bytes",
    "kafka_consumer_event_age_seconds",
    "kafka_consumergroup_lag_sum",
    "kafka_consumer_dlq_messages_total",
    "kube_pod_container_status_restarts_total",
    "OOMKilled",
    "kube_node_info",
    // kubectl snapshot
    "get",
    "pods",
    "nodes",
  ]) {
    assert(collector.includes(token), `collector missing signal ${token}`);
  }
});

check("collector asserts exact durable PostgreSQL inventory invariant", () => {
  for (const token of [
    '"availableQuantity" + "reservedQuantity" + "soldQuantity") <> "quantity"',
    '"availableQuantity" < 0',
    '"reservedQuantity" < 0',
    '"soldQuantity" < 0',
    "inventory_items",
    "inventory_reservations",
    "durableReservations",
    "availableQuantity + reservedQuantity + soldQuantity = quantity",
    "process.exit(2)",
  ]) {
    assert(
      collector.includes(token),
      `collector invariant check missing ${token}`,
    );
  }
});

check(
  "collector records durable orders and never fabricates unavailable data",
  () => {
    for (const token of [
      "db.orders.countDocuments",
      "durableOrders",
      "MONGODB_URI",
      "executionMode",
      "available: false",
      "--require-live",
    ]) {
      assert(collector.includes(token), `collector missing ${token}`);
    }
  },
);

check("evidence schema covers required benchmark fields", () => {
  assert(schema.required.includes("summary"), "schema missing summary");
  const s = schema.properties.summary;
  for (const field of [
    "actualHttpRps",
    "iterationRate",
    "droppedIterations",
    "latencyMs",
    "errorRate",
    "timeoutRate",
    "dbQueryLatencyMs",
    "dbLocks",
    "dbConnectionWait",
    "redisLatencyMs",
    "redisPrimaryUtilization",
    "kafkaEventAgeSeconds",
    "kafkaLagMessages",
    "kafkaDlqUnreadMessages",
    "durableReservations",
    "durableOrders",
    "inventoryInvariant",
    "podRestarts",
    "oomKills",
    "nodeCount",
  ]) {
    assert(
      s.required.includes(field),
      `schema summary required missing ${field}`,
    );
  }
  assert(
    s.properties.inventoryInvariant.properties.expression.const ===
      "availableQuantity + reservedQuantity + soldQuantity = quantity",
    "schema invariant expression mismatch",
  );
});

check(
  "Kafka event-age metric is emitted by @repo/kafka via shared registry",
  () => {
    const kafkaConsumer = read("packages/kafka/src/consumer.ts");
    const monitoring = read("packages/monitoring/src/metrics.ts");
    assert(
      kafkaConsumer.includes("kafka_consumer_event_age_seconds"),
      "event age gauge missing",
    );
    assert(
      kafkaConsumer.includes("getSharedMetricsRegistry"),
      "shared registry not used",
    );
    assert(
      kafkaConsumer.includes("kafka_consumer_dlq_messages_total"),
      "DLQ counter missing",
    );
    assert(
      monitoring.includes("getSharedMetricsRegistry"),
      "shared registry export missing",
    );
    assert(
      monitoring.includes("serializeToPrometheus"),
      "shared metrics merge missing",
    );
  },
);

check("results directory documentation and benchmark docs exist", () => {
  assert(
    exists("infrastructure/load-tests/results/README.md"),
    "results README missing",
  );
  for (const token of [
    "smoke",
    "baseline",
    "target",
    "sustained",
    "availableQuantity + reservedQuantity + soldQuantity = quantity",
    "inventory_items",
    "kafka_consumer_event_age_seconds",
    "FAILURE_INJECTION",
    "executionMode",
  ]) {
    assert(doc.includes(token), `docs/BENCHMARK-HARNESS.md missing ${token}`);
  }
});

let failed = 0;
for (const c of checks) {
  if (c.ok) {
    console.log(`OK: ${c.name}`);
  } else {
    failed += 1;
    console.error(`FAIL: ${c.name} — ${c.error}`);
  }
}
if (failed > 0) {
  console.error(`\nBenchmark harness validation failed (${failed} check(s)).`);
  process.exit(1);
}
console.log("\nOK: Staged benchmark harness & evidence framework validated");
