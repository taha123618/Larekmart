#!/usr/bin/env node
/**
 * Validates SLO definitions, error-budget alerting, runbook coverage, and
 * scheduled chaos automation.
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

const recording = read(
  "infrastructure/observability/prometheus/rules/slo-recording.yml",
);
const sloAlerts = read(
  "infrastructure/observability/prometheus/rules/slo-alerts.yml",
);
const baseAlerts = read(
  "infrastructure/observability/prometheus/rules/alerts.yml",
);
const promRule = read(
  "infrastructure/kubernetes/base/observability/slo-prometheus-rules.yaml",
);
const kustomization = read("infrastructure/kubernetes/base/kustomization.yaml");
const sloDoc = read("docs/SLO.md");
const runbookIndex = read("docs/runbooks/INDEX.md");

const slos = ["browsing", "search", "inventory", "checkout"];

// 1. Recording rules
for (const slo of slos) {
  for (const window of ["5m", "30m", "1h", "6h"]) {
    if (!recording.includes(`slo:${slo}_availability:ratio_${window}`)) {
      fail(`slo-recording.yml missing slo:${slo}_availability:ratio_${window}`);
    }
    if (
      !recording.includes(`slo:${slo}_error_budget_burn_rate:ratio_${window}`)
    ) {
      fail(
        `slo-recording.yml missing slo:${slo}_error_budget_burn_rate:ratio_${window}`,
      );
    }
  }
  if (!recording.includes(`slo:${slo}_latency:p99_ms`)) {
    fail(`slo-recording.yml missing latency SLI for ${slo}`);
  }
  if (!recording.includes("http_requests_total")) {
    fail("slo-recording.yml does not use http_requests_total SLI");
  }
  if (!recording.includes('quantile="0.99"')) {
    fail(
      'slo-recording.yml latency SLI must use quantile="0.99" (exported summary quantile)',
    );
  }
}
ok(
  "SLO recording rules cover browsing/search/inventory/checkout with multi-window burn rates",
);

// 2. Error-budget alerts
for (const slo of slos) {
  const prefix = slo.charAt(0).toUpperCase() + slo.slice(1);
  for (const suffix of [
    "ErrorBudgetBurnCritical",
    "ErrorBudgetBurnWarning",
    "LatencySloBreach",
  ]) {
    if (!sloAlerts.includes(`${prefix}${suffix}`)) {
      fail(`slo-alerts.yml missing ${prefix}${suffix}`);
    }
  }
}
if (
  !sloAlerts.includes("> 14.4") ||
  !sloAlerts.includes("> 6") ||
  !sloAlerts.includes("runbook_url")
) {
  fail(
    "slo-alerts.yml missing burn-rate thresholds or runbook_url annotations",
  );
}
if (!sloAlerts.includes("SloErrorBudgetExhausted")) {
  fail("slo-alerts.yml missing SloErrorBudgetExhausted");
}
ok(
  "SLO alerts implement multi-window burn-rate + latency breaches with runbook URLs",
);

// 3. PrometheusRule operator manifest parity
if (!kustomization.includes("observability/slo-prometheus-rules.yaml")) {
  fail("slo-prometheus-rules.yaml not referenced in base kustomization");
}
if (!promRule.includes("kind: PrometheusRule")) {
  fail("slo-prometheus-rules.yaml is not a PrometheusRule");
}
if (!promRule.includes("namespace: observability")) {
  fail(
    "PrometheusRule must be in the observability namespace where Prometheus runs",
  );
}
if (!promRule.includes("release: kube-prometheus-stack")) {
  fail("PrometheusRule missing release=kube-prometheus-stack label selector");
}
const extractNames = (text, key) =>
  [...text.matchAll(new RegExp(`- ${key}: ([A-Za-z0-9_]+)`, "g"))].map(
    (m) => m[1],
  );
for (const record of extractNames(recording, "record")) {
  if (!promRule.includes(record)) {
    fail(`PrometheusRule out of sync: missing record ${record}`);
  }
}
for (const alert of extractNames(sloAlerts, "alert")) {
  if (!promRule.includes(alert)) {
    fail(`PrometheusRule out of sync: missing alert ${alert}`);
  }
}
ok("PrometheusRule manifest matches SLO recording + alert rule files");

// 3b. Platform alert PrometheusRule parity (Kubernetes Prometheus Operator)
const platformRule = read(
  "infrastructure/kubernetes/observability/monitoring/prometheusrule-platform.yaml",
);
if (!platformRule.includes("kind: PrometheusRule")) {
  fail("prometheusrule-platform.yaml is not a PrometheusRule");
}
if (!platformRule.includes("namespace: observability")) {
  fail("platform PrometheusRule must be in the observability namespace");
}
if (!platformRule.includes("release: kube-prometheus-stack")) {
  fail(
    "platform PrometheusRule missing release=kube-prometheus-stack label selector",
  );
}
let platformRuleComplete = true;
for (const alert of extractNames(baseAlerts, "alert")) {
  if (!platformRule.includes(`- alert: ${alert}`)) {
    fail(`platform PrometheusRule out of sync: missing alert ${alert}`);
    platformRuleComplete = false;
  }
}
if (platformRuleComplete) {
  ok("Platform PrometheusRule mirrors every alert in alerts.yml");
}

// 3c. Data-plane exporter, ServiceMonitor and NetworkPolicy parity
const exportersFile =
  "infrastructure/kubernetes/base/data/metrics-exporters.yaml";
const exporters = read(exportersFile);
const dataMonitors = read(
  "infrastructure/kubernetes/observability/monitoring/servicemonitors-data.yaml",
);
const baseNetpol = read(
  "infrastructure/kubernetes/base/network-policies/network-policies.yaml",
);
const prodKustomization = read(
  "infrastructure/kubernetes/overlays/production/kustomization.yaml",
);
const prodDataPlane = read(
  "infrastructure/kubernetes/overlays/production/data-external-services.yaml",
);
const prodRedisExporter = read(
  "infrastructure/kubernetes/overlays/production/redis-metrics-exporter.yaml",
);
const prodBootstrap = read(
  "infrastructure/kubernetes/overlays/production/postgres-bootstrap-job.yaml",
);
const prodEgress = read(
  "infrastructure/kubernetes/overlays/production/network-policies-external.yaml",
);

if (!kustomization.includes("data/metrics-exporters.yaml")) {
  fail("metrics-exporters.yaml not referenced in base kustomization");
}
if (!kustomization.includes("network-policies/network-policies.yaml")) {
  fail("network-policies.yaml not referenced in base kustomization");
}
const exporterNames = [
  "postgres-exporter",
  "pgbouncer-exporter",
  "mongodb-exporter",
  "kafka-exporter",
];
for (const name of exporterNames) {
  const matches = exporters.match(new RegExp(`name: ${name}\\b`, "g")) ?? [];
  if (matches.length < 2) {
    fail(
      `metrics-exporters.yaml must define a Deployment and Service named ${name}`,
    );
  }
  if (!dataMonitors.includes(`name: ${name}\n`)) {
    fail(`servicemonitors-data.yaml missing ServiceMonitor ${name}`);
  }
  if (!dataMonitors.includes(`app.kubernetes.io/name: ${name}`)) {
    fail(`servicemonitors-data.yaml selector does not target ${name}`);
  }
}
if (/image:\s*\S+:latest\b/.test(exporters)) {
  fail("metrics-exporters.yaml must pin exporter image tags (no :latest)");
}
for (const port of [
  8080, 9090, 9121, 9122, 9127, 9187, 9200, 9216, 9308, 9363, 8030, 8081, 9000,
]) {
  if (!new RegExp(`port: ${port}\\b`).test(baseNetpol)) {
    fail(
      `base network-policies missing scrape/egress allowance for port ${port}`,
    );
  }
}
if (!baseNetpol.includes("kubernetes.io/metadata.name: observability")) {
  fail("allow-prometheus-scrape must permit the observability namespace");
}
if (!baseNetpol.includes("name: allow-data-plane-ingress")) {
  fail("base network-policies missing allow-data-plane-ingress policy");
}
if (!baseNetpol.includes("port: 6433") || !baseNetpol.includes("port: 8123")) {
  fail(
    "allow-cluster-egress missing pgbouncer-read (6433) or clickhouse (8123)",
  );
}

// Production hybrid data-plane consistency
if (!prodDataPlane.includes('POSTGRES_USER: "larekmart_admin"')) {
  fail(
    "production data-external-services must set POSTGRES_USER=larekmart_admin",
  );
}
if (!/REDIS_URL: "rediss:\/\//.test(prodDataPlane)) {
  fail("production data-external-services must use rediss:// for REDIS_URL");
}
for (const resource of [
  "redis-metrics-exporter.yaml",
  "postgres-bootstrap-job.yaml",
  "network-policies-external.yaml",
]) {
  if (!prodKustomization.includes(resource)) {
    fail(`production kustomization.yaml does not include ${resource}`);
  }
}
if (
  !prodRedisExporter.includes("kind: Deployment") ||
  !prodRedisExporter.includes("rediss://")
) {
  fail("production redis-metrics-exporter must deploy a TLS redis-exporter");
}
if (!prodRedisExporter.includes("app.kubernetes.io/name: redis\n")) {
  fail(
    "production redis-exporter Service must carry app.kubernetes.io/name: redis",
  );
}
if (
  !prodBootstrap.includes("kind: Job") ||
  !prodBootstrap.includes("recommendation_db")
) {
  fail(
    "production postgres-bootstrap-job must create the per-service databases",
  );
}
if (
  !prodEgress.includes("10.20.0.0/16") ||
  !prodEgress.includes("allow-egress-to-managed-data-plane")
) {
  fail(
    "production network-policies-external must allow egress to the VPC CIDR",
  );
}
ok(
  "Data-plane exporters, ServiceMonitors, NetworkPolicies and production overlay are in sync",
);

// 4. Runbook coverage for every alert
const allAlerts = new Set([
  ...extractNames(baseAlerts, "alert"),
  ...extractNames(sloAlerts, "alert"),
]);
for (const alert of allAlerts) {
  if (!runbookIndex.includes(`\`${alert}\``)) {
    fail(`docs/runbooks/INDEX.md has no runbook mapping for alert ${alert}`);
  }
}
const linkedRunbooks = [...runbookIndex.matchAll(/\]\(\.\/([^)]+\.md)\)/g)].map(
  (m) => m[1],
);
for (const rb of new Set(linkedRunbooks)) {
  if (!fs.existsSync(path.join(repoRoot, "docs/runbooks", rb))) {
    fail(`runbook referenced in INDEX.md does not exist: docs/runbooks/${rb}`);
  }
}
for (const required of [
  "error-budget-burn.md",
  "service-down.md",
  "high-error-rate.md",
  "high-latency-p99.md",
  "database-saturation.md",
  "kafka-and-cdc.md",
  "checkout-consistency.md",
  "inventory-integrity.md",
]) {
  if (!fs.existsSync(path.join(repoRoot, "docs/runbooks", required))) {
    fail(`required runbook missing: docs/runbooks/${required}`);
  }
}
ok(`Runbooks cover all ${allAlerts.size} defined alerts`);

// 5. SLO documentation
for (const token of [
  "browsing",
  "search",
  "inventory",
  "checkout",
  "99.9%",
  "99.95%",
  "ErrorBudgetBurnCritical",
  "error budget",
]) {
  if (!sloDoc.toLowerCase().includes(token.toLowerCase())) {
    fail(`docs/SLO.md missing required content: ${token}`);
  }
}
ok(
  "docs/SLO.md documents objectives, burn-rate alerting and error-budget policy",
);

// 6. Automated chaos schedules
const scheduleDir = "infrastructure/chaos/schedules";
const scheduleKustomization = read(`${scheduleDir}/kustomization.yaml`);
const scheduleFiles = fs.existsSync(path.join(repoRoot, scheduleDir))
  ? fs
      .readdirSync(path.join(repoRoot, scheduleDir))
      .filter((f) => f.endsWith(".yaml") && f !== "kustomization.yaml")
  : [];
if (scheduleFiles.length < 5) {
  fail(
    `expected >= 5 scheduled chaos experiments, found ${scheduleFiles.length}`,
  );
}
const schedules = [];
for (const file of scheduleFiles) {
  const content = read(`${scheduleDir}/${file}`);
  if (!scheduleKustomization.includes(file)) {
    fail(`${scheduleDir}/kustomization.yaml does not include ${file}`);
  }
  if (!content.includes("kind: Schedule")) {
    fail(`${file} is not a Chaos Mesh Schedule`);
  }
  if (!/schedule: "[^"]+"/.test(content)) {
    fail(`${file} missing cron schedule expression`);
  }
  if (!content.includes("concurrencyPolicy: Forbid")) {
    fail(`${file} must set concurrencyPolicy: Forbid`);
  }
  if (!content.includes("historyLimit:")) {
    fail(`${file} missing historyLimit`);
  }
  if (
    !/type: (PodChaos|NetworkChaos|StressChaos|IOChaos|Workflow)/.test(content)
  ) {
    fail(`${file} missing chaos type`);
  }
  const name = /name: (weekly-[a-z0-9-]+)/.exec(content)?.[1] ?? file;
  schedules.push(name);
}
const expectedSchedules = [
  "weekly-gateway-pod-kill",
  "weekly-inventory-db-latency",
  "weekly-order-mongo-partition",
  "weekly-kafka-broker-kill",
  "weekly-redis-state-failover",
];
for (const expected of expectedSchedules) {
  if (!schedules.includes(expected)) {
    fail(`missing scheduled chaos drill: ${expected}`);
  }
  if (!sloDoc.includes(expected)) {
    fail(`docs/SLO.md does not document scheduled chaos drill ${expected}`);
  }
}
if (!fs.existsSync(path.join(repoRoot, scheduleDir, "README.md"))) {
  fail("infrastructure/chaos/schedules/README.md missing");
}
ok(`Automated chaos schedules validated (${schedules.join(", ")})`);

if (failures.length > 0) {
  console.error("SLO & chaos validation FAILED:");
  for (const f of failures) console.error(`  FAIL: ${f}`);
  process.exit(1);
}
for (const msg of oks) console.log(`OK: ${msg}`);
console.log(
  "OK: SLOs, error-budget alerts, runbooks and chaos schedules validated",
);
