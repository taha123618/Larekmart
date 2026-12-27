import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf-8");
}

function runArchitectureGovernanceTests() {
  console.log("=== Larekmart Phase 4 Architecture Governance Guardrails ===");

  // 1. Every Kubernetes Deployment must declare resources, probes, and non-root securityContext
  const k8sDirs = ["services", "workers", "messaging", "data", "frontends"];
  let deploymentCount = 0;

  for (const dir of k8sDirs) {
    const fullDir = path.join(REPO_ROOT, "infrastructure/kubernetes/base", dir);
    if (!fs.existsSync(fullDir)) continue;

    for (const file of fs
      .readdirSync(fullDir)
      .filter((f) => f.endsWith(".yaml"))) {
      const content = fs.readFileSync(path.join(fullDir, file), "utf-8");
      const docs = content
        .split(/^---\s*$/m)
        .filter((d) => /kind:\s*Deployment\b/.test(d));

      for (const doc of docs) {
        deploymentCount++;
        const name =
          (doc.match(/metadata:\s*\n(?:\s+.*\n)*?\s+name:\s*([^\s#]+)/) ||
            [])[1] || file;
        assert.ok(
          doc.includes("resources:") &&
            doc.includes("requests:") &&
            doc.includes("limits:"),
          `K8s Deployment ${dir}/${file} (${name}) must declare CPU/memory requests & limits`,
        );
        assert.ok(
          doc.includes("livenessProbe:") && doc.includes("readinessProbe:"),
          `K8s Deployment ${dir}/${file} (${name}) must declare livenessProbe & readinessProbe`,
        );
        assert.ok(
          doc.includes("runAsNonRoot: true") &&
            doc.includes("allowPrivilegeEscalation: false"),
          `K8s Deployment ${dir}/${file} (${name}) must enforce non-root & allowPrivilegeEscalation: false`,
        );
      }
    }
  }
  assert.ok(
    deploymentCount >= 35,
    `Expected >= 35 K8s Deployments audited, found ${deploymentCount}`,
  );
  console.log(
    `  ✓ All ${deploymentCount}/${deploymentCount} Kubernetes Deployments enforce resource budgets, health probes, and non-root securityContext`,
  );

  // 2. API Gateway HA, readiness separation, and Prometheus scrape annotations
  const gwManifest = readRepoFile(
    "infrastructure/kubernetes/base/services/api-gateway.yaml",
  );
  const gwReplicas = Number(
    (gwManifest.match(/replicas:\s*(\d+)/) || [])[1] || "0",
  );
  assert.ok(
    gwReplicas >= 3,
    `api-gateway must deploy >= 3 HA replicas (found ${gwReplicas})`,
  );
  assert.ok(
    gwManifest.includes("path: /health/ready") &&
      gwManifest.includes("path: /health/live") &&
      gwManifest.includes("prometheus.io/scrape"),
    "api-gateway.yaml must separate /health/ready & /health/live and enable Prometheus scraping",
  );
  console.log(
    `  ✓ API Gateway HA (${gwReplicas} replicas), /health/ready + /health/live probes, and Prometheus scrape verified`,
  );

  // 3. Database Connection Budget Math: PgBouncer vs shared PostgreSQL max_connections
  const compose = readRepoFile("docker-compose.yml");
  const pgMaxMatch = compose.match(/max_connections=(\d+)/);
  assert.ok(
    pgMaxMatch?.[1],
    "docker-compose.yml must define postgres max_connections",
  );
  const postgresMaxConn = Number.parseInt(pgMaxMatch[1], 10);

  const pgbouncerIni = readRepoFile("docker/pgbouncer/pgbouncer.ini");
  const maxUserConn = Number.parseInt(
    (pgbouncerIni.match(/max_user_connections\s*=\s*(\d+)/) || [])[1] || "0",
    10,
  );
  const queryWaitTimeout = Number.parseInt(
    (pgbouncerIni.match(/query_wait_timeout\s*=\s*(\d+)/) || [])[1] || "999",
    10,
  );

  // Sum pool_size for databases targeting the shared `host=postgres` instance
  let sharedPoolSum = 0;
  for (const line of pgbouncerIni.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(";") || trimmed.startsWith("["))
      continue;
    if (trimmed.includes("host=postgres ")) {
      const m = trimmed.match(/pool_size=(\d+)/);
      if (m?.[1]) sharedPoolSum += Number.parseInt(m[1], 10);
    }
  }

  assert.ok(
    maxUserConn > 0 && maxUserConn <= postgresMaxConn - 40,
    `PgBouncer max_user_connections (${maxUserConn}) must leave >= 40 reserved connections below postgres max_connections (${postgresMaxConn})`,
  );
  assert.ok(
    sharedPoolSum > 0 && sharedPoolSum <= maxUserConn,
    `Sum of shared postgres PgBouncer pools (${sharedPoolSum}) exceeds max_user_connections (${maxUserConn})`,
  );
  assert.ok(
    queryWaitTimeout > 0 && queryWaitTimeout <= 30,
    `PgBouncer query_wait_timeout (${queryWaitTimeout}s) must be <= 30s to fail fast under saturation`,
  );
  console.log(
    `  ✓ Database connection budget verified: sharedPools=${sharedPoolSum} <= max_user_connections=${maxUserConn} <= postgres(${postgresMaxConn}) - 40 headroom; query_wait_timeout=${queryWaitTimeout}s`,
  );

  // 4. Service & Package Ownership Documentation Check (AGENTS.md or README.md in every workspace)
  const missingDocs: string[] = [];
  for (const parent of ["apps", "packages"] as const) {
    const root = path.join(REPO_ROOT, parent);
    for (const entry of fs.readdirSync(root)) {
      const full = path.join(root, entry);
      if (!fs.statSync(full).isDirectory()) continue;
      const hasAgents = fs.existsSync(path.join(full, "AGENTS.md"));
      const hasReadme = fs.existsSync(path.join(full, "README.md"));
      if (!hasAgents && !hasReadme) {
        missingDocs.push(`${parent}/${entry}`);
      }
    }
  }
  assert.deepStrictEqual(
    missingDocs,
    [],
    `Workspaces missing ownership documentation (AGENTS.md or README.md): ${missingDocs.join(", ")}`,
  );
  console.log(
    "  ✓ Every app and package workspace has explicit ownership documentation",
  );

  // 5. Verify no backend service calls another internal microservice directly via HTTP
  // (excluding api-gateway, frontend apps, tests, and observability/third-party endpoints)
  const appsRoot = path.join(REPO_ROOT, "apps");
  const forbiddenDirectCalls: string[] = [];
  const internalSvcHttpRe = /fetch\(\s*[`"']https?:\/\/[a-z-]+-service:\d+/g;

  for (const dir of fs.readdirSync(appsRoot)) {
    if (!dir.endsWith("-service")) continue;
    const srcDir = path.join(appsRoot, dir, "src");
    if (!fs.existsSync(srcDir)) continue;

    const stack = [srcDir];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const item of fs.readdirSync(current)) {
        const itemPath = path.join(current, item);
        const stat = fs.statSync(itemPath);
        if (stat.isDirectory()) {
          stack.push(itemPath);
        } else if (item.endsWith(".ts") || item.endsWith(".js")) {
          const content = fs.readFileSync(itemPath, "utf-8");
          if (internalSvcHttpRe.test(content)) {
            forbiddenDirectCalls.push(path.relative(REPO_ROOT, itemPath));
          }
          internalSvcHttpRe.lastIndex = 0;
        }
      }
    }
  }
  assert.deepStrictEqual(
    forbiddenDirectCalls,
    [],
    `Forbidden direct service-to-service HTTP calls found: ${forbiddenDirectCalls.join(", ")}`,
  );
  console.log(
    "  ✓ Zero forbidden direct service-to-service HTTP calls across all backend services",
  );

  console.log("=== ALL ARCHITECTURE GOVERNANCE GUARDRAILS PASSED ===");
}

runArchitectureGovernanceTests();
