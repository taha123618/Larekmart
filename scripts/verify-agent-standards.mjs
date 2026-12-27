/**
 * Verify the mandatory Senior DevOps, Senior SQA, and Senior AI Engineer
 * standards are wired into the root rules, canonical skills, root rule
 * mirrors, and synced skill mirrors.
 *
 * Fails if the standards reference documents, the mandatory workflows, the
 * assessment-report deliverables, the senior mandate coverage, or the skill
 * mirror parity drift.
 */
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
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
function requireTokens(rel, tokens) {
  const content = read(rel);
  for (const token of tokens) {
    assert(content.includes(token), `${rel} missing "${token}"`);
  }
  return content;
}

const STANDARDS_DOC = "docs/DEVOPS-SQA-STANDARDS.md";
const AGENTS_DOC = "AGENTS.md";
const ROOT_MIRRORS = [
  "CLAUDE.md",
  ".cursor/rules/00-root.mdc",
  ".github/copilot-instructions.md",
];
const SKILL_MIRRORS = [
  ".cursor/skills",
  ".claude/skills",
  ".gemini/skills",
  ".github/skills",
];

check("standards document carries full DevOps and SQA parts", () => {
  const doc = read(STANDARDS_DOC);
  for (const token of [
    "## Part A — Senior DevOps Engineer & Cloud Infrastructure Architect",
    "### A.0 Mandatory Pre-Change Project Analysis & Prioritized Assessment",
    "2. Create a DevOps Assessment and Implementation Plan.",
    "3. Code and Infrastructure Evaluation.",
    "4. Feature and Service Evaluation.",
    "23. Final Validation.",
    "## Part B — Senior SQA Engineer",
    "2. Create a Comprehensive QA Strategy.",
    "24. Final Validation.",
    "Final Deliverables: a concise DevOps, Kubernetes & Observability Assessment",
    "Final Deliverables: a concise QA Assessment Report",
    "Do not introduce infrastructure simply because it is popular",
    "## How this applies in Larekmart",
  ]) {
    assert(doc.includes(token), `${STANDARDS_DOC} missing "${token}"`);
  }
});

check("AGENTS.md enforces mandatory workflows and report deliverables", () => {
  const agents = read(AGENTS_DOC);
  for (const token of [
    "### 4.2 Senior DevOps Engineer & Cloud Infrastructure Architect Standards",
    "### 4.3 Senior SQA Engineer Standards",
    "### 4.8 Senior AI Engineer Standards",
    "**Mandatory workflow for all new features and work**",
    "Code & Infrastructure Evaluation",
    "QA Strategy Plan",
    "Final Deliverable — DevOps, Kubernetes & Observability Assessment Report",
    "Final Deliverable — QA Assessment Report",
    "docs/AI-ENGINEERING-STANDARDS.md",
    "docs/AI-EVALUATION-FRAMEWORK.md",
    "Phase 1 – Understand & Analyze",
    "Phase 5 – Production Readiness",
    "Final Review",
    "runtime-validation-required",
    "verify:agent-standards",
  ]) {
    assert(agents.includes(token), `${AGENTS_DOC} missing "${token}"`);
  }
  const workflowMentions =
    agents.split("**Mandatory workflow for all new features and work**")
      .length - 1;
  assert(
    workflowMentions >= 3,
    `${AGENTS_DOC} must declare the mandatory workflow in §4.2, §4.3 and §4.8 (found ${workflowMentions})`,
  );
  assert(
    agents.split(STANDARDS_DOC).length - 1 >= 4,
    `${AGENTS_DOC} must reference ${STANDARDS_DOC} in both standards sections`,
  );
});

check("canonical docker-devops skill carries the full DevOps workflow", () => {
  requireTokens(".agents/skills/docker-devops/SKILL.md", [
    "## Purpose",
    "### When NOT to Use This Skill",
    "**MUST** execute this workflow in order",
    "`docs/DEVOPS-SQA-STANDARDS.md` Part A, steps 1–23",
    "**Code and Infrastructure Evaluation**",
    "**Create a Prioritized Assessment Plan**",
    "**Evaluate Services & Features Operationally**",
    "Final Deliverables — DevOps, Kubernetes & Observability Assessment Report",
    "runtime-validation-required",
    "## 22. Senior DevOps Engineer & Cloud Infrastructure Architect Standards Checklist",
  ]);
});

check("canonical testing skill carries the full SQA workflow", () => {
  requireTokens(".agents/skills/testing/SKILL.md", [
    "## Purpose",
    "### When NOT to Use This Skill",
    "**MUST** execute this workflow in order",
    "`docs/DEVOPS-SQA-STANDARDS.md` Part B",
    "**Create a Comprehensive QA Strategy**",
    "**Prioritize Critical Business Flows**",
    "Final Deliverable — QA Assessment Report",
    "## 6. Common Pitfalls & Troubleshooting",
  ]);
});

check("feature-lifecycle gates require both full workflows and reports", () => {
  requireTokens(".agents/skills/feature-lifecycle/SKILL.md", [
    "**Full DevOps Workflow & Report**",
    "Run all 23 steps of `docs/DEVOPS-SQA-STANDARDS.md` Part A",
    "**Full SQA Workflow & Report**",
    "Run the SQA workflow in `docs/DEVOPS-SQA-STANDARDS.md` Part B",
    "DevOps, Kubernetes & Observability Assessment Report",
    "QA Assessment Report",
    "six senior engineering evaluation gates",
    "### 5. Senior AI Engineer Gate (for AI-Powered Features)",
    "**Full AI Workflow & Response Format**",
    "`docs/AI-EVALUATION-FRAMEWORK.md`",
  ]);
});

check(
  "AI standards document carries the full advanced AI architect standard",
  () => {
    requireTokens("docs/AI-ENGINEERING-STANDARDS.md", [
      "## Senior AI Engineer – Advanced AI Systems Architect",
      "### 1. Core Technical Expertise",
      "#### Artificial Intelligence & Machine Learning",
      "#### Agentic AI & Autonomous Systems",
      "#### Retrieval-Augmented Generation (RAG)",
      "#### Data Engineering & AI Pipelines",
      "### 2. Backend & Software Engineering",
      "### 3. AI Architecture & System Design",
      "### 4. AI Quality, Evaluation & Reliability",
      "### 5. Security & Responsible AI Engineering",
      "### 6. DevOps, MLOps & Production Infrastructure",
      "### 7. Engineering Standards",
      "### 8. Required Workflow for Every Task",
      "#### Phase 1 – Understand & Analyze",
      "#### Phase 2 – Architecture & Planning",
      "#### Phase 3 – Implementation",
      "#### Phase 4 – Testing & Validation",
      "#### Phase 5 – Production Readiness",
      "### 9. Expected Response Format",
      "**Understanding**: Explain the problem and expected outcome.",
      "**Proposed Architecture**: Explain the recommended solution.",
      "**Final Review**: Summarize completed work, outstanding issues, and recommendations.",
      "### 10. Senior-Level Engineering Mindset",
      "**Primary Objective**",
      "### AI Capability Evaluation",
      "## How this applies in Larekmart",
    ]);
  },
);

check(
  "canonical ai-engineering-standards skill carries workflow and response format",
  () => {
    requireTokens(".agents/skills/ai-engineering-standards/SKILL.md", [
      "## Purpose",
      "### When NOT to Use This Skill",
      "**MUST** execute the 5-phase workflow in order",
      "`docs/AI-ENGINEERING-STANDARDS.md` § 8",
      "**Phase 1 – Understand & Analyze**",
      "**Phase 2 – Architecture & Planning**",
      "**Phase 3 – Implementation**",
      "**Phase 4 – Testing & Validation**",
      "**Phase 5 – Production Readiness**",
      "### Required Response Format",
      "**Understanding**: problem and expected outcome.",
      "**Final Review**: completed work, outstanding issues, recommendations",
      "## 9. Definition of Done",
      "`pnpm verify:agent-standards` passes",
      "docs/AI-EVALUATION-FRAMEWORK.md",
    ]);
  },
);

check("root rule mirrors carry the standards, skills and reports", () => {
  for (const rel of ROOT_MIRRORS) {
    requireTokens(rel, [
      "docs/DEVOPS-SQA-STANDARDS.md",
      ".agents/skills/docker-devops/SKILL.md",
      ".agents/skills/testing/SKILL.md",
      "DevOps, Kubernetes & Observability Assessment Report",
      "QA Assessment Report",
      "Part A",
      "Part B",
      "docs/AI-ENGINEERING-STANDARDS.md",
      ".agents/skills/ai-engineering-standards/SKILL.md",
      "Phase 1 – Understand & Analyze",
      "Phase 5 – Production Readiness",
      "Final Review",
      ".agents/skills/mlops-standards/SKILL.md",
      ".agents/skills/devsecops-standards/SKILL.md",
    ]);
  }
});

check("package script and CI gate invoke the agent-standards verifier", () => {
  const pkg = JSON.parse(read("package.json"));
  assert(
    pkg.scripts?.["verify:agent-standards"] ===
      "node scripts/verify-agent-standards.mjs",
    'package.json must define "verify:agent-standards": "node scripts/verify-agent-standards.mjs"',
  );
  const workflow = read(".github/workflows/reusable-quality-gates.yml");
  assert(
    workflow.includes("node scripts/verify-agent-standards.mjs"),
    "reusable-quality-gates.yml must invoke scripts/verify-agent-standards.mjs",
  );
});

check("skill mirrors match canonical .agents/skills byte-for-byte", () => {
  const skillsRoot = join(root, ".agents/skills");
  const files = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(relative(skillsRoot, full));
    }
  }
  walk(skillsRoot);
  assert(files.length > 0, "no files found under .agents/skills");

  function hasSymlinkComponent(baseDir, relPath) {
    const parts = relPath.split("/");
    let current = baseDir;
    for (const part of parts) {
      current = join(current, part);
      if (!existsSync(current)) return false;
      if (lstatSync(current).isSymbolicLink()) return true;
    }
    return false;
  }

  let compared = 0;
  let skippedSymlinks = 0;
  const drift = [];
  for (const mirror of SKILL_MIRRORS) {
    const mirrorRoot = join(root, mirror);
    assert(statSync(mirrorRoot).isDirectory(), `${mirror} missing`);
    for (const rel of files) {
      const destRel = relative(mirrorRoot, join(mirrorRoot, rel));
      if (hasSymlinkComponent(mirrorRoot, destRel)) {
        skippedSymlinks += 1;
        continue;
      }
      const dest = join(mirrorRoot, rel);
      if (!existsSync(dest)) {
        drift.push(`${mirror}/${rel} (missing)`);
        continue;
      }
      const src = readFileSync(join(skillsRoot, rel));
      const cmp = readFileSync(dest);
      if (!src.equals(cmp)) {
        drift.push(`${mirror}/${rel} (content differs)`);
      }
      compared += 1;
    }
  }
  assert(
    drift.length === 0,
    `skill mirror drift detected (run "pnpm skills:sync"):\n  - ${drift.slice(0, 20).join("\n  - ")}${drift.length > 20 ? `\n  ... and ${drift.length - 20} more` : ""}`,
  );
  assert(
    compared > 0,
    `no mirror files compared (skipped ${skippedSymlinks} symlinked paths)`,
  );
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
  console.error(`\nAgent standards validation failed (${failed} check(s)).`);
  process.exit(1);
}
console.log("\nOK: Agent DevOps/SQA/AI standards and skill mirrors validated");
