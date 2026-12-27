import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function readRepo(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf-8");
}

console.log("=== Vault Dynamic Secrets & mTLS Readiness Verification ===\n");

// 1. Vault workload policy is least-privilege and denies admin surfaces
const policy = readRepo(
  "infrastructure/security/vault/vault-policies/larekmart-workload.hcl",
);
assert.match(
  policy,
  /path "secret\/data\/production\/larekmart\/cells\/\+\/database"/,
);
assert.match(policy, /path "database\/creds\/larekmart-app-rw"/);
assert.match(policy, /path "database\/creds\/larekmart-app-ro"/);
assert.match(policy, /path "database\/creds\/larekmart-analytics-ro"/);
assert.match(policy, /path "sys\/\*"[\s\S]*?capabilities = \["deny"\]/);
assert.match(
  policy,
  /path "database\/config\/\*"[\s\S]*?capabilities = \["deny"\]/,
);
assert.match(
  policy,
  /path "database\/roles\/\*"[\s\S]*?capabilities = \["deny"\]/,
);
assert.equal(
  /capabilities = \["(create|delete|sudo)"/i.test(policy),
  false,
  "Workload policy must not grant create/delete/sudo to workloads",
);
const withoutLeaseRenew = policy.replace(
  /path "sys\/leases\/renew"\s*\{[^}]*\}/g,
  "",
);
assert.equal(
  /capabilities = \["[^"]*\bupdate\b/i.test(withoutLeaseRenew),
  false,
  "Workload policy may grant update only for sys/leases/renew",
);
console.log(
  "✓ Vault workload policy grants scoped reads and denies admin paths",
);

// 2. Bootstrap script has no embedded secrets and guards required env
const script = readRepo("scripts/vault-configure-dynamic-db.sh");
assert.match(script, /set -euo pipefail/);
for (const requiredVar of ["VAULT_ADDR", "VAULT_TOKEN", "VAULT_DB_ADMIN_URL"]) {
  assert.ok(
    script.includes(`${requiredVar}:?`) ||
      script.includes(`\${${requiredVar}:?`),
    `Bootstrap script must fail closed when ${requiredVar} is missing`,
  );
}
assert.match(script, /vault secrets enable/);
assert.match(script, /plugin_name="postgresql-database-plugin"/);
assert.match(script, /vault policy write larekmart-workload/);
assert.equal(
  /(postgres:\/\/|password\s*=\s*['"][^'"]+['"]|hvs\.|s\.[A-Za-z0-9]{20,})/.test(
    script,
  ),
  false,
  "Bootstrap script must not contain literal credentials or tokens",
);
console.log(
  "✓ Vault bootstrap script is secret-free and fails closed on missing env",
);

// 3. ESO dynamic credential template is opt-in and references leased paths
const dynamicTemplate = readRepo(
  "infrastructure/security/vault/templates/postgres-dynamic-credential-external-secret.yaml",
);
assert.match(dynamicTemplate, /kind: VaultDynamicSecret/);
assert.match(dynamicTemplate, /database\/creds\/larekmart-app-rw/);
assert.match(dynamicTemplate, /kind: ExternalSecret/);
assert.match(dynamicTemplate, /refreshInterval: "15m"/);
assert.match(dynamicTemplate, /NOT applied by the base Kustomization/i);
console.log(
  "✓ Dynamic credential template is documented as opt-in and uses leased paths",
);

// 4. mTLS pilot manifest is strict, scoped to cell-b, and opt-in
const mtlsPilot = readRepo(
  "infrastructure/security/mtls/istio-ambient-pilot.yaml",
);
assert.match(mtlsPilot, /kind: PeerAuthentication/);
assert.match(mtlsPilot, /mode: STRICT/);
assert.match(mtlsPilot, /namespace: larekmart-cell-b/);
assert.match(mtlsPilot, /kind: AuthorizationPolicy/);
assert.match(mtlsPilot, /api-gateway/);
assert.match(mtlsPilot, /opt-in, not base-wired/i);
console.log("✓ mTLS pilot manifest is STRICT, cell-b scoped, and opt-in");

// 5. Base Kustomization does not automatically enable pilot artifacts
const baseKustomization = readRepo(
  "infrastructure/kubernetes/base/kustomization.yaml",
);
assert.equal(
  /infrastructure\/security|security\/vault|security\/mtls|postgres-dynamic-credential/.test(
    baseKustomization,
  ),
  false,
  "Pilot Vault/mTLS artifacts must not be wired into base Kustomization before rollout",
);
console.log("✓ Pilot artifacts remain outside the base Kustomization");

// 6. Evaluation document and ADR are linked
const evaluation = readRepo(
  "docs/VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION.md",
);
assert.match(evaluation, /Phase 1/);
assert.match(evaluation, /runtime-validation-required/);
assert.match(evaluation, /Istio ambient/);
const adr = readRepo("docs/adr/0008-zero-trust-workload-identity.md");
assert.match(adr, /VAULT-DYNAMIC-SECRETS-AND-MTLS-EVALUATION/);
console.log("✓ Evaluation document and ADR 0008 cross-reference each other");

console.log("\n=== All Vault/mTLS Readiness Verifications Passed ===");
