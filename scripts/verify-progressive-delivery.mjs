#!/usr/bin/env node
/**
 * Verify progressive delivery & automated rollback configuration.
 *
 * Checks:
 *  - Argo Rollouts canary Rollout is complete and gated by analysis
 *  - AnalysisTemplates have Prometheus provider + explicit failure conditions
 *  - NGINX canary routing targets the dedicated API ingress (ingress split)
 *  - Rollback script exists, is executable, and supports both Rollout + Deployment
 *  - Documentation exists
 */
import { readFileSync, statSync } from "node:fs";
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
  try {
    statSync(join(root, rel));
    return true;
  } catch {
    return false;
  }
}

const deliveryDir = "infrastructure/kubernetes/delivery";
const rollout = exists(`${deliveryDir}/rollout-api-gateway.yaml`)
  ? read(`${deliveryDir}/rollout-api-gateway.yaml`)
  : "";
const analysis = exists(`${deliveryDir}/analysis-templates.yaml`)
  ? read(`${deliveryDir}/analysis-templates.yaml`)
  : "";
const ingress = read("infrastructure/kubernetes/base/ingress.yaml");

check("delivery bundle files exist", () => {
  for (const f of [
    "kustomization.yaml",
    "analysis-templates.yaml",
    "rollout-api-gateway.yaml",
    "README.md",
  ]) {
    assert(exists(`${deliveryDir}/${f}`), `missing ${deliveryDir}/${f}`);
  }
});

check("Rollout declares canary strategy with stable/canary services", () => {
  assert(rollout.includes("kind: Rollout"), "Rollout kind missing");
  assert(
    rollout.includes("name: larekmart-api-gateway"),
    "rollout name missing",
  );
  assert(
    rollout.includes("stableService: larekmart-api-gateway"),
    "stableService missing",
  );
  assert(
    rollout.includes("canaryService: larekmart-api-gateway-canary"),
    "canaryService missing",
  );
  assert(
    rollout.includes("kind: Service") &&
      rollout.includes("name: larekmart-api-gateway-canary"),
    "canary Service missing",
  );
});

check("Rollout uses NGINX traffic routing on dedicated API ingress", () => {
  assert(rollout.includes("nginx:"), "nginx trafficRouting missing");
  assert(
    rollout.includes("stableIngress: larekmart-api-ingress"),
    "stableIngress must be larekmart-api-ingress",
  );
  assert(
    ingress.includes("name: larekmart-api-ingress") &&
      ingress.includes("api.larekmart.com"),
    "base ingress split missing larekmart-api-ingress",
  );
  // The frontend ingress must not also claim api.larekmart.com
  const mainIngressSlice = ingress.split("---")[0] ?? "";
  assert(
    !mainIngressSlice.includes("api.larekmart.com"),
    "api.larekmart.com should only be on the dedicated API ingress",
  );
});

check("Rollout progresses through 10/25/50/75/100 weights with pauses", () => {
  const steps = rollout.slice(rollout.indexOf("steps:"));
  for (const weight of [
    "setWeight: 10",
    "setWeight: 25",
    "setWeight: 50",
    "setWeight: 75",
    "setWeight: 100",
  ]) {
    assert(steps.includes(weight), `missing step ${weight}`);
  }
  assert(
    (steps.match(/pause:/g) ?? []).length >= 4,
    "expected pause steps between weights",
  );
});

check("Rollout attaches analysis templates for automatic abort", () => {
  assert(rollout.includes("analysis:"), "analysis block missing");
  assert(
    rollout.includes("templateName: success-rate"),
    "success-rate template not attached",
  );
  assert(
    rollout.includes("templateName: latency-p99"),
    "latency-p99 template not attached",
  );
  assert(
    rollout.includes("progressDeadlineAbort: true"),
    "progressDeadlineAbort must be true",
  );
  assert(
    rollout.includes("abortScaleDownDelaySeconds:"),
    "abortScaleDownDelaySeconds missing",
  );
  assert(
    rollout.includes("progressDeadlineSeconds:"),
    "progressDeadlineSeconds missing",
  );
});

check("AnalysisTemplates evaluate Prometheus with failure conditions", () => {
  assert(
    analysis.includes("kind: AnalysisTemplate"),
    "AnalysisTemplate kind missing",
  );
  for (const name of ["success-rate", "latency-p99", "checkout-availability"]) {
    assert(
      analysis.includes(`name: ${name}`),
      `missing AnalysisTemplate ${name}`,
    );
  }
  assert(analysis.includes("prometheus:"), "prometheus provider missing");
  assert(
    analysis.includes(
      "kube-prometheus-stack-prometheus.observability.svc.cluster.local:9090",
    ),
    "prometheus address missing",
  );
  assert(analysis.includes("successCondition:"), "successCondition missing");
  assert(analysis.includes("failureCondition:"), "failureCondition missing");
  assert(analysis.includes("failureLimit:"), "failureLimit missing");
  assert(
    analysis.includes("http_requests_total"),
    "success query missing http_requests_total",
  );
  assert(
    analysis.includes('quantile="0.99"') ||
      analysis.includes('quantile=\\"0.99\\"'),
    "latency query missing p99 quantile",
  );
});

check("Rollback script is safe and supports Rollout + Deployment", () => {
  const rel = "scripts/rollback-deployment.sh";
  assert(exists(rel), "rollback script missing");
  const st = statSync(join(root, rel));
  assert((st.mode & 0o111) !== 0, "rollback script must be executable");
  const script = read(rel);
  assert(script.includes("set -euo pipefail"), "missing strict shell mode");
  assert(script.includes("--dry-run"), "missing --dry-run support");
  assert(script.includes("argo rollouts abort"), "missing rollout abort");
  assert(script.includes("argo rollouts undo"), "missing rollout undo");
  assert(script.includes("kubectl rollout undo"), "missing deployment undo");
  assert(
    script.includes("rollout status"),
    "missing rollout status verification",
  );
});

check("Progressive delivery docs exist and describe the flow", () => {
  const doc = read("docs/PROGRESSIVE-DELIVERY.md");
  for (const token of [
    "10%",
    "25%",
    "50%",
    "75%",
    "100%",
    "larekmart-api-ingress",
    "success-rate",
    "latency-p99",
    "rollback-deployment.sh",
  ]) {
    assert(
      doc.includes(token),
      `docs/PROGRESSIVE-DELIVERY.md missing "${token}"`,
    );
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
  console.error(
    `\nProgressive delivery validation failed (${failed} check(s)).`,
  );
  process.exit(1);
}
console.log("\nOK: Progressive delivery & automated rollback validated");
