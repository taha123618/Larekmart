#!/usr/bin/env node
/**
 * Verify M4 cell-based architecture:
 *  - gateway cell routing, placement and reconciliation modules + unit tests
 *  - per-cell Kustomize base (quota, limits, network isolation, datastores, Kafka)
 *  - cell-a / cell-b overlays render isolated namespaces with local endpoints
 *  - Argo CD app-of-apps and per-cell Applications
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

const gatewayFiles = [
  "apps/api-gateway/src/cells/types.ts",
  "apps/api-gateway/src/cells/placement.ts",
  "apps/api-gateway/src/cells/cell-config.ts",
  "apps/api-gateway/src/cells/cell-router.ts",
  "apps/api-gateway/src/cells/reconciliation.ts",
  "apps/api-gateway/src/cells/index.ts",
];

check("gateway cell routing modules exist", () => {
  for (const rel of gatewayFiles) {
    assert(exists(rel), `missing ${rel}`);
  }
});

check(
  "gateway cell routing is wired into env, types, metrics and proxy",
  () => {
    const env = read("apps/api-gateway/src/config/env.ts");
    for (const key of [
      "CELLS_ENABLED",
      "CELL_ID",
      "CELL_ROUTING_TABLE",
      "CELL_ROUTING_TABLE_PATH",
    ]) {
      assert(env.includes(key), `env missing ${key}`);
    }
    const headers = read("packages/types/src/gateway.ts");
    assert(
      headers.includes('CELL_ID: "x-cell-id"'),
      "GATEWAY_HEADERS.CELL_ID missing",
    );
    assert(
      headers.includes('REGION_ID: "x-region"'),
      "GATEWAY_HEADERS.REGION_ID missing",
    );

    const metrics = read("apps/api-gateway/src/observability/metrics.ts");
    for (const metric of [
      "gateway_cell_routed_requests_total",
      "gateway_cell_routing_fallback_total",
      "gateway_region_routed_requests_total",
    ]) {
      assert(metrics.includes(metric), `metric ${metric} missing`);
    }

    const proxy = read("apps/api-gateway/src/gateway/proxy.ts");
    assert(
      proxy.includes("resolveUpstreamForRequest"),
      "composed upstream resolver missing",
    );
    assert(proxy.includes("getUpstream"), "dynamic proxy getUpstream missing");
    assert(
      proxy.includes("delete rewritten[GATEWAY_HEADERS.CELL_ID]"),
      "x-cell-id not stripped",
    );
    assert(
      proxy.includes("delete rewritten[GATEWAY_HEADERS.REGION_ID]"),
      "x-region not stripped",
    );
    assert(
      proxy.includes('delete rewritten["x-cell-id"]'),
      "raw x-cell-id not stripped",
    );
    assert(
      proxy.includes('delete rewritten["x-region"]'),
      "raw x-region not stripped",
    );
    assert(
      proxy.includes("rewritten[GATEWAY_HEADERS.CELL_ID] = routing.cellId"),
      "resolved cell header not injected",
    );
  },
);

check("cell routing unit tests exist and are registered", () => {
  assert(
    exists("apps/api-gateway/tests/unit/cell-router.test.ts"),
    "cell-router.test.ts missing",
  );
  const indexTest = read("apps/api-gateway/tests/index.test.ts");
  assert(
    indexTest.includes("runCellRouterTests"),
    "cell router tests not registered",
  );
  const test = read("apps/api-gateway/tests/unit/cell-router.test.ts");
  for (const token of [
    "resolveCell",
    "warehouse",
    "hash",
    "placeEntities",
    "applyPlacementReconciliation",
    "reconcileCrossCellOperations",
    "conserved",
    "draining",
    "extractCellRoutingInput",
    "x-seller-id",
  ]) {
    assert(test.includes(token), `cell-router test missing ${token}`);
  }
});

check(
  "cell Kustomize base defines isolation and independent datastores",
  () => {
    const baseDir = "infrastructure/kubernetes/cells/base";
    const kustomization = read(`${baseDir}/kustomization.yaml`);
    for (const file of [
      "resource-quota.yaml",
      "limit-range.yaml",
      "network-policies.yaml",
      "cell-routing-table.yaml",
      "cell-cache.yaml",
      "cell-database.yaml",
      "cell-messaging.yaml",
    ]) {
      assert(kustomization.includes(file), `cells base missing ${file}`);
      assert(exists(`${baseDir}/${file}`), `missing ${baseDir}/${file}`);
    }
    assert(
      kustomization.includes("base/services/"),
      "cell base must include application tier",
    );
    assert(
      kustomization.includes("cell-gateway-patch.yaml"),
      "gateway patch missing",
    );

    const quota = read(`${baseDir}/resource-quota.yaml`);
    assert(quota.includes("kind: ResourceQuota"), "ResourceQuota missing");
    assert(quota.includes("requests.cpu"), "quota missing cpu requests");
    assert(quota.includes("requests.memory"), "quota missing memory requests");
    assert(quota.includes("persistentvolumeclaims"), "quota missing PVC bound");

    const limitRange = read(`${baseDir}/limit-range.yaml`);
    assert(limitRange.includes("kind: LimitRange"), "LimitRange missing");
    assert(
      limitRange.includes("defaultRequest"),
      "LimitRange defaultRequest missing",
    );

    const netpol = read(`${baseDir}/network-policies.yaml`);
    assert(
      netpol.includes("name: cell-default-deny-all"),
      "default-deny NetworkPolicy missing",
    );
    assert(
      netpol.includes("name: cell-allow-dns-egress"),
      "DNS egress policy missing",
    );
    assert(
      netpol.includes("name: cell-allow-gateway-ingress"),
      "gateway ingress policy missing",
    );
    assert(
      netpol.includes("name: cell-allow-intra-cell"),
      "intra-cell policy missing",
    );
    assert(
      netpol.includes("name: cell-allow-observability-scrape"),
      "scrape policy missing",
    );
    assert(netpol.includes("policyTypes:"), "policyTypes missing");

    const cache = read(`${baseDir}/cell-cache.yaml`);
    for (const token of [
      "cell-redis-cache",
      "cell-redis-state",
      "allkeys-lru",
      "noeviction",
      "--appendonly",
    ]) {
      assert(cache.includes(token), `cell cache missing ${token}`);
    }
    const database = read(`${baseDir}/cell-database.yaml`);
    for (const token of [
      "cell-postgres",
      "cell-pgbouncer",
      "cell-mongodb",
      "cell-mysql",
      "cell-opensearch",
    ]) {
      assert(database.includes(token), `cell database missing ${token}`);
    }
    const messaging = read(`${baseDir}/cell-messaging.yaml`);
    assert(messaging.includes("kind: Kafka"), "Strimzi Kafka missing");
    assert(messaging.includes("name: cell-kafka"), "cell-kafka missing");
    assert(messaging.includes("kind: KafkaTopic"), "KafkaTopic missing");
    assert(
      messaging.includes("cell.reconciliation.requested"),
      "reconciliation topic missing",
    );

    const gatewayPatch = read(`${baseDir}/cell-gateway-patch.yaml`);
    assert(
      gatewayPatch.includes("CELLS_ENABLED"),
      "gateway patch missing CELLS_ENABLED",
    );
    assert(
      gatewayPatch.includes("/etc/larekmart-cell/routing-table.json"),
      "routing table mount path missing",
    );
    assert(
      gatewayPatch.includes("name: cell-routing-table"),
      "routing table volume missing",
    );
  },
);

function extractRoutingTable(rel) {
  const yaml = read(rel);
  const match = /routing-table\.json:\s*\|\n([\s\S]+)$/.exec(yaml);
  assert(match, `${rel} missing routing-table.json block`);
  const json = match[1]
    .split("\n")
    .map((line) => (line.startsWith("    ") ? line.slice(4) : line))
    .join("\n");
  return JSON.parse(json);
}

for (const cell of ["cell-a", "cell-b"]) {
  const region = cell === "cell-a" ? "us-east-1" : "eu-west-1";
  const ns = `larekmart-${cell}`;
  const dir = `infrastructure/kubernetes/cells/overlays/${cell}`;

  check(
    `${cell} overlay defines namespace, local endpoints and routing table`,
    () => {
      for (const file of [
        "namespace.yaml",
        "kustomization.yaml",
        "routing-table-patch.yaml",
        "common-config-patch.yaml",
        "pgbouncer-patch.yaml",
        "gateway-cell-patch.yaml",
      ]) {
        assert(exists(`${dir}/${file}`), `missing ${dir}/${file}`);
      }

      const nsYaml = read(`${dir}/namespace.yaml`);
      assert(nsYaml.includes(`name: ${ns}`), `${cell} namespace name mismatch`);
      assert(
        nsYaml.includes("pod-security.kubernetes.io/enforce: restricted"),
        "PSA not restricted",
      );
      assert(
        nsYaml.includes(`larekmart.io/cell: ${cell}`),
        "cell label missing",
      );
      assert(
        nsYaml.includes(`larekmart.io/region: ${region}`),
        "region label missing",
      );

      const kustomization = read(`${dir}/kustomization.yaml`);
      assert(
        kustomization.includes(`namespace: ${ns}`),
        "overlay namespace transform missing",
      );
      assert(
        kustomization.includes("../../base"),
        "overlay does not include cell base",
      );
      assert(
        kustomization.includes("cell-routing-table"),
        "routing table patch target missing",
      );

      const gatewayPatch = read(`${dir}/gateway-cell-patch.yaml`);
      assert(
        gatewayPatch.includes(`value: "${cell}"`),
        "gateway CELL_ID patch mismatch",
      );
      assert(
        gatewayPatch.includes(`value: "${region}"`),
        "gateway REGION_ID patch mismatch",
      );

      const pgbouncerPatch = read(`${dir}/pgbouncer-patch.yaml`);
      assert(
        pgbouncerPatch.includes(`cell-postgres.${ns}.svc.cluster.local`),
        "pgbouncer DB_HOST not cell-local",
      );

      const common = read(`${dir}/common-config-patch.yaml`);
      assert(
        !/\.larekmart\.svc\.cluster\.local/.test(common),
        "common-config patch still references the shared `larekmart` namespace",
      );
      const serviceUrlKeys = common.match(/^\s+[A-Z_]+_SERVICE_URL:/gm) ?? [];
      assert(
        serviceUrlKeys.length >= 27,
        `expected >=27 SERVICE_URL entries, got ${serviceUrlKeys.length}`,
      );
      for (const key of [
        "KAFKA_BROKERS",
        "REDIS_HOST",
        "REDIS_STATE_URL",
        "MYSQL_HOST",
        "OPENSEARCH_NODE",
        "POSTGRES_HOST",
        "PGBOUNCER_HOST",
        "MONGODB_HOST",
      ]) {
        assert(
          common.includes(`${key}:`),
          `common-config patch missing ${key}`,
        );
      }
      assert(
        common.includes(
          `cell-kafka-kafka-bootstrap.${ns}.svc.cluster.local:9092`,
        ),
        "kafka endpoint not cell-local",
      );
      assert(
        common.includes(`cell-redis-cache.${ns}.svc.cluster.local`),
        "redis endpoint not cell-local",
      );
      assert(
        common.includes(`cell-postgres.${ns}.svc.cluster.local`),
        "postgres endpoint not cell-local",
      );
      assert(
        common.includes(`cell-mongodb.${ns}.svc.cluster.local`),
        "mongodb endpoint not cell-local",
      );

      const table = extractRoutingTable(`${dir}/routing-table-patch.yaml`);
      assert(
        Array.isArray(table.cells) && table.cells.length === 1,
        "cell table should expose only local cell",
      );
      const local = table.cells[0];
      assert(local.id === cell, "local cell id mismatch");
      assert(local.region === region, "local cell region mismatch");
      assert(local.status === "active", "local cell must be active");
      assert(
        local.serviceUrlTemplate.includes("{service}"),
        "template missing {service}",
      );
      assert(
        local.serviceUrlTemplate.includes("{cell}"),
        "template missing {cell}",
      );
      assert(
        local.serviceUrlTemplate.includes("{port}"),
        "template missing {port}",
      );
      assert(
        (local.serviceUrlTemplate ?? "").includes(`larekmart-${cell}`) ===
          false || local.serviceUrlTemplate.includes("larekmart-{cell}"),
        "template should derive cell namespace from {cell}",
      );
      assert(local.defaultServicePort, "defaultServicePort missing");
      const ports = Object.keys(local.servicePorts ?? {});
      assert(
        ports.length >= 27,
        `expected >=27 servicePorts, got ${ports.length}`,
      );
      assert(table.defaultCell === cell, "defaultCell mismatch");
      for (const [kind, entries] of Object.entries(table.assignments ?? {})) {
        for (const [entity, assigned] of Object.entries(entries)) {
          assert(
            assigned === cell,
            `assignment ${kind}:${entity} points outside local cell`,
          );
        }
      }
    },
  );

  check(`${cell} overlay renders with Kustomize`, () => {
    const tmp = mkdtempSync(join(tmpdir(), `${cell}-kustomize-`));
    try {
      let rendered;
      const kustomize = spawnSync(
        "kustomize",
        ["build", "--load-restrictor", "LoadRestrictionsNone", dir],
        { cwd: root, encoding: "utf8" },
      );
      if (kustomize.status === 0) {
        rendered = kustomize.stdout;
      } else {
        const kubectl = spawnSync(
          "kubectl",
          ["kustomize", "--load-restrictor=LoadRestrictionsNone", dir],
          { cwd: root, encoding: "utf8" },
        );
        if (kubectl.status !== 0) {
          // If neither tool exists (e.g. minimal sandbox), skip rendering but
          // still fail if a tool exists and returned a build error.
          if (
            kustomize.error?.code === "ENOENT" &&
            kubectl.error?.code === "ENOENT"
          ) {
            return;
          }
          throw new Error(
            `kustomize build failed: ${(kustomize.stderr || kubectl.stderr || "").slice(0, 400)}`,
          );
        }
        rendered = kubectl.stdout;
      }
      assert(
        rendered.includes(`namespace: ${ns}`),
        "rendered manifests missing cell namespace",
      );
      assert(
        rendered.includes("kind: ResourceQuota"),
        "rendered manifests missing ResourceQuota",
      );
      assert(
        rendered.includes("name: cell-default-deny-all"),
        "rendered manifests missing NetworkPolicy",
      );
      assert(
        rendered.includes("name: cell-kafka"),
        "rendered manifests missing Kafka",
      );
      assert(
        rendered.includes(`value: ${cell}`),
        "rendered gateway missing CELL_ID",
      );
      assert(
        rendered.includes(`cell-redis-cache.${ns}.svc.cluster.local`),
        "rendered missing cell-local redis",
      );
      assert(
        !rendered.includes("namespace: larekmart\n"),
        "rendered manifests leak base namespace",
      );
      assert(
        !rendered.includes(
          `cell-kafka-kafka-bootstrap.kafka.svc.cluster.local`,
        ),
        "rendered manifests still reference shared Kafka",
      );
      void tmp;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
}

check("Argo CD app-of-apps manages cells independently", () => {
  const rootApp = read("infrastructure/argocd/applications/cells-root.yaml");
  assert(rootApp.includes("kind: Application"), "cells root app missing");
  assert(
    rootApp.includes("path: infrastructure/argocd/cells/apps"),
    "cells root app path mismatch",
  );
  assert(rootApp.includes("recurse: true"), "cells root app must recurse");

  for (const cell of ["cell-a", "cell-b"]) {
    const app = read(`infrastructure/argocd/cells/apps/${cell}.yaml`);
    assert(
      app.includes(`name: larekmart-${cell}`),
      `${cell} Application name mismatch`,
    );
    assert(
      app.includes(`path: infrastructure/kubernetes/cells/overlays/${cell}`),
      `${cell} Application path mismatch`,
    );
    assert(
      app.includes(`namespace: larekmart-${cell}`),
      `${cell} destination namespace mismatch`,
    );
    assert(app.includes("automated:"), `${cell} Application not automated`);
    assert(
      app.includes("load-restrictor=LoadRestrictionsNone"),
      `${cell} build options missing`,
    );
  }

  const appset = read(
    "infrastructure/argocd/applicationsets/cells-appset.yaml",
  );
  assert(
    appset.includes("kind: ApplicationSet"),
    "cells ApplicationSet missing",
  );
  assert(
    appset.includes("cell-a") && appset.includes("cell-b"),
    "ApplicationSet missing cells",
  );
});

check("cell architecture documentation is complete", () => {
  const doc = read("docs/CELL-ARCHITECTURE.md");
  for (const token of [
    "cell-a",
    "cell-b",
    "x-cell-id",
    "x-region",
    "warehouse",
    "placement",
    "reconcileCrossCellOperations",
    "ResourceQuota",
    "NetworkPolicy",
    "Kafka",
    "larekmart-cell-a",
    "larekmart-cell-b",
    "app-of-apps",
    "verify-cells.mjs",
    "load-restrictor",
  ]) {
    assert(doc.includes(token), `docs/CELL-ARCHITECTURE.md missing "${token}"`);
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
  console.error(`\nCell architecture validation failed (${failed} check(s)).`);
  process.exit(1);
}
console.log("\nOK: Cell-based architecture validated");

// Keep execFileSync imported for future extensions without lint noise.
void execFileSync;
