import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  RETENTION_RULES,
  PROTECTED_FINANCIAL_PATTERN,
  assertSafeRule,
  resolveRetentionDays,
  resolveEnabledRules,
  buildPostgresStatement,
  buildClickHouseStatement,
  buildRetentionPlan,
} from "./lib/privacy-retention-policy.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

console.log("=== Privacy Retention Policy & CronJob Verification ===\n");

// 1. Every rule is safe and excludes financial data
for (const rule of RETENTION_RULES) {
  assertSafeRule(rule);
  assert.equal(
    PROTECTED_FINANCIAL_PATTERN.test(rule.table),
    false,
    `${rule.id} must not target financial tables`,
  );
}
console.log(
  `✓ ${RETENTION_RULES.length} retention rules validated as non-financial`,
);

// 2. Financial rules are rejected
assert.throws(() =>
  assertSafeRule({
    id: "bad",
    engine: "postgres",
    database: "payment_db",
    table: "payments",
    timestampColumn: "created_at",
    batchLimit: 100,
  }),
);
assert.throws(() =>
  assertSafeRule({
    id: "bad2",
    engine: "postgres",
    database: "order_db",
    table: "orders",
    timestampColumn: "created_at",
    batchLimit: 100,
  }),
);
console.log("✓ Financial tables rejected by policy guard");

// 3. Day resolution: default, override, validation
const chatRule = RETENTION_RULES.find((r) => r.id === "chat-messages");
assert.ok(chatRule);
assert.equal(resolveRetentionDays(chatRule, {}), 365);
assert.equal(
  resolveRetentionDays(chatRule, { RETENTION_CHAT_MESSAGES_DAYS: "30" }),
  30,
);
assert.throws(() =>
  resolveRetentionDays(chatRule, { RETENTION_CHAT_MESSAGES_DAYS: "0" }),
);
assert.throws(() =>
  resolveRetentionDays(chatRule, {
    RETENTION_CHAT_MESSAGES_DAYS: "30; DROP TABLE",
  }),
);
assert.throws(() =>
  resolveRetentionDays(chatRule, { RETENTION_CHAT_MESSAGES_DAYS: "99999" }),
);
console.log("✓ Retention days resolve with validation");

// 4. Disable switch returns no rules
assert.deepEqual(resolveEnabledRules({ RETENTION_JOB_ENABLED: "false" }), []);
console.log("✓ RETENTION_JOB_ENABLED=false disables the job");

// 5. SQL generation is bounded and parameter-safe
const resolved = resolveEnabledRules({});
const chatResolved = resolved.find((r) => r.id === "chat-messages");
const supportResolved = resolved.find(
  (r) => r.id === "support-ticket-messages",
);
const analyticsResolved = resolved.find((r) => r.id === "analytics-events");
assert.ok(chatResolved && supportResolved && analyticsResolved);

const chatSql = buildPostgresStatement(chatResolved);
assert.match(chatSql, /WITH doomed AS/);
assert.match(chatSql, /WHERE created_at < NOW\(\) - INTERVAL '365 days'/);
assert.match(chatSql, /LIMIT 10000/);
assert.match(chatSql, /DELETE FROM public\.messages AS target/);

const supportSql = buildPostgresStatement(supportResolved);
assert.match(supportSql, /INTERVAL '730 days'/);
assert.match(
  supportSql,
  /status IN \('RESOLVED', 'CLOSED'\) AND updated_at < NOW\(\) - INTERVAL '730 days'/,
);

const analyticsSql = buildClickHouseStatement(analyticsResolved);
assert.match(analyticsSql, /ALTER TABLE analytics_db\.analytics_events/);
assert.match(
  analyticsSql,
  /DELETE WHERE created_at < now\(\) - INTERVAL 90 DAY/,
);
assert.match(analyticsSql, /SETTINGS mutations_sync = 1/);
console.log("✓ Generated SQL is bounded, safe, and matches retention defaults");

// 6. Plan produces per-database scripts
const plan = buildRetentionPlan({});
assert.equal(plan.enabled, true);
assert.ok(plan.postgresByDatabase.chat_db?.length >= 3);
assert.ok(plan.postgresByDatabase.support_db?.length >= 1);
assert.ok(plan.postgresByDatabase.notification_db?.length >= 1);
assert.match(plan.postgresScript, /\\connect chat_db/);
assert.match(plan.postgresScript, /\\connect support_db/);
assert.match(plan.postgresScript, /\\connect notification_db/);
assert.ok(plan.clickhouse.length >= 1);
console.log("✓ Plan groups statements per PostgreSQL database + ClickHouse");

// 7. Committed Kubernetes CronJob manifest matches the generated SQL
const cronPath = path.join(
  REPO_ROOT,
  "infrastructure/kubernetes/base/data/privacy-retention-cronjob.yaml",
);
const cronManifest = fs.readFileSync(cronPath, "utf-8");
assert.match(cronManifest, /kind: CronJob/);
assert.match(cronManifest, /kind: ConfigMap/);
assert.match(cronManifest, /concurrencyPolicy: Forbid/);
assert.match(cronManifest, /allowPrivilegeEscalation: false/);
assert.match(cronManifest, /readOnlyRootFilesystem: true/);
assert.match(cronManifest, /runAsNonRoot: true/);
assert.match(cronManifest, /requests:/);
assert.match(cronManifest, /limits:/);
assert.match(cronManifest, /privacy-retention-postgres/);
assert.match(cronManifest, /privacy-retention-clickhouse/);
for (const expected of [
  `ALTER TABLE analytics_db.analytics_events`,
  `DELETE WHERE created_at < now() - INTERVAL 90 DAY`,
  `SETTINGS mutations_sync = 1;`,
  `\\connect chat_db`,
  `\\connect support_db`,
  `\\connect notification_db`,
  `DELETE FROM public.messages AS target`,
  `status IN ('RESOLVED', 'CLOSED') AND updated_at < NOW() - INTERVAL '730 days'`,
]) {
  assert.ok(
    cronManifest.includes(expected),
    `CronJob manifest is missing generated retention SQL fragment: ${expected}`,
  );
}
console.log(
  "✓ CronJob manifest matches generated retention SQL and hardening rules",
);

console.log("\n=== All Privacy Retention Verifications Passed ===");
