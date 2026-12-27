#!/usr/bin/env node
/**
 * Verify CI governance: branch protection, CODEOWNERS, required gates, and
 * non-bypassable validation wiring.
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

const protection = JSON.parse(read("infrastructure/ci/branch-protection.json"));
const reusable = read(".github/workflows/reusable-quality-gates.yml");
const ci = read(".github/workflows/ci.yml");
const codeowners = read(".github/CODEOWNERS");
const ciCdDoc = read("docs/CI-CD.md");

function jobNames(workflow) {
  const names = [];
  let inJobs = false;
  for (const line of workflow.split("\n")) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (inJobs && /^[a-zA-Z]/.test(line)) inJobs = false;
    if (inJobs) {
      const m = line.match(/^\s{4}name:\s*(.+?)\s*$/);
      if (m) names.push(m[1].replace(/^["']|["']$/g, ""));
    }
  }
  return names;
}

check("branch protection JSON structure is valid", () => {
  assert(protection.required_status_checks, "required_status_checks missing");
  assert(
    protection.required_status_checks.strict === true,
    "strict checks must be enabled",
  );
  assert(
    Array.isArray(protection.required_status_checks.contexts) &&
      protection.required_status_checks.contexts.length >= 6,
    "expected at least 6 required status contexts",
  );
});

check("required status contexts match real workflow job names", () => {
  const actual = new Set([...jobNames(reusable), ...jobNames(ci)]);
  for (const ctx of protection.required_status_checks.contexts) {
    assert(
      actual.has(ctx),
      `required context "${ctx}" not found in workflows (${[...actual].join(", ")})`,
    );
  }
});

check("branch protection enforces review and history safety", () => {
  assert(protection.enforce_admins === true, "enforce_admins must be true");
  const reviews = protection.required_pull_request_reviews;
  assert(reviews, "required_pull_request_reviews missing");
  assert(
    reviews.required_approving_review_count >= 2,
    "need at least 2 approving reviews",
  );
  assert(
    reviews.dismiss_stale_reviews === true,
    "dismiss_stale_reviews must be true",
  );
  assert(
    reviews.require_code_owner_reviews === true,
    "require_code_owner_reviews must be true",
  );
  assert(
    protection.required_linear_history === true,
    "linear history required",
  );
  assert(
    protection.allow_force_pushes === false,
    "force pushes must be disabled",
  );
  assert(
    protection.allow_deletions === false,
    "branch deletion must be disabled",
  );
  assert(
    protection.required_conversation_resolution === true,
    "conversation resolution required",
  );
});

check("CODEOWNERS covers workflows, infra, scripts and security paths", () => {
  for (const pattern of [
    "/.github/workflows/",
    "/infrastructure/",
    "/scripts/",
    "/docs/SECURITY*",
    "/.gitleaks.toml",
  ]) {
    assert(codeowners.includes(pattern), `CODEOWNERS missing ${pattern}`);
  }
  assert(
    /@[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+/.test(codeowners),
    "CODEOWNERS has no team owner",
  );
});

check(
  "PR workflow triggers on main/staging/development and calls reusable gates",
  () => {
    assert(ci.includes("pull_request:"), "ci.yml must trigger on pull_request");
    assert(
      ci.includes("branches: [main, staging, development]"),
      "PR base branches incomplete",
    );
    assert(
      ci.includes("uses: ./.github/workflows/reusable-quality-gates.yml"),
      "ci.yml must call reusable-quality-gates.yml",
    );
  },
);

check("required quality gates have no bypasses", () => {
  for (const [name, content] of [
    ["reusable-quality-gates.yml", reusable],
    ["ci.yml", ci],
  ]) {
    assert(
      !/continue-on-error:\s*true/.test(content),
      `${name} has continue-on-error: true on a gate`,
    );
    assert(
      !/\|\|\s*true\b/.test(content),
      `${name} swallows failures with || true`,
    );
  }
});

check("validate-infra runs all hyperscale verification scripts", () => {
  const requiredScripts = [
    "verify-karpenter.sh",
    "verify-mongodb-sharding.sh",
    "verify-capacity-budgets.mjs",
    "verify-scaling-policies.mjs",
    "verify-slo-and-chaos.mjs",
    "verify-progressive-delivery.mjs",
    "verify-ci-governance.mjs",
    "verify-benchmark-harness.mjs",
    "verify-cells.mjs",
    "verify-multi-region.mjs",
    "verify-hyperscale-evidence.mjs",
    "verify-agent-standards.mjs",
  ];
  const validateStart = reusable.indexOf("validate-infra:");
  assert(validateStart !== -1, "validate-infra job missing");
  const validateSlice = reusable.slice(validateStart);
  for (const script of requiredScripts) {
    assert(
      validateSlice.includes(script),
      `validate-infra does not invoke ${script}`,
    );
  }
  assert(
    validateSlice.includes("bash -n scripts/rollback-deployment.sh") ||
      /bash -n [^\n]*rollback-deployment\.sh/.test(validateSlice),
    "rollback script shell syntax not validated",
  );
});

check("branch protection apply script is executable and dry-runnable", () => {
  const rel = "scripts/apply-branch-protection.sh";
  const st = statSync(join(root, rel));
  assert(
    (st.mode & 0o111) !== 0,
    "apply-branch-protection.sh must be executable",
  );
  const script = read(rel);
  assert(script.includes("--dry-run"), "apply script must support --dry-run");
  assert(
    script.includes("branch-protection.json"),
    "apply script must read branch-protection.json",
  );
  assert(script.includes("gh api"), "apply script must use gh api");
});

check(
  "CI-CD documentation describes governance and progressive delivery",
  () => {
    for (const token of [
      "branch-protection.json",
      "CODEOWNERS",
      "PROGRESSIVE-DELIVERY.md",
      "rollback-deployment.sh",
    ]) {
      assert(ciCdDoc.includes(token), `docs/CI-CD.md missing "${token}"`);
    }
  },
);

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
  console.error(`\nCI governance validation failed (${failed} check(s)).`);
  process.exit(1);
}
console.log("\nOK: CI governance & branch protection validated");
