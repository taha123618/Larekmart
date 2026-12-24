#!/usr/bin/env node
/**
 * Capacity & Connection Budget Gate
 *
 * Validates that declared autoscaling ceilings and datastore pool budgets stay
 * inside the physical capacity envelope encoded in
 * `infrastructure/kubernetes/base/configmaps/workload-connection-budgets.yaml`.
 *
 * Checks:
 *   1. Every HPA maxReplicas and KEDA maxReplicaCount <= MAX_REPLICAS_<WORKLOAD>.
 *   2. PgBouncer manifests match declared DEFAULT_POOL_SIZE budgets.
 *   3. Server-side Postgres connection math stays within max_connections.
 *   4. Every resource listed in base kustomization.yaml exists.
 *   5. Every Deployment in services/ and frontends/ declares topology spread
 *      constraints for zone + host failure-domain separation.
 *
 * Exit code 0 = all gates pass, 1 = violations found.
 * Usage: node scripts/verify-capacity-budgets.mjs [repoRoot]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(process.argv[2] || path.join(__dirname, ".."));

const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf-8");
const exists = (rel) => fs.existsSync(path.join(repoRoot, rel));

function parseConfigMapData(text) {
  const data = {};
  let inData = false;
  for (const line of text.split("\n")) {
    if (/^data:\s*$/.test(line)) {
      inData = true;
      continue;
    }
    if (!inData) continue;
    if (/^\S/.test(line) && !/^\s/.test(line)) {
      if (!line.startsWith("#")) inData = false;
      continue;
    }
    const m = line.match(/^\s+([A-Z0-9_]+):\s*"?([^"#]+?)"?\s*$/);
    if (m) data[m[1]] = m[2].trim();
  }
  return data;
}

function slugToBudgetKey(name) {
  const normalized = name
    .replace(/^larekmart-/, "")
    .replace(/-scaledobject$/, "")
    .replace(/-hpa$/, "")
    .toUpperCase()
    .replace(/-/g, "_");
  return `MAX_REPLICAS_${normalized}`;
}

const violations = [];
const notes = [];

const budgetsRel =
  "infrastructure/kubernetes/base/configmaps/workload-connection-budgets.yaml";
if (!exists(budgetsRel)) {
  console.error(`Missing ${budgetsRel}`);
  process.exit(1);
}
const budgets = parseConfigMapData(read(budgetsRel));

function checkMaxReplicas(manifestRel, kindLabel) {
  if (!exists(manifestRel)) return;
  const docs = read(manifestRel).split(/^---\s*$/m);
  for (const doc of docs) {
    if (/kind:\s*HorizontalPodAutoscaler\b/.test(doc)) {
      const targetMatch = doc.match(
        /scaleTargetRef:\s*\n(?:\s+.*\n)*?\s+name:\s*([^\s#]+)/,
      );
      const maxMatch = doc.match(/maxReplicas:\s*(\d+)/);
      const metaName = doc.match(
        /metadata:\s*\n(?:\s+.*\n)*?\s+name:\s*([^\s#]+)/,
      );
      if (!maxMatch) continue;
      const target = targetMatch?.[1];
      const meta = metaName?.[1];
      // Overlay patches only carry the HPA name (e.g. api-gateway-hpa).
      const workloadName =
        target && target !== "larekmart-api-gateway" ? target : meta || target;
      const key = slugToBudgetKey(workloadName || "");
      const cap = Number(budgets[key]);
      const max = Number(maxMatch[1]);
      if (!Number.isFinite(cap)) {
        violations.push(
          `${kindLabel}: HPA ${meta || target} has no ${key} budget declared`,
        );
      } else if (max > cap) {
        violations.push(
          `${kindLabel}: HPA ${meta || target} maxReplicas=${max} exceeds ${key}=${cap}`,
        );
      }
    }
    if (/kind:\s*ScaledObject\b/.test(doc)) {
      const metaName = doc.match(
        /metadata:\s*\n(?:\s+.*\n)*?\s+name:\s*([^\s#]+)/,
      );
      const maxMatch = doc.match(/maxReplicaCount:\s*(\d+)/);
      if (!maxMatch) continue;
      const meta = metaName?.[1];
      const key = slugToBudgetKey(meta || "");
      const cap = Number(budgets[key]);
      const max = Number(maxMatch[1]);
      if (!Number.isFinite(cap)) {
        violations.push(
          `${kindLabel}: ScaledObject ${meta} has no ${key} budget declared`,
        );
      } else if (max > cap) {
        violations.push(
          `${kindLabel}: ScaledObject ${meta} maxReplicaCount=${max} exceeds ${key}=${cap}`,
        );
      }
    }
  }
}

checkMaxReplicas(
  "infrastructure/kubernetes/base/autoscaling/hpa.yaml",
  "base/hpa",
);
checkMaxReplicas(
  "infrastructure/kubernetes/base/autoscaling/keda-scaledobjects.yaml",
  "base/keda",
);
for (const overlay of ["production"]) {
  for (const file of [
    "hpa-gateway.yaml",
    "hpa-inventory.yaml",
    "hpa-order.yaml",
  ]) {
    checkMaxReplicas(
      `infrastructure/kubernetes/overlays/${overlay}/${file}`,
      `overlays/${overlay}/${file}`,
    );
  }
}

// PgBouncer manifest <-> budget parity
function envValue(text, key) {
  const re = new RegExp(`- name: ${key}\\s*\\n\\s+value: "([^"]+)"`);
  return text.match(re)?.[1];
}
const pgbouncer = read("infrastructure/kubernetes/base/data/pgbouncer.yaml");
const pgbouncerRead = read(
  "infrastructure/kubernetes/base/data/pgbouncer-read.yaml",
);
if (
  envValue(pgbouncer, "DEFAULT_POOL_SIZE") !==
  budgets.PGBOUNCER_WRITE_DEFAULT_POOL_SIZE
) {
  violations.push(
    `pgbouncer DEFAULT_POOL_SIZE=${envValue(pgbouncer, "DEFAULT_POOL_SIZE")} does not match budget ${budgets.PGBOUNCER_WRITE_DEFAULT_POOL_SIZE}`,
  );
}
if (
  envValue(pgbouncerRead, "DEFAULT_POOL_SIZE") !==
  budgets.PGBOUNCER_READ_DEFAULT_POOL_SIZE
) {
  violations.push(
    `pgbouncer-read DEFAULT_POOL_SIZE=${envValue(pgbouncerRead, "DEFAULT_POOL_SIZE")} does not match budget ${budgets.PGBOUNCER_READ_DEFAULT_POOL_SIZE}`,
  );
}

// Server-side connection math
const dbCount = Number(budgets.DB_POOL_MAX_RELATIONAL_SERVICE_COUNT || 0);
const writeServerConns =
  Number(budgets.PGBOUNCER_WRITE_DEFAULT_POOL_SIZE) *
  Number(budgets.PGBOUNCER_WRITE_REPLICAS) *
  dbCount;
if (writeServerConns > Number(budgets.POSTGRES_PRIMARY_MAX_CONNECTIONS)) {
  violations.push(
    `Primary pool math ${writeServerConns} exceeds POSTGRES_PRIMARY_MAX_CONNECTIONS=${budgets.POSTGRES_PRIMARY_MAX_CONNECTIONS}`,
  );
} else {
  notes.push(
    `Primary pooled connections ${writeServerConns}/${budgets.POSTGRES_PRIMARY_MAX_CONNECTIONS}`,
  );
}
const readServerConns =
  Number(budgets.PGBOUNCER_READ_DEFAULT_POOL_SIZE) *
  Number(budgets.PGBOUNCER_READ_REPLICAS) *
  dbCount;
if (readServerConns > Number(budgets.POSTGRES_REPLICA_MAX_CONNECTIONS)) {
  violations.push(
    `Read pool math ${readServerConns} exceeds POSTGRES_REPLICA_MAX_CONNECTIONS=${budgets.POSTGRES_REPLICA_MAX_CONNECTIONS}`,
  );
} else {
  notes.push(
    `Read pooled connections ${readServerConns}/${budgets.POSTGRES_REPLICA_MAX_CONNECTIONS}`,
  );
}

// Kustomization resource existence
const kustomization = read("infrastructure/kubernetes/base/kustomization.yaml");
for (const line of kustomization.split("\n")) {
  const m = line.match(/^\s*-\s+([^\s#]+\.yaml)\s*$/);
  if (!m) continue;
  const rel = path.join("infrastructure/kubernetes/base", m[1]);
  if (!exists(rel))
    violations.push(`Kustomization references missing file ${rel}`);
}

// Topology spread on all backend/frontend Deployments
for (const dir of ["services", "frontends"]) {
  const absDir = path.join(repoRoot, "infrastructure/kubernetes/base", dir);
  for (const file of fs.readdirSync(absDir)) {
    if (!file.endsWith(".yaml")) continue;
    const text = fs.readFileSync(path.join(absDir, file), "utf-8");
    for (const doc of text.split(/^---\s*$/m)) {
      if (!/kind:\s*Deployment\s*$/m.test(doc)) continue;
      if (!/topologySpreadConstraints:/.test(doc)) {
        violations.push(
          `${dir}/${file}: Deployment missing topologySpreadConstraints`,
        );
      }
    }
  }
}

if (violations.length > 0) {
  console.error("CAPACITY BUDGET GATE FAILED:");
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
for (const n of notes) console.log(`OK: ${n}`);
console.log(
  `Capacity budget gate passed (${Object.keys(budgets).length} budget keys validated).`,
);
