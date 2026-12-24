#!/usr/bin/env node
/**
 * Verify M6 hyperscale readiness evidence:
 *  - evidence manifest validates against its JSON schema shape
 *  - every milestone artifact, gate script and validation command exists
 *  - all eleven hyperscale verification scripts are executable and wired into CI
 *  - live evidence stays honestly marked runtime-validation-required
 *  - no fabricated live evidence artifacts are committed
 *  - documentation and README describe the inventory and honesty policy
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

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
function isExecutable(rel) {
  return (statSync(join(root, rel)).mode & 0o111) !== 0;
}
function listFiles(dirRel) {
  const abs = join(root, dirRel);
  if (!existsSync(abs)) return [];
  const out = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const rel = join(dirRel, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

function validateSchema(value, schema, path, errors) {
  if (!schema || typeof schema !== "object") return errors;
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}`);
    return errors;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: value ${JSON.stringify(value)} not in enum`);
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual =
      value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    const ok = types.some(
      (t) =>
        t === actual ||
        (t === "integer" && actual === "number" && Number.isInteger(value)),
    );
    if (!ok) {
      errors.push(`${path}: expected ${types.join("|")} got ${actual}`);
      return errors;
    }
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${path}: shorter than minLength ${schema.minLength}`);
    }
    if (
      schema.format === "date-time" &&
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)
    ) {
      errors.push(`${path}: invalid date-time`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: fewer than minItems ${schema.minItems}`);
    }
    if (schema.items) {
      value.forEach((item, index) =>
        validateSchema(item, schema.items, `${path}[${index}]`, errors),
      );
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if (schema.required) {
      for (const key of schema.required) {
        if (!(key in value)) errors.push(`${path}: missing required "${key}"`);
      }
    }
    if (schema.properties) {
      for (const [key, subSchema] of Object.entries(schema.properties)) {
        if (key in value) {
          validateSchema(value[key], subSchema, `${path}.${key}`, errors);
        }
      }
    }
  }
  return errors;
}

const manifestPath =
  "infrastructure/evidence/hyperscale-readiness-evidence.json";
const schemaPath = "infrastructure/evidence/hyperscale-evidence.schema.json";
const docPath = "docs/HYPERSCALE-VALIDATION-EVIDENCE.md";
const readmePath = "infrastructure/evidence/README.md";
const workflowPath = ".github/workflows/reusable-quality-gates.yml";

const REQUIRED_VERIFY_SCRIPTS = [
  "scripts/verify-karpenter.sh",
  "scripts/verify-mongodb-sharding.sh",
  "scripts/verify-capacity-budgets.mjs",
  "scripts/verify-scaling-policies.mjs",
  "scripts/verify-slo-and-chaos.mjs",
  "scripts/verify-progressive-delivery.mjs",
  "scripts/verify-ci-governance.mjs",
  "scripts/verify-benchmark-harness.mjs",
  "scripts/verify-cells.mjs",
  "scripts/verify-multi-region.mjs",
  "scripts/verify-hyperscale-evidence.mjs",
];
const EXPECTED_MILESTONES = [
  "M1-M2",
  "M3-DELIVERY",
  "M3-BENCHMARK",
  "M4-CELLS",
  "M5-MULTI-REGION",
  "M6-EVIDENCE",
];
const ARTIFACT_KINDS = [
  "code",
  "test",
  "manifest",
  "config",
  "doc",
  "script",
  "workflow",
];

const manifest = JSON.parse(read(manifestPath));
const schema = JSON.parse(read(schemaPath));

check("evidence manifest validates against its JSON schema", () => {
  assert(
    manifest.schemaVersion === "1.0",
    "manifest schemaVersion must be 1.0",
  );
  assert(
    schema.$schema.includes("json-schema.org/draft/2020-12/schema"),
    "schema must use JSON Schema draft 2020-12",
  );
  assert(
    schema.properties?.schemaVersion?.const === "1.0",
    "schema schemaVersion const must be 1.0",
  );
  const errors = validateSchema(manifest, schema, "$", []);
  assert(
    errors.length === 0,
    `manifest failed schema validation: ${errors.slice(0, 5).join("; ")}`,
  );
  for (const key of Object.keys(manifest)) {
    assert(
      key in (schema.properties ?? {}),
      `manifest key "${key}" is not declared in schema properties`,
    );
  }
});

check("schema declares required fields and honest status enums", () => {
  assert(schema.type === "object", "schema type must be object");
  for (const key of [
    "schemaVersion",
    "generatedAt",
    "evidenceType",
    "honestyPolicy",
    "milestones",
    "liveEvidence",
    "validationCommands",
    "runtimeValidationSummary",
  ]) {
    assert(schema.required.includes(key), `schema missing required "${key}"`);
  }
  const milestoneProps = schema.properties.milestones.items.properties;
  assert(
    milestoneProps.status.enum.join(",") === "verified-in-repo",
    "milestone status enum must be verified-in-repo",
  );
  assert(
    milestoneProps.artifacts.items.properties.kind.enum.join(",") ===
      ARTIFACT_KINDS.join(","),
    "artifact kind enum drifted",
  );
  const liveProps = schema.properties.liveEvidence.items.properties;
  assert(
    liveProps.status.const === "runtime-validation-required",
    "live evidence status must require runtime-validation-required",
  );
  assert(
    liveProps.runtimeValidationRequired.const === true,
    "live evidence runtimeValidationRequired must be true",
  );
  assert(
    schema.properties.runtimeValidationSummary.properties.required.const ===
      true,
    "runtimeValidationSummary.required must be const true",
  );
});

check(
  "honesty policy and runtime validation summary forbid fabricated evidence",
  () => {
    const policy = manifest.honestyPolicy;
    const principles = policy.principles.join(" ");
    const rules = policy.reportingRules.join(" ");
    assert(
      principles.includes("No fabricated live evidence"),
      "honesty policy must state no fabricated live evidence",
    );
    assert(
      principles.includes("Dry-run"),
      "honesty policy must cover dry-run behavior",
    );
    assert(
      principles.includes("runtime-validation-required"),
      "honesty policy must explain pending live evidence status",
    );
    assert(
      rules.includes("executionMode is live"),
      "reporting rules must require executionMode live for benchmark validity",
    );
    const summary = manifest.runtimeValidationSummary;
    assert(summary.required === true, "runtime validation must be required");
    assert(
      summary.statement.includes("Runtime validation required"),
      "runtime validation statement must lead with Runtime validation required",
    );
    const liveIds = manifest.liveEvidence.map((item) => item.id).sort();
    const pendingIds = [...summary.pendingEvidenceIds].sort();
    assert(
      JSON.stringify(liveIds) === JSON.stringify(pendingIds),
      "pendingEvidenceIds must match liveEvidence ids",
    );
  },
);

check(
  "milestones cover M1-M6 with artifacts and executable gate scripts",
  () => {
    assert(
      Array.isArray(manifest.milestones),
      "manifest milestones must be an array",
    );
    assert(
      manifest.milestones.length === EXPECTED_MILESTONES.length,
      `expected ${EXPECTED_MILESTONES.length} milestones, got ${manifest.milestones.length}`,
    );
    const seen = new Set();
    for (const milestone of manifest.milestones) {
      assert(
        EXPECTED_MILESTONES.includes(milestone.id),
        `unexpected milestone id ${milestone.id}`,
      );
      assert(!seen.has(milestone.id), `duplicate milestone ${milestone.id}`);
      seen.add(milestone.id);
      assert(
        milestone.status === "verified-in-repo",
        `${milestone.id} status must be verified-in-repo`,
      );
      assert(
        ["required", "none"].includes(milestone.runtimeValidation),
        `${milestone.id} runtimeValidation invalid`,
      );
      assert(
        milestone.summary.trim().length > 20,
        `${milestone.id} summary too short`,
      );
      assert(
        milestone.artifacts.length >= 1,
        `${milestone.id} needs at least one artifact`,
      );
      assert(
        milestone.gates.length >= 1,
        `${milestone.id} needs at least one gate`,
      );
      for (const artifact of milestone.artifacts) {
        assert(
          ARTIFACT_KINDS.includes(artifact.kind),
          `${milestone.id} artifact ${artifact.path} has invalid kind ${artifact.kind}`,
        );
        assert(
          !/[*<>]/.test(artifact.path),
          `${milestone.id} artifact ${artifact.path} must be a concrete path`,
        );
      }
      for (const gate of milestone.gates) {
        assert(
          gate.command.includes(gate.script),
          `${milestone.id} gate ${gate.name} command must invoke ${gate.script}`,
        );
        assert(
          /^(bash|node)\s/.test(gate.command),
          `${milestone.id} gate ${gate.name} must run via bash or node`,
        );
      }
    }
    for (const id of EXPECTED_MILESTONES) {
      assert(seen.has(id), `missing milestone ${id}`);
    }
  },
);

check("every milestone artifact exists in the repository", () => {
  let count = 0;
  for (const milestone of manifest.milestones) {
    for (const artifact of milestone.artifacts) {
      assert(
        exists(artifact.path),
        `${milestone.id} artifact missing: ${artifact.path}`,
      );
      count += 1;
    }
  }
  assert(count >= 80, `expected at least 80 artifact references, got ${count}`);
});

check(
  "validation command scripts are executable and syntactically valid",
  () => {
    assert(
      manifest.validationCommands.length >= 10,
      "expected at least 10 validation commands",
    );
    for (const entry of manifest.validationCommands) {
      assert(
        entry.name && entry.command,
        "validation command needs name and command",
      );
      if (!entry.script) continue;
      assert(
        exists(entry.script),
        `validation command "${entry.name}" script missing: ${entry.script}`,
      );
      assert(
        entry.command.includes(entry.script),
        `validation command "${entry.name}" must invoke ${entry.script}`,
      );
      assert(
        isExecutable(entry.script),
        `validation script not executable: ${entry.script}`,
      );
      const result = entry.script.endsWith(".sh")
        ? spawnSync("bash", ["-n", entry.script], { encoding: "utf8" })
        : spawnSync(process.execPath, ["--check", entry.script], {
            encoding: "utf8",
          });
      assert(
        result.status === 0,
        `syntax check failed for ${entry.script}: ${result.stderr}`,
      );
    }
  },
);

check("all eleven hyperscale verification scripts are wired into CI", () => {
  const workflow = read(workflowPath);
  const validateStart = workflow.indexOf("validate-infra:");
  assert(validateStart !== -1, "validate-infra job missing");
  const validateSlice = workflow.slice(validateStart);
  for (const script of REQUIRED_VERIFY_SCRIPTS) {
    assert(exists(script), `verification script missing: ${script}`);
    assert(
      isExecutable(script),
      `verification script not executable: ${script}`,
    );
    const base = script.replace(/^scripts\//, "");
    assert(
      validateSlice.includes(base),
      `validate-infra does not invoke ${base}`,
    );
  }
});

check(
  "live evidence stays runtime-validation-required with real harnesses",
  () => {
    assert(
      manifest.liveEvidence.length >= 5,
      "expected at least 5 live evidence items",
    );
    const ids = new Set();
    for (const item of manifest.liveEvidence) {
      assert(!ids.has(item.id), `duplicate live evidence id ${item.id}`);
      ids.add(item.id);
      assert(
        item.status === "runtime-validation-required",
        `${item.id} must stay runtime-validation-required until live artifacts are committed`,
      );
      assert(
        item.runtimeValidationRequired === true,
        `${item.id} runtimeValidationRequired must be true`,
      );
      assert(
        item.artifactPattern.length > 0 &&
          (item.artifactPattern.includes("<") ||
            /\.(json|md)$/.test(item.artifactPattern)),
        `${item.id} artifactPattern must be a concrete report path or run placeholder`,
      );
      assert(
        item.command.trim().length > 10,
        `${item.id} needs a concrete live command`,
      );
      assert(
        item.acceptanceCriteria.length >= 1 &&
          item.acceptanceCriteria.every(
            (c) => typeof c === "string" && c.length > 5,
          ),
        `${item.id} needs acceptance criteria`,
      );
      for (const key of ["harness", "script", "collector", "schema"]) {
        if (item[key]) {
          assert(exists(item[key]), `${item.id}.${key} missing: ${item[key]}`);
          if (key !== "harness") {
            assert(
              statSync(join(root, item[key])).isFile(),
              `${item.id}.${key} must be a file: ${item[key]}`,
            );
          }
        }
      }
      if (item.artifactRoot) {
        assert(
          exists(item.artifactRoot) &&
            statSync(join(root, item.artifactRoot)).isDirectory(),
          `${item.id}.artifactRoot missing directory: ${item.artifactRoot}`,
        );
      }
      for (const finding of item.existingFindings ?? []) {
        assert(
          exists(finding),
          `${item.id} existing finding missing: ${finding}`,
        );
      }
      assert(
        item.harness || item.script || item.collector,
        `${item.id} must reference a harness, script or collector`,
      );
    }
    const needed = [
      "benchmark",
      "region-failover",
      "backup-restore",
      "chaos-game-day",
      "cell-failure-isolation",
    ];
    for (const id of needed) assert(ids.has(id), `missing live evidence ${id}`);
  },
);

check("no fabricated live evidence artifacts are committed", () => {
  const allowedEvidenceFiles = new Set([manifestPath, schemaPath, readmePath]);
  for (const file of listFiles("infrastructure/evidence")) {
    if (allowedEvidenceFiles.has(file)) continue;
    const parsed = JSON.parse(read(file));
    if (file.endsWith("failover-report.json")) {
      assert(
        parsed.dryRun === false,
        `${file} claims dry-run failover report as evidence`,
      );
      assert(
        parsed.status !== "dry-run" &&
          typeof parsed.elapsedSeconds === "number",
        `${file} missing measured failover fields`,
      );
    } else if (file.endsWith("backup-restore-drill-report.json")) {
      assert(
        parsed.mode !== "dry-run",
        `${file} claims dry-run backup drill as evidence`,
      );
      assert(
        typeof parsed.passed === "boolean",
        `${file} missing measured pass/fail result`,
      );
    }
  }
  for (const file of listFiles("infrastructure/load-tests/results")) {
    if (!file.endsWith("-evidence.json")) continue;
    const evidence = JSON.parse(read(file));
    assert(evidence.schemaVersion === "1.0", `${file} schemaVersion invalid`);
    assert(
      ["live", "partial", "unavailable"].includes(evidence.executionMode),
      `${file} executionMode invalid`,
    );
    if (evidence.executionMode === "live") {
      assert(
        evidence.summary && typeof evidence.summary.actualHttpRps === "number",
        `${file} claims live execution without numeric throughput`,
      );
      assert(
        evidence.summary.inventoryInvariant &&
          evidence.summary.inventoryInvariant.violations === 0,
        `${file} claims live execution without a clean inventory invariant`,
      );
    }
  }
});

check(
  "validation commands cover all gates, unit tests and final checks",
  () => {
    const commands = manifest.validationCommands;
    const scriptSet = new Set(
      commands.filter((c) => c.script).map((c) => c.script),
    );
    for (const milestone of manifest.milestones) {
      for (const gate of milestone.gates) {
        assert(
          scriptSet.has(gate.script),
          `validationCommands missing gate script ${gate.script}`,
        );
      }
    }
    for (const script of REQUIRED_VERIFY_SCRIPTS) {
      assert(
        scriptSet.has(script),
        `validationCommands missing verification script ${script}`,
      );
    }
    const allCommands = commands.map((c) => c.command).join("\n");
    assert(
      /pnpm check-types/.test(allCommands),
      "validationCommands missing pnpm check-types",
    );
    assert(
      /pnpm test/.test(allCommands),
      "validationCommands missing pnpm test",
    );
    assert(
      /runCellRouterTests/.test(allCommands) &&
        /runRegionRoutingTests/.test(allCommands),
      "validationCommands missing gateway cell/region unit tests",
    );
    const sharding = commands.find(
      (c) => c.script === "scripts/verify-mongodb-sharding.sh",
    );
    assert(
      sharding && sharding.runtimeValidationRequired === true,
      "MongoDB sharding check must be labeled runtimeValidationRequired",
    );
  },
);

check(
  "documentation and evidence README describe the inventory honestly",
  () => {
    const doc = read(docPath);
    const readme = read(readmePath);
    for (const id of EXPECTED_MILESTONES) {
      assert(doc.includes(id), `${docPath} missing milestone ${id}`);
    }
    assert(
      doc.includes("Runtime Validation Required"),
      `${docPath} missing Runtime Validation Required statement`,
    );
    assert(
      doc.includes("executionMode"),
      `${docPath} missing executionMode rule`,
    );
    assert(
      doc.includes(manifestPath),
      `${docPath} missing evidence manifest reference`,
    );
    for (const script of REQUIRED_VERIFY_SCRIPTS) {
      assert(
        doc.includes(script),
        `${docPath} missing validation command ${script}`,
      );
    }
    for (const related of [
      "DATA-PLANE-SCALING.md",
      "SLO.md",
      "PROGRESSIVE-DELIVERY.md",
      "BENCHMARK-HARNESS.md",
      "CELL-ARCHITECTURE.md",
      "MULTI-REGION-DR.md",
      "CI-CD.md",
      "SCALABILITY-ROADMAP.md",
    ]) {
      assert(doc.includes(related), `${docPath} missing link to ${related}`);
    }
    for (const token of [
      "hyperscale-readiness-evidence.json",
      "hyperscale-evidence.schema.json",
      "runtime-validation-required",
      "never fabricate",
      "scripts/verify-hyperscale-evidence.mjs",
    ]) {
      assert(readme.includes(token), `${readmePath} missing "${token}"`);
    }
  },
);

check("CI validates evidence artifacts and M5 shell scripts", () => {
  const workflow = read(workflowPath);
  assert(
    workflow.includes("node scripts/verify-hyperscale-evidence.mjs"),
    "workflow must run verify-hyperscale-evidence.mjs",
  );
  assert(
    /bash -n[^\n]*scripts\/region-failover\.sh/.test(workflow),
    "workflow must syntax-check region-failover.sh",
  );
  assert(
    /bash -n[^\n]*scripts\/backup-restore-drill\.sh/.test(workflow),
    "workflow must syntax-check backup-restore-drill.sh",
  );
  assert(
    workflow.includes("Validate Multi-Region Kustomize Overlays"),
    "workflow must validate multi-region overlays",
  );
  for (const script of REQUIRED_VERIFY_SCRIPTS) {
    const base = script.replace(/^scripts\//, "");
    assert(
      workflow.includes(base),
      `workflow missing verification script ${base}`,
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
    `\nHyperscale evidence validation failed (${failed} check(s)).`,
  );
  process.exit(1);
}
console.log(
  `\nOK: hyperscale readiness evidence validated (${manifest.milestones.length} milestones, ${manifest.liveEvidence.length} pending live evidence items)`,
);
