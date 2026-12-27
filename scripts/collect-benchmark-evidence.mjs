#!/usr/bin/env node
/**
 * Collect and record benchmark evidence for a Larekmart benchmark stage.
 *
 * Captures:
 *  - k6 summary results (actual HTTP RPS, iteration rate, dropped iterations,
 *    p50/p95/p99 latency, error/timeout rates)
 *  - Prometheus infrastructure signals (DB latency/locks/connection wait,
 *    Redis latency & primary utilization, Kafka event age/lag/DLQ, pod restarts
 *    and OOMs, node count)
 *  - Durable ledger counts from PostgreSQL + MongoDB
 *  - Exact inventory invariant: availableQuantity + reservedQuantity + soldQuantity = quantity
 *
 * Every source is recorded as available=true/false. Missing infrastructure is
 * reported honestly as `available: false` — values are never fabricated.
 *
 * Usage:
 *   node scripts/collect-benchmark-evidence.mjs \
 *     --stage target \
 *     --k6-summary infrastructure/load-tests/results/<run>/target-k6-summary.json \
 *     --out infrastructure/load-tests/results/<run>
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
function argValue(flag, fallback = null) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}
const stage = argValue("--stage", "adhoc");
const runId = argValue(
  "--run-id",
  process.env.BENCHMARK_RUN_ID ||
    new Date().toISOString().replace(/[:.]/g, "-"),
);
const outDir = resolve(
  argValue(
    "--out",
    join("infrastructure/load-tests/results", `${runId}-${stage}`),
  ),
);
const k6SummaryPath = argValue("--k6-summary", null);
const failureInjection = argValue("--failure-injection", null);
const baselinePath = argValue("--baseline", null);
const requireLive = args.includes("--require-live");

const PROMETHEUS_URL = (
  process.env.PROMETHEUS_URL || "http://localhost:9090"
).replace(/\/$/, "");
const PROM_TIMEOUT_MS = Number(process.env.PROM_TIMEOUT_MS || "5000");
const NAMESPACE = process.env.KUBECTL_NAMESPACE || "larekmart";
const PSQL_BIN = process.env.PSQL_BIN || "psql";
const MONGOSH_BIN = process.env.MONGOSH_BIN || "mongosh";
const INVENTORY_DB_URL =
  process.env.INVENTORY_DATABASE_URL ||
  process.env.INVENTORY_DB_URL ||
  process.env.DATABASE_URL ||
  "";
const MONGODB_URI = process.env.MONGODB_URI || "";

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round(v, digits = 3) {
  return typeof v === "number" ? Number(v.toFixed(digits)) : null;
}

async function promQuery(query) {
  const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(query)}`;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(PROM_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (json.status !== "success") {
      throw new Error(json.error || "query failed");
    }
    const result = json.data?.result ?? [];
    return { available: true, query, result };
  } catch (err) {
    return {
      available: false,
      query,
      result: [],
      error: String(err?.message || err),
    };
  }
}

function scalarFrom(result) {
  const first = result?.[0];
  if (!first || !Array.isArray(first.value)) return null;
  return num(first.value[1]);
}

const PROM_QUERIES = {
  actualHttpRps:
    'sum(rate(http_requests_total{service=~"api-gateway|inventory-service|order-service|product-service|search-service|cart-service|pricing-service|payment-service"}[1m]))',
  gatewayHttpRps: 'sum(rate(http_requests_total{service="api-gateway"}[1m]))',
  httpErrorRate:
    'sum(rate(http_requests_total{status=~"5.."}[1m])) / clamp_min(sum(rate(http_requests_total[1m])), 1e-9)',
  latencyP50Ms: 'max(http_request_duration_ms{quantile="0.5"})',
  latencyP95ApproxMs: 'max(http_request_duration_ms{quantile="0.9"})',
  latencyP99Ms: 'max(http_request_duration_ms{quantile="0.99"})',
  dbQueryLatencyMs:
    'max(pg_stat_activity_max_tx_duration{datname=~"inventory_db|order_db"}) * 1000',
  dbLocks:
    'sum(pg_locks_count{datname="inventory_db",mode!~"AccessShareLock|RowShareLock"})',
  dbConnectionWait: "max(pgbouncer_pools_client_waiting_connections)",
  dbActiveConnections: "sum(pgbouncer_pools_server_active_connections)",
  redisLatencyMs:
    "sum(rate(redis_commands_duration_seconds_total[1m])) / clamp_min(sum(rate(redis_commands_total[1m])), 1e-9) * 1000",
  redisPrimaryUtilization:
    'max(redis_memory_used_bytes{job=~"redis|redis-state"} / clamp_min(redis_memory_max_bytes{job=~"redis|redis-state"}, 1))',
  redisUpMin: 'min(redis_up{job=~"redis|redis-state"})',
  kafkaEventAgeSeconds: "max(kafka_consumer_event_age_seconds)",
  kafkaLagMessages: "sum(kafka_consumergroup_lag_sum)",
  kafkaLagByGroup: "sum by (consumergroup) (kafka_consumergroup_lag_sum)",
  kafkaDlqRoutedTotal: "sum(kafka_consumer_dlq_messages_total)",
  kafkaDlqUnreadMessages: "sum(larekmart_kafka_dlq_unread_messages)",
  kafkaEventsConsumedRate: "sum(rate(kafka_consumer_events_total[1m]))",
  podRestartsRecent: `sum(increase(kube_pod_container_status_restarts_total{namespace="${NAMESPACE}"}[15m]))`,
  podRestartsTotal: `sum(kube_pod_container_status_restarts_total{namespace="${NAMESPACE}"})`,
  oomKillsTotal: `sum(kube_pod_container_status_terminated_reason{namespace="${NAMESPACE}",reason="OOMKilled"}) or vector(0)`,
  nodeCount: "count(kube_node_info)",
  karpenterNodesCreated: "sum(karpenter_nodes_created_total)",
};

async function collectPrometheus() {
  const entries = await Promise.all(
    Object.entries(PROM_QUERIES).map(async ([key, query]) => {
      const res = await promQuery(query);
      if (key === "kafkaLagByGroup") {
        return [key, res];
      }
      return [
        key,
        {
          available: res.available,
          query: res.query,
          value: res.available ? scalarFrom(res.result) : null,
          ...(res.error ? { error: res.error } : {}),
        },
      ];
    }),
  );
  return Object.fromEntries(entries);
}

function runCommand(bin, cmdArgs, timeout = 15000) {
  try {
    const output = execFileSync(bin, cmdArgs, {
      encoding: "utf8",
      timeout,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { available: true, output: output.trim() };
  } catch (err) {
    const stderr = String(err?.stderr || err?.message || err);
    return {
      available: false,
      error: stderr.split("\n")[0].slice(0, 240),
    };
  }
}

function collectKubectl() {
  const pods = runCommand("kubectl", [
    "get",
    "pods",
    "-n",
    NAMESPACE,
    "-o",
    "json",
  ]);
  if (pods.available) {
    try {
      const data = JSON.parse(pods.output);
      const items = data.items || [];
      let restarts = 0;
      let oomKilled = 0;
      let ready = 0;
      for (const pod of items) {
        for (const cs of pod.status?.containerStatuses || []) {
          restarts += cs.restartCount || 0;
          const lastTerminated =
            cs.lastState?.terminated?.reason || cs.state?.terminated?.reason;
          const waiting = cs.state?.waiting?.reason;
          if (lastTerminated === "OOMKilled" || waiting === "OOMKilled") {
            oomKilled += 1;
          }
          if (cs.ready) ready += 1;
        }
      }
      const nodes = runCommand("kubectl", ["get", "nodes", "-o", "json"]);
      let nodeCount = null;
      let nodeNames = [];
      if (nodes.available) {
        try {
          const nd = JSON.parse(nodes.output);
          nodeCount = (nd.items || []).length;
          nodeNames = (nd.items || [])
            .map((n) => n.metadata?.name)
            .filter(Boolean);
        } catch {
          nodeCount = null;
        }
      }
      return {
        pods: {
          available: true,
          totalPods: items.length,
          readyContainers: ready,
          restarts,
          oomKilled,
        },
        nodes: nodes.available
          ? { available: true, nodeCount, nodeNames }
          : { available: false, nodeCount: null, error: nodes.error },
      };
    } catch (err) {
      return {
        pods: { available: false, error: `parse error: ${err.message}` },
        nodes: { available: false, error: "kubectl pods parse failed" },
      };
    }
  }
  return {
    pods: { available: false, error: pods.error },
    nodes: { available: false, error: "kubectl unavailable" },
  };
}

function collectInventoryDatabase() {
  const sqlByKey = {
    inventoryInvariant: `SELECT COUNT(*) FILTER (WHERE "availableQuantity" < 0 OR "reservedQuantity" < 0 OR "soldQuantity" < 0 OR ("availableQuantity" + "reservedQuantity" + "soldQuantity") <> "quantity") AS invariant_violations, COUNT(*) AS checked_rows FROM inventory_items;`,
    durableReservations: `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status = 'CONFIRMED') AS confirmed FROM inventory_reservations;`,
  };
  if (!INVENTORY_DB_URL) {
    return {
      available: false,
      error: "INVENTORY_DATABASE_URL / DATABASE_URL not set",
      invariant: {
        expression:
          "availableQuantity + reservedQuantity + soldQuantity = quantity",
        ledgerAuthority:
          "PostgreSQL inventory_db.inventory_items (durable source of truth)",
        violations: null,
        checkedRows: null,
      },
      durableReservations: null,
    };
  }
  const invariantRun = runCommand(PSQL_BIN, [
    INVENTORY_DB_URL,
    "-At",
    "-F",
    "|",
    "-c",
    sqlByKey.inventoryInvariant,
  ]);
  if (!invariantRun.available) {
    return {
      available: false,
      error: invariantRun.error,
      invariant: {
        expression:
          "availableQuantity + reservedQuantity + soldQuantity = quantity",
        ledgerAuthority:
          "PostgreSQL inventory_db.inventory_items (durable source of truth)",
        violations: null,
        checkedRows: null,
      },
      durableReservations: null,
    };
  }
  const [violationsRaw, checkedRowsRaw] = invariantRun.output.split("|");
  const reservationsRun = runCommand(PSQL_BIN, [
    INVENTORY_DB_URL,
    "-At",
    "-F",
    "|",
    "-c",
    sqlByKey.durableReservations,
  ]);
  let totalReservations = null;
  let confirmedReservations = null;
  if (reservationsRun.available) {
    const [totalRaw, confirmedRaw] = reservationsRun.output.split("|");
    totalReservations = num(totalRaw);
    confirmedReservations = num(confirmedRaw);
  }
  return {
    available: true,
    invariant: {
      expression:
        "availableQuantity + reservedQuantity + soldQuantity = quantity",
      ledgerAuthority:
        "PostgreSQL inventory_db.inventory_items (durable source of truth)",
      violations: num(violationsRaw),
      checkedRows: num(checkedRowsRaw),
    },
    durableReservations: {
      available: reservationsRun.available,
      total: totalReservations,
      confirmed: confirmedReservations,
      ...(reservationsRun.available ? {} : { error: reservationsRun.error }),
    },
  };
}

function collectOrdersDatabase() {
  if (!MONGODB_URI) {
    return {
      available: false,
      error: "MONGODB_URI not set",
      durableOrders: null,
    };
  }
  const evalScript =
    "JSON.stringify({total: db.orders.countDocuments({}), confirmed: db.orders.countDocuments({status: {$in: ['confirmed','processing','shipped','delivered']}})})";
  const run = runCommand(
    MONGOSH_BIN,
    [MONGODB_URI, "--quiet", "--eval", evalScript],
    20000,
  );
  if (!run.available) {
    return { available: false, error: run.error, durableOrders: null };
  }
  try {
    const parsed = JSON.parse(run.output.split("\n").pop());
    return {
      available: true,
      durableOrders: {
        total: num(parsed.total),
        confirmed: num(parsed.confirmed),
      },
    };
  } catch (err) {
    return {
      available: false,
      error: `mongosh parse error: ${err.message}`,
      durableOrders: null,
    };
  }
}

function parseK6Summary(path) {
  if (!path) return null;
  if (!existsSync(path)) {
    return { available: false, error: `k6 summary not found: ${path}` };
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    const metrics = raw.metrics || {};
    const values = (name) => metrics[name]?.values ?? metrics[name] ?? {};
    const httpReqs = values("http_reqs");
    const duration = values("http_req_duration");
    const failed = values("http_req_failed");
    const timeout = values("marketplace_timeout_rate");
    const dropped = values("dropped_iterations");
    const iterations = values("iterations");
    const unexpected = values("marketplace_unexpected_error_rate");
    const checks = values("checks");
    const workload = {};
    for (const key of [
      "marketplace_browse_duration_ms",
      "marketplace_search_duration_ms",
      "marketplace_cart_duration_ms",
      "marketplace_checkout_duration_ms",
      "marketplace_hot_sku_fast_reject_ms",
    ]) {
      const v = values(key);
      if (Object.keys(v).length > 0) {
        workload[key] = {
          p50: round(num(v.med ?? v["p(50)"])),
          p95: round(num(v["p(95)"])),
          p99: round(num(v["p(99)"])),
        };
      }
    }
    return {
      available: true,
      source: path,
      actualHttpRps: round(num(httpReqs.rate)),
      totalHttpRequests: num(httpReqs.count),
      iterationRate: round(num(iterations.rate)),
      totalIterations: num(iterations.count),
      droppedIterations: num(dropped.count),
      latencyMs: {
        p50: round(num(duration.med ?? duration["p(50)"])),
        p95: round(num(duration["p(95)"])),
        p99: round(num(duration["p(99)"])),
        avg: round(num(duration.avg)),
        min: round(num(duration.min)),
        max: round(num(duration.max)),
      },
      errorRate: round(num(unexpected.rate ?? failed.rate), 6),
      httpFailedRate: round(num(failed.rate), 6),
      timeoutRate: round(num(timeout.rate), 6),
      checks: {
        passes: num(checks.passes),
        fails: num(checks.fails),
      },
      workloadLatencyMs: workload,
    };
  } catch (err) {
    return { available: false, error: `parse error: ${err.message}` };
  }
}

function deriveSummary(evidence) {
  const k6 = evidence.k6Summary;
  const prom = evidence.prometheus;
  return {
    actualHttpRps:
      k6?.available && k6.actualHttpRps !== null
        ? k6.actualHttpRps
        : (prom.actualHttpRps?.value ?? null),
    iterationRate: k6?.available ? k6.iterationRate : null,
    droppedIterations: k6?.available ? k6.droppedIterations : null,
    latencyMs: k6?.available
      ? k6.latencyMs
      : {
          p50: prom.latencyP50Ms?.value ?? null,
          p95: null,
          p99: prom.latencyP99Ms?.value ?? null,
        },
    errorRate:
      k6?.available && k6.errorRate !== null
        ? k6.errorRate
        : (prom.httpErrorRate?.value ?? null),
    timeoutRate: k6?.available ? k6.timeoutRate : null,
    dbQueryLatencyMs: prom.dbQueryLatencyMs?.value ?? null,
    dbLocks: prom.dbLocks?.value ?? null,
    dbConnectionWait: prom.dbConnectionWait?.value ?? null,
    redisLatencyMs: prom.redisLatencyMs?.value ?? null,
    redisPrimaryUtilization: prom.redisPrimaryUtilization?.value ?? null,
    kafkaEventAgeSeconds: prom.kafkaEventAgeSeconds?.value ?? null,
    kafkaLagMessages: prom.kafkaLagMessages?.value ?? null,
    kafkaDlqUnreadMessages: prom.kafkaDlqUnreadMessages?.value ?? null,
    durableReservations: evidence.databases.inventory.durableReservations,
    durableOrders: evidence.databases.orders.durableOrders,
    inventoryInvariant: evidence.databases.inventory.invariant,
    podRestarts: prom.podRestartsRecent?.value ?? null,
    oomKills: prom.oomKillsTotal?.value ?? null,
    nodeCount:
      prom.nodeCount?.value ?? evidence.kubectl.nodes.nodeCount ?? null,
  };
}

function buildSummaryMarkdown(evidence) {
  const s = evidence.summary;
  const lines = [
    `# Benchmark Evidence — ${evidence.stage}`,
    "",
    `- Run ID: \`${evidence.runId}\``,
    `- Captured at: ${evidence.capturedAt}`,
    `- Execution mode: **${evidence.executionMode}**`,
    `- Failure injection: ${evidence.failureInjection ? `\`${evidence.failureInjection}\`` : "none"}`,
    "",
    "## HTTP & latency",
    "",
    "| Metric | Value |",
    "| --- | --- |",
    `| Actual HTTP RPS | ${s.actualHttpRps ?? "unavailable"} |`,
    `| Iteration rate (iter/s) | ${s.iterationRate ?? "unavailable"} |`,
    `| Dropped iterations | ${s.droppedIterations ?? "unavailable"} |`,
    `| Latency p50 / p95 / p99 (ms) | ${s.latencyMs.p50 ?? "—"} / ${s.latencyMs.p95 ?? "—"} / ${s.latencyMs.p99 ?? "—"} |`,
    `| Error rate | ${s.errorRate ?? "unavailable"} |`,
    `| Timeout rate | ${s.timeoutRate ?? "unavailable"} |`,
    "",
    "## Infrastructure",
    "",
    "| Signal | Value |",
    "| --- | --- |",
    `| DB query latency (ms) | ${s.dbQueryLatencyMs ?? "unavailable"} |`,
    `| DB locks (non-share) | ${s.dbLocks ?? "unavailable"} |`,
    `| DB connection wait (PgBouncer) | ${s.dbConnectionWait ?? "unavailable"} |`,
    `| Redis latency (ms) | ${s.redisLatencyMs ?? "unavailable"} |`,
    `| Redis primary utilization | ${s.redisPrimaryUtilization ?? "unavailable"} |`,
    `| Kafka event age (s) | ${s.kafkaEventAgeSeconds ?? "unavailable"} |`,
    `| Kafka consumer lag | ${s.kafkaLagMessages ?? "unavailable"} |`,
    `| Kafka DLQ unread | ${s.kafkaDlqUnreadMessages ?? "unavailable"} |`,
    `| Pod restarts (15m) | ${s.podRestarts ?? "unavailable"} |`,
    `| OOMKills | ${s.oomKills ?? "unavailable"} |`,
    `| Node count | ${s.nodeCount ?? "unavailable"} |`,
    "",
    "## Durable ledger & invariant",
    "",
    `- Invariant: \`${s.inventoryInvariant.expression}\``,
    `- Ledger authority: ${s.inventoryInvariant.ledgerAuthority ?? "PostgreSQL"}`,
    `- Checked rows: ${s.inventoryInvariant.checkedRows ?? "unavailable"}`,
    `- Invariant violations: **${s.inventoryInvariant.violations ?? "unavailable"}**`,
    `- Durable reservations: ${s.durableReservations?.total ?? "unavailable"} (confirmed: ${s.durableReservations?.confirmed ?? "unavailable"})`,
    `- Durable orders: ${s.durableOrders?.total ?? "unavailable"} (confirmed: ${s.durableOrders?.confirmed ?? "unavailable"})`,
    "",
  ];
  return lines.join("\n");
}

async function main() {
  const [prometheus, kubectl] = await Promise.all([
    collectPrometheus(),
    Promise.resolve(collectKubectl()),
  ]);
  const inventoryDb = collectInventoryDatabase();
  const ordersDb = collectOrdersDatabase();

  const evidence = {
    schemaVersion: "1.0",
    runId,
    stage,
    capturedAt: new Date().toISOString(),
    failureInjection,
    environment: {
      prometheusConfigured: Boolean(PROMETHEUS_URL),
      namespace: NAMESPACE,
      inventoryDatabaseConfigured: Boolean(INVENTORY_DB_URL),
      mongodbConfigured: Boolean(MONGODB_URI),
    },
    k6Summary: parseK6Summary(k6SummaryPath),
    prometheus,
    kubectl,
    databases: { inventory: inventoryDb, orders: ordersDb },
    baseline: null,
    summary: null,
  };

  evidence.summary = deriveSummary(evidence);

  if (baselinePath && existsSync(baselinePath)) {
    try {
      const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
      evidence.baseline = {
        path: baselinePath,
        summary: baseline.summary ?? null,
      };
    } catch (err) {
      evidence.baseline = { path: baselinePath, error: String(err.message) };
    }
  }

  const promAvailable = Object.values(prometheus).some((p) => p.available);
  const anyLive =
    promAvailable ||
    inventoryDb.available ||
    ordersDb.available ||
    kubectl.pods.available ||
    (evidence.k6Summary?.available ?? false);
  evidence.executionMode = anyLive
    ? promAvailable
      ? "live"
      : "partial"
    : "unavailable";

  const invariantViolations = inventoryDb.invariant.violations;
  evidence.invariantCheck = {
    passed: invariantViolations === null ? null : invariantViolations === 0,
    violations: invariantViolations,
  };

  mkdirSync(outDir, { recursive: true });
  const jsonPath = join(outDir, `${stage}-evidence.json`);
  writeFileSync(jsonPath, `${JSON.stringify(evidence, null, 2)}\n`);
  writeFileSync(
    join(outDir, `${stage}-summary.md`),
    `${buildSummaryMarkdown(evidence)}\n`,
  );
  writeFileSync(
    join(outDir, `${stage}-evidence.json.meta.json`),
    `${JSON.stringify(
      {
        stage,
        runId,
        capturedAt: evidence.capturedAt,
        executionMode: evidence.executionMode,
        invariantPassed: evidence.invariantCheck.passed,
      },
      null,
      2,
    )}\n`,
  );

  console.log(`Recorded benchmark evidence: ${jsonPath}`);
  console.log(
    `Execution mode: ${evidence.executionMode}; invariant violations: ${
      invariantViolations === null ? "unavailable" : invariantViolations
    }`,
  );

  if (invariantViolations !== null && invariantViolations > 0) {
    console.error(
      `INVENTORY INVARIANT VIOLATION: ${invariantViolations} row(s) violate availableQuantity + reservedQuantity + soldQuantity = quantity`,
    );
    process.exit(2);
  }
  if (requireLive && !anyLive) {
    console.error("No live evidence source was reachable (--require-live).");
    process.exit(3);
  }
}

main().catch((err) => {
  console.error(String(err?.stack || err));
  process.exit(1);
});
