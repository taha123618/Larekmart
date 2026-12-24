#!/usr/bin/env node
/**
 * Verify M5 multi-region disaster recovery:
 *  - gateway regional routing, ownership, allocation and finance modules + tests
 *  - active-passive region routing table, consistency policy and failover tables
 *  - active-active example enforces declared consistency models
 *  - multi-region overlays compose cells and render with regional routing enabled
 *  - per-cell backup jobs and failover/backup drill scripts are valid dry-runnable
 *  - documentation and CI wiring are complete
 */
import { spawnSync } from "node:child_process";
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

function extractJsonBlock(rel, key) {
  const yaml = read(rel);
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}:\\s*\\|\\n([\\s\\S]+)$`).exec(yaml);
  assert(match, `${rel} missing ${key} block`);
  const json = match[1]
    .split("\n")
    .map((line) => (line.startsWith("    ") ? line.slice(4) : line))
    .join("\n");
  return JSON.parse(json);
}

const CONSISTENCY_MODELS = [
  "single-writer",
  "read-your-writes-replica",
  "eventual-crdt",
  "saga-compensation",
];
const EXPECTED_DOMAINS = [
  "orders",
  "payments",
  "inventory",
  "catalog",
  "users",
  "finance",
  "search",
  "media",
];

function validateRoutingTable(table, source, expectedMode) {
  assert(table && typeof table === "object", `${source} must be a JSON object`);
  assert(table.version >= 1, `${source} version missing`);
  assert(
    table.mode === "active-passive" || table.mode === "active-active",
    `${source} invalid mode`,
  );
  if (expectedMode) {
    assert(
      table.mode === expectedMode,
      `${source} mode must be ${expectedMode}`,
    );
  }
  assert(
    Array.isArray(table.regions) && table.regions.length >= 2,
    `${source} must declare at least two regions`,
  );
  const regionIds = new Set();
  for (const region of table.regions) {
    assert(
      typeof region.id === "string" && region.id,
      `${source} region id missing`,
    );
    assert(
      !regionIds.has(region.id),
      `${source} duplicate region ${region.id}`,
    );
    assert(
      region.role === "active" || region.role === "passive",
      `${source} region ${region.id} invalid role`,
    );
    if (region.failureDomains) {
      assert(
        Array.isArray(region.failureDomains) &&
          region.failureDomains.length >= 3,
        `${source} region ${region.id} needs >=3 failure domains`,
      );
    }
    regionIds.add(region.id);
  }
  const activeRegion = table.regions.find((r) => r.id === table.activeRegion);
  assert(activeRegion, `${source} activeRegion references unknown region`);
  assert(
    activeRegion.role === "active",
    `${source} activeRegion must have role=active`,
  );
  assert(
    table.dataOwnership && Object.keys(table.dataOwnership).length > 0,
    `${source} dataOwnership missing`,
  );
  for (const domain of EXPECTED_DOMAINS) {
    assert(table.dataOwnership[domain], `${source} missing domain ${domain}`);
  }
  for (const [domain, ownership] of Object.entries(table.dataOwnership)) {
    assert(regionIds.has(ownership.owner), `${source} ${domain} owner unknown`);
    if (ownership.failoverOwner) {
      assert(
        regionIds.has(ownership.failoverOwner),
        `${source} ${domain} failoverOwner unknown`,
      );
    }
    assert(
      CONSISTENCY_MODELS.includes(ownership.consistencyModel),
      `${source} ${domain} invalid consistencyModel`,
    );
    assert(
      typeof ownership.activeActive === "boolean",
      `${source} ${domain} activeActive must be boolean`,
    );
    assert(
      Number.isFinite(ownership.rpoSeconds) && ownership.rpoSeconds > 0,
      `${source} ${domain} rpoSeconds must be positive`,
    );
    assert(
      Number.isFinite(ownership.rtoSeconds) && ownership.rtoSeconds > 0,
      `${source} ${domain} rtoSeconds must be positive`,
    );
    assert(
      typeof ownership.replication === "string" &&
        ownership.replication.trim() !== "",
      `${source} ${domain} replication missing`,
    );
    if (table.mode === "active-passive") {
      assert(
        ownership.owner === table.activeRegion,
        `${source} ${domain} owner must equal activeRegion in active-passive mode`,
      );
    }
  }
  if (table.mode === "active-active") {
    assert(
      typeof table.consistencyModel === "string" &&
        table.consistencyModel.trim() !== "",
      `${source} active-active requires table consistencyModel`,
    );
  }
  const failover = table.failover ?? {};
  if (failover.promotedRegion) {
    const promoted = table.regions.find(
      (r) => r.id === failover.promotedRegion,
    );
    assert(promoted, `${source} promotedRegion unknown`);
    assert(
      promoted.role === "passive",
      `${source} promotedRegion must be passive`,
    );
  }
  if (table.regionAssignments) {
    for (const [entity, regionId] of Object.entries(table.regionAssignments)) {
      assert(
        regionIds.has(regionId),
        `${source} regionAssignments.${entity} unknown region`,
      );
    }
  }
  if (table.serviceDomains) {
    for (const [service, domain] of Object.entries(table.serviceDomains)) {
      assert(
        table.dataOwnership[domain],
        `${source} serviceDomains.${service} unknown domain`,
      );
    }
    for (const service of [
      "order-service",
      "payment-service",
      "inventory-service",
      "search-service",
    ]) {
      assert(
        table.serviceDomains[service],
        `${source} serviceDomains missing ${service}`,
      );
    }
  }
  return { regionIds, failover };
}

const gatewayFiles = [
  "apps/api-gateway/src/regions/types.ts",
  "apps/api-gateway/src/regions/region-config.ts",
  "apps/api-gateway/src/regions/region-router.ts",
  "apps/api-gateway/src/regions/regional-allocation.ts",
  "apps/api-gateway/src/regions/index.ts",
];

check("gateway regional modules exist", () => {
  for (const rel of gatewayFiles) {
    assert(exists(rel), `missing ${rel}`);
  }
});

check(
  "gateway regional routing is wired into env, headers, metrics and proxy",
  () => {
    const env = read("apps/api-gateway/src/config/env.ts");
    for (const key of [
      "REGIONS_ENABLED",
      "REGION_ID",
      "REGION_ROUTING_TABLE",
      "REGION_ROUTING_TABLE_PATH",
    ]) {
      assert(env.includes(key), `env missing ${key}`);
    }
    const headers = read("packages/types/src/gateway.ts");
    assert(
      headers.includes('REGION_ID: "x-region"'),
      "GATEWAY_HEADERS.REGION_ID missing",
    );
    const metrics = read("apps/api-gateway/src/observability/metrics.ts");
    assert(
      metrics.includes("gateway_region_routed_requests_total"),
      "region routing metric missing",
    );
    const proxy = read("apps/api-gateway/src/gateway/proxy.ts");
    for (const token of [
      "resolveUpstreamForRequest",
      "getRegionRouter",
      "resolveUpstream",
      "delete rewritten[GATEWAY_HEADERS.REGION_ID]",
      'delete rewritten["x-region"]',
      "rewritten[GATEWAY_HEADERS.REGION_ID] = routing.regionId",
    ]) {
      assert(proxy.includes(token), `proxy missing ${token}`);
    }
  },
);

check(
  "regional routing unit tests exist, are registered and cover ownership + allocation",
  () => {
    const testPath = "apps/api-gateway/tests/unit/region-routing.test.ts";
    assert(exists(testPath), `${testPath} missing`);
    const indexTest = read("apps/api-gateway/tests/index.test.ts");
    assert(
      indexTest.includes("runRegionRoutingTests"),
      "region routing tests not registered",
    );
    const test = read(testPath);
    for (const token of [
      "RegionOwnershipError",
      "parseRegionRoutingTable",
      "active-active",
      "consistencyModel is required in active-active mode",
      "regionAssignments",
      "must have role=active",
      "resolveUpstream",
      "getObjectives",
      "allocateInventoryByRegion",
      "minReserve",
      "maxShare",
      "conserved",
      "reconcileRegionalInventory",
      "reconcileRegionalFinance",
      "settlements",
      "currency-mixing",
      "infrastructure/kubernetes/multi-region",
    ]) {
      assert(test.includes(token), `region routing test missing ${token}`);
    }
  },
);

check(
  "active-passive routing table defines ownership, RPO/RTO and failover owner",
  () => {
    const base = extractJsonBlock(
      "infrastructure/kubernetes/multi-region/base/region-routing-table.yaml",
      "region-routing-table.json",
    );
    validateRoutingTable(base, "base routing table", "active-passive");
    assert(base.activeRegion === "us-east-1", "activeRegion must be us-east-1");
    assert(
      base.failover.enabled === false,
      "steady-state failover must be disabled",
    );
    const primary = base.regions.find((r) => r.id === "us-east-1");
    const passive = base.regions.find((r) => r.id === "eu-west-1");
    assert(primary.role === "active", "us-east-1 must be active");
    assert(passive.role === "passive", "eu-west-1 must be passive");
    assert(primary.cells.includes("cell-a"), "us-east-1 must map to cell-a");
    assert(passive.cells.includes("cell-b"), "eu-west-1 must map to cell-b");
    for (const domain of EXPECTED_DOMAINS) {
      const ownership = base.dataOwnership[domain];
      assert(
        ownership.owner === "us-east-1",
        `${domain} owner must be us-east-1`,
      );
      assert(
        ownership.failoverOwner === "eu-west-1",
        `${domain} failoverOwner must be eu-west-1`,
      );
      assert(
        ownership.activeActive === false,
        `${domain} must be single-region in active-passive`,
      );
    }
  },
);

check("consistency policy constrains active-active to declared models", () => {
  const policy = extractJsonBlock(
    "infrastructure/kubernetes/multi-region/base/region-consistency-policy.yaml",
    "policy.json",
  );
  assert(
    policy.defaultMode === "active-passive",
    "defaultMode must be active-passive",
  );
  for (const domain of ["catalog", "search", "media"]) {
    assert(
      policy.activeActiveEligibleDomains.includes(domain),
      `policy missing activeActiveEligibleDomains ${domain}`,
    );
  }
  for (const domain of [
    "orders",
    "payments",
    "inventory",
    "users",
    "finance",
  ]) {
    assert(
      policy.singleWriterDomains.includes(domain),
      `policy missing singleWriterDomains ${domain}`,
    );
  }
  assert(
    policy.allowedActiveActiveConsistencyModels.includes("eventual-crdt"),
    "policy must allow eventual-crdt",
  );
  assert(
    policy.allowedActiveActiveConsistencyModels.includes("saga-compensation"),
    "policy must allow saga-compensation",
  );
  assert(
    policy.requireRegionAssignmentsFor.includes("catalog"),
    "policy must require regionAssignments for catalog",
  );
});

check("base manifest wires region routing into the gateway", () => {
  const kustomization = read(
    "infrastructure/kubernetes/multi-region/base/kustomization.yaml",
  );
  for (const file of [
    "region-routing-table.yaml",
    "region-consistency-policy.yaml",
  ]) {
    assert(kustomization.includes(file), `base kustomization missing ${file}`);
  }
  assert(
    exists(
      "infrastructure/kubernetes/multi-region/base/region-gateway-patch.yaml",
    ),
    "gateway patch missing",
  );
  const patch = read(
    "infrastructure/kubernetes/multi-region/base/region-gateway-patch.yaml",
  );
  for (const token of [
    "REGIONS_ENABLED",
    "REGION_ID",
    "REGION_ROUTING_TABLE_PATH",
    "/etc/larekmart-region/region-routing-table.json",
    "name: region-routing-table",
    "readOnly: true",
  ]) {
    assert(patch.includes(token), `region gateway patch missing ${token}`);
  }
  const consistency = read(
    "infrastructure/kubernetes/multi-region/base/region-consistency-policy.yaml",
  );
  assert(
    consistency.includes("name: region-consistency-policy"),
    "consistency ConfigMap name missing",
  );
});

check(
  "failover routing table promotes eu-west-1 with matching failover owners",
  () => {
    const rel =
      "infrastructure/kubernetes/multi-region/failover/region-routing-table.yaml";
    const yaml = read(rel);
    assert(
      yaml.includes("namespace: larekmart-cell-b"),
      "failover table must target cell-b namespace",
    );
    const table = extractJsonBlock(rel, "region-routing-table.json");
    validateRoutingTable(table, "failover routing table", "active-passive");
    assert(
      table.activeRegion === "us-east-1",
      "failover table keeps us-east-1 as canonical owner",
    );
    assert(
      table.failover.enabled === true,
      "failover table must enable failover",
    );
    assert(
      table.failover.promotedRegion === "eu-west-1",
      "failover table must promote eu-west-1",
    );
    for (const domain of EXPECTED_DOMAINS) {
      const ownership = table.dataOwnership[domain];
      assert(
        ownership.owner === "us-east-1",
        `${domain} canonical owner must stay us-east-1`,
      );
      assert(
        ownership.failoverOwner === "eu-west-1",
        `${domain} failoverOwner must be eu-west-1`,
      );
    }
  },
);

check("rollback routing table restores steady-state ownership", () => {
  const rel =
    "infrastructure/kubernetes/multi-region/failover/rollback-routing-table.yaml";
  const yaml = read(rel);
  assert(
    yaml.includes("namespace: larekmart-cell-b"),
    "rollback table must target cell-b namespace",
  );
  const table = extractJsonBlock(rel, "region-routing-table.json");
  validateRoutingTable(table, "rollback routing table", "active-passive");
  assert(
    table.failover.enabled === false,
    "rollback table must disable failover",
  );
  assert(
    !table.failover.promotedRegion,
    "rollback table must not keep a promotedRegion",
  );
  const base = extractJsonBlock(
    "infrastructure/kubernetes/multi-region/base/region-routing-table.yaml",
    "region-routing-table.json",
  );
  assert(
    JSON.stringify(table.dataOwnership) === JSON.stringify(base.dataOwnership),
    "rollback ownership must match steady-state base table",
  );
  assert(
    JSON.stringify(table.serviceDomains) ===
      JSON.stringify(base.serviceDomains),
    "rollback serviceDomains must match steady-state base table",
  );
});

check(
  "active-active example is opt-in with declared consistency model and single-writer guardrails",
  () => {
    const policy = extractJsonBlock(
      "infrastructure/kubernetes/multi-region/base/region-consistency-policy.yaml",
      "policy.json",
    );
    const rel =
      "infrastructure/kubernetes/multi-region/examples/active-active-routing-table.yaml";
    const table = extractJsonBlock(rel, "region-routing-table.json");
    validateRoutingTable(table, "active-active example", "active-active");
    assert(
      table.consistencyModel === "eventual-crdt",
      "active-active example must declare consistencyModel",
    );
    assert(
      table.regions.every((r) => r.role === "active"),
      "active-active example requires both regions active",
    );
    for (const domain of policy.singleWriterDomains) {
      const ownership = table.dataOwnership[domain];
      assert(ownership, `active-active example missing domain ${domain}`);
      assert(
        ownership.activeActive === false,
        `${domain} must stay single-writer in active-active example`,
      );
    }
    let activeActiveDomains = 0;
    for (const [domain, ownership] of Object.entries(table.dataOwnership)) {
      if (ownership.activeActive) {
        activeActiveDomains += 1;
        assert(
          policy.activeActiveEligibleDomains.includes(domain),
          `${domain} is not eligible for active-active`,
        );
        assert(
          policy.allowedActiveActiveConsistencyModels.includes(
            ownership.consistencyModel,
          ),
          `${domain} uses disallowed active-active consistency model`,
        );
      }
    }
    assert(
      activeActiveDomains >= 3,
      "expected active-active catalog/search/media example",
    );
    for (const domain of policy.requireRegionAssignmentsFor) {
      const hasAssignment = Object.keys(table.regionAssignments ?? {}).some(
        (key) => key.startsWith(`${domain}:`),
      );
      assert(
        hasAssignment,
        `active-active example needs regionAssignments for ${domain}`,
      );
    }
    for (const overlay of [
      "infrastructure/kubernetes/multi-region/overlays/us-east-1/kustomization.yaml",
      "infrastructure/kubernetes/multi-region/overlays/eu-west-1/kustomization.yaml",
    ]) {
      assert(
        !read(overlay).includes("active-active-routing-table"),
        "active-active example must not be enabled in a regional overlay",
      );
    }
  },
);

check(
  "multi-region overlays compose cells and render with regional routing",
  () => {
    const expectations = [
      {
        region: "us-east-1",
        cell: "cell-a",
        ns: "larekmart-cell-a",
        role: "active",
      },
      {
        region: "eu-west-1",
        cell: "cell-b",
        ns: "larekmart-cell-b",
        role: "passive",
      },
    ];
    for (const { region, cell, ns, role } of expectations) {
      const dir = `infrastructure/kubernetes/multi-region/overlays/${region}`;
      const kustomization = read(`${dir}/kustomization.yaml`);
      assert(
        kustomization.includes(`namespace: ${ns}`),
        `${region} namespace transform missing`,
      );
      assert(
        kustomization.includes(`../../../cells/overlays/${cell}`),
        `${region} must compose the ${cell} overlay`,
      );
      assert(
        kustomization.includes("../../base"),
        `${region} must compose multi-region base`,
      );
      assert(
        kustomization.includes("region-gateway-patch.yaml"),
        `${region} must apply region-gateway-patch.yaml to the gateway`,
      );
      assert(
        kustomization.includes(`larekmart.io/region: ${region}`),
        `${region} region label missing`,
      );
      assert(
        kustomization.includes(`larekmart.io/region-role: ${role}`),
        `${region} region role label missing`,
      );
    }
    const euPatch = read(
      "infrastructure/kubernetes/multi-region/overlays/eu-west-1/gateway-region-id-patch.yaml",
    );
    assert(
      euPatch.includes('value: "eu-west-1"'),
      "eu-west-1 REGION_ID patch missing",
    );

    for (const { region, ns, cell } of expectations) {
      const dir = `infrastructure/kubernetes/multi-region/overlays/${region}`;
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
          if (
            kustomize.error?.code === "ENOENT" &&
            kubectl.error?.code === "ENOENT"
          ) {
            return;
          }
          throw new Error(
            `kustomize build failed for ${region}: ${(kustomize.stderr || kubectl.stderr || "").slice(0, 400)}`,
          );
        }
        rendered = kubectl.stdout;
      }
      assert(
        rendered.includes(`namespace: ${ns}`),
        `${region} rendered namespace missing`,
      );
      assert(
        rendered.includes(`value: ${cell}`),
        `${region} rendered CELL_ID missing`,
      );
      const regionId = /- name: REGION_ID\s*\n\s+value: "?([^\s"]+)/.exec(
        rendered,
      );
      assert(
        regionId && regionId[1] === region,
        `${region} rendered REGION_ID mismatch`,
      );
      assert(
        /- name: REGIONS_ENABLED\s*\n\s+value: "?true"?/.test(rendered),
        `${region} rendered REGIONS_ENABLED not true`,
      );
      assert(
        rendered.includes("/etc/larekmart-region/region-routing-table.json"),
        `${region} rendered routing table path missing`,
      );
      assert(
        rendered.includes("mountPath: /etc/larekmart-region"),
        `${region} rendered region mount missing`,
      );
      assert(
        rendered.includes('"mode": "active-passive"'),
        `${region} rendered base routing table missing`,
      );
      assert(
        rendered.includes("name: region-consistency-policy"),
        `${region} rendered consistency policy missing`,
      );
      assert(
        rendered.includes("name: cell-default-deny-all"),
        `${region} rendered cell network isolation missing`,
      );
      assert(
        rendered.includes("name: cell-postgres-backup") &&
          rendered.includes("name: cell-mongodb-backup"),
        `${region} rendered backup jobs missing`,
      );
      assert(
        !rendered.includes("namespace: larekmart\n"),
        `${region} rendered manifests leak base namespace`,
      );
    }
  },
);

check(
  "per-cell backup manifests define verified hourly backups with retention",
  () => {
    const cellsKustomization = read(
      "infrastructure/kubernetes/cells/base/kustomization.yaml",
    );
    assert(
      cellsKustomization.includes("cell-backup.yaml"),
      "cells base missing cell-backup.yaml",
    );
    const backup = read(
      "infrastructure/kubernetes/cells/base/cell-backup.yaml",
    );
    for (const token of [
      "kind: PersistentVolumeClaim",
      "name: cell-backup-storage",
      "kind: CronJob",
      "name: cell-postgres-backup",
      "name: cell-mongodb-backup",
      "pg_dumpall",
      "gzip -f",
      "mongodump",
      "mongorestore",
      "--dryRun",
      "-mtime +7 -delete",
      "manifest.json",
      "runAsNonRoot: true",
      "readOnlyRootFilesystem: true",
      "allowPrivilegeEscalation: false",
      "concurrencyPolicy: Forbid",
      "activeDeadlineSeconds: 1800",
    ]) {
      assert(backup.includes(token), `cell-backup.yaml missing ${token}`);
    }
  },
);

function assertExecutableAndSyntax(rel) {
  const st = statSync(join(root, rel));
  assert((st.mode & 0o111) !== 0, `${rel} must be executable`);
  const syntax = spawnSync("bash", ["-n", rel], {
    cwd: root,
    encoding: "utf8",
  });
  assert(syntax.status === 0, `${rel} bash syntax error: ${syntax.stderr}`);
}

check(
  "region failover script is executable, valid bash, and dry-runs promote/revert",
  () => {
    const rel = "scripts/region-failover.sh";
    assertExecutableAndSyntax(rel);
    const script = read(rel);
    for (const token of [
      "set -euo pipefail",
      "--dry-run",
      "promote",
      "revert",
      "--target-region",
      "--skip-lag-check",
      "--max-lag-seconds",
      "--rto-timeout-seconds",
      "pg_last_xact_replay_timestamp",
      "rollout restart",
      "rollout status",
      "EDGE_TRAFFIC_SWITCH_CMD",
      "failover/region-routing-table.yaml",
      "failover/rollback-routing-table.yaml",
      "health/ready",
      "region-routing-table",
      "rpoSeconds",
      "rtoSeconds",
      "failoverOwner",
    ]) {
      assert(script.includes(token), `region-failover.sh missing ${token}`);
    }
    const promote = spawnSync("bash", [rel, "promote", "--dry-run"], {
      cwd: root,
      encoding: "utf8",
    });
    assert(promote.status === 0, `promote --dry-run failed: ${promote.stderr}`);
    for (const token of [
      "[dry-run] kubectl apply -f",
      "failover/region-routing-table.yaml",
      "larekmart-cell-b",
      "replication lag",
      '"status":"dry-run"',
      '"dryRun":true',
    ]) {
      assert(
        promote.stdout.includes(token),
        `promote dry-run output missing ${token}`,
      );
    }
    const revert = spawnSync("bash", [rel, "revert", "--dry-run"], {
      cwd: root,
      encoding: "utf8",
    });
    assert(revert.status === 0, `revert --dry-run failed: ${revert.stderr}`);
    assert(
      revert.stdout.includes("failover/rollback-routing-table.yaml"),
      "revert dry-run missing rollback manifest",
    );
  },
);

check(
  "backup restore drill is executable, valid bash, and dry-runs safely",
  () => {
    const rel = "scripts/backup-restore-drill.sh";
    assertExecutableAndSyntax(rel);
    const script = read(rel);
    for (const token of [
      "set -euo pipefail",
      "--dry-run",
      "--component",
      "--rpo-seconds",
      "--rto-seconds",
      "cell-postgres-backup",
      "cell-mongodb-backup",
      "cell-backup-storage",
      "pg_dumpall",
      "mongorestore",
      "availableQuantity",
      "reservedQuantity",
      "soldQuantity",
      "measuredRpoSeconds",
      "measuredRtoSeconds",
      "invariantViolations",
      "no measurements fabricated",
    ]) {
      assert(
        script.includes(token),
        `backup-restore-drill.sh missing ${token}`,
      );
    }
    const dryRun = spawnSync("bash", [rel, "--dry-run"], {
      cwd: root,
      encoding: "utf8",
    });
    assert(
      dryRun.status === 0,
      `backup drill --dry-run failed: ${dryRun.stderr}`,
    );
    for (const token of [
      "[dry-run] kubectl",
      "cell-postgres-backup",
      "cell-mongodb-backup",
      '{"drill":"backup-restore","mode":"dry-run"',
    ]) {
      assert(
        dryRun.stdout.includes(token),
        `backup dry-run output missing ${token}`,
      );
    }
  },
);

check(
  "CI validates multi-region overlays and runs verification scripts",
  () => {
    const workflow = read(".github/workflows/reusable-quality-gates.yml");
    for (const token of [
      "infrastructure/kubernetes/multi-region/overlays/us-east-1",
      "infrastructure/kubernetes/multi-region/overlays/eu-west-1",
      "node scripts/verify-multi-region.mjs",
      "scripts/region-failover.sh",
      "scripts/backup-restore-drill.sh",
    ]) {
      assert(workflow.includes(token), `CI workflow missing ${token}`);
    }
  },
);

check("multi-region DR documentation is complete", () => {
  const doc = read("docs/MULTI-REGION-DR.md");
  for (const token of [
    "us-east-1",
    "eu-west-1",
    "cell-a",
    "cell-b",
    "active-passive",
    "active-active",
    "consistencyModel",
    "eventual-crdt",
    "single-writer",
    "failoverOwner",
    "rpoSeconds",
    "rtoSeconds",
    "RPO",
    "RTO",
    "region-routing-table",
    "region-consistency-policy",
    "region-failover.sh",
    "backup-restore-drill.sh",
    "verify-multi-region.mjs",
    "allocateInventoryByRegion",
    "reconcileRegionalFinance",
    "pg_dumpall",
    "mongodump",
    "cell-backup.yaml",
    "load-restrictor",
    "Runtime Validation Required",
  ]) {
    assert(doc.includes(token), `docs/MULTI-REGION-DR.md missing "${token}"`);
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
  console.error(`\nMulti-region validation failed (${failed} check(s)).`);
  process.exit(1);
}
console.log("\nOK: Multi-region DR architecture validated");
