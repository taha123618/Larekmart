#!/usr/bin/env node
/**
 * Privacy retention job helper.
 *
 * Emits the retention purge plan/SQL derived from the shared policy so the
 * Kubernetes CronJob manifests, operators, and tests stay in sync.
 *
 * Usage:
 *   node scripts/privacy-retention-job.mjs --plan
 *   node scripts/privacy-retention-job.mjs --sql
 */
import {
  buildRetentionPlan,
  RETENTION_RULES,
} from "./lib/privacy-retention-policy.mjs";

function parseArgs(argv) {
  const mode = argv.includes("--sql")
    ? "sql"
    : argv.includes("--json")
      ? "json"
      : "plan";
  const dryRun = argv.includes("--dry-run");
  return { mode, dryRun };
}

function main() {
  const { mode, dryRun } = parseArgs(process.argv.slice(2));
  const env = dryRun
    ? { ...process.env, RETENTION_DRY_RUN: "true" }
    : process.env;
  const plan = buildRetentionPlan(env);

  if (mode === "json") {
    console.log(
      JSON.stringify(
        {
          enabled: plan.enabled,
          dryRun: plan.dryRun,
          rules: plan.rules.map((rule) => ({
            id: rule.id,
            engine: rule.engine,
            database: rule.database,
            table: rule.table,
            retentionDays: rule.days,
            batchLimit: rule.batchLimit,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (mode === "sql") {
    if (!plan.enabled) {
      console.log("-- retention job disabled (RETENTION_JOB_ENABLED=false)");
      return;
    }
    console.log(plan.postgresScript);
    console.log(plan.clickhouseScript);
    return;
  }

  console.log("=== Privacy Retention Enforcement Plan ===");
  console.log(
    `enabled=${plan.enabled} dryRun=${plan.dryRun} rules=${plan.rules.length}`,
  );
  for (const rule of plan.rules) {
    console.log(
      `- ${rule.id}: ${rule.engine} ${rule.database}.${rule.table} keep=${rule.days}d batch=${rule.batchLimit}${rule.dryRun ? " (dry-run)" : ""}`,
    );
  }
  console.log(
    `Configured rules total: ${RETENTION_RULES.length} (financial tables excluded by policy)`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (err) {
    console.error(
      `Privacy retention job failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
