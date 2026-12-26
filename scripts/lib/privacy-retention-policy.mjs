/**
 * Privacy retention policy — shared source of truth for scheduled purge jobs.
 *
 * Rules target non-financial personal data stores only. Financial/tax records
 * (orders, payments, invoices, tax, payouts, commissions, refunds, returns,
 * settlements, disputes, ledgers, escrow) are intentionally excluded and
 * guarded by `PROTECTED_FINANCIAL_PATTERN`.
 *
 * Every generated statement is bounded (LIMIT on PostgreSQL) and uses only
 * validated identifiers plus integer retention days, so configuration cannot
 * inject SQL.
 */

const IDENTIFIER_PATTERN = /^[a-z_][a-z0-9_]*$/;

export const PROTECTED_FINANCIAL_PATTERN =
  /(order|payment|invoice|tax|payout|commission|refund|return|settlement|dispute|ledger|escrow|transaction|chargeback)/i;

export const RETENTION_RULES = [
  {
    id: "analytics-events",
    engine: "clickhouse",
    database: "analytics_db",
    table: "analytics_events",
    timestampColumn: "created_at",
    envVar: "RETENTION_ANALYTICS_EVENTS_DAYS",
    defaultDays: 90,
    batchLimit: 500000,
    legalHoldExempt: false,
    description:
      "Pseudonymized clickstream/behavioral analytics events (identifiers are psn_ HMAC tokens).",
  },
  {
    id: "chat-messages",
    engine: "postgres",
    database: "chat_db",
    table: "messages",
    timestampColumn: "created_at",
    envVar: "RETENTION_CHAT_MESSAGES_DAYS",
    defaultDays: 365,
    batchLimit: 10000,
    legalHoldExempt: false,
    description: "Chat message bodies (may contain free-text PII).",
  },
  {
    id: "chat-message-attachments",
    engine: "postgres",
    database: "chat_db",
    table: "message_attachments",
    timestampColumn: "created_at",
    envVar: "RETENTION_CHAT_ATTACHMENTS_DAYS",
    defaultDays: 365,
    batchLimit: 10000,
    legalHoldExempt: false,
    description: "Chat attachment metadata rows referencing media storage.",
  },
  {
    id: "chat-message-receipts",
    engine: "postgres",
    database: "chat_db",
    table: "message_receipts",
    timestampColumn: "created_at",
    envVar: "RETENTION_CHAT_RECEIPTS_DAYS",
    defaultDays: 365,
    batchLimit: 20000,
    legalHoldExempt: false,
    description: "Per-recipient delivery/read receipts linked to user ids.",
  },
  {
    id: "notification-records",
    engine: "postgres",
    database: "notification_db",
    table: "notifications",
    timestampColumn: "created_at",
    envVar: "RETENTION_NOTIFICATIONS_DAYS",
    defaultDays: 90,
    batchLimit: 10000,
    legalHoldExempt: false,
    description:
      "Delivered notification records; notification_deliveries rows cascade-delete with the parent notification.",
  },
  {
    id: "support-ticket-messages",
    engine: "postgres",
    database: "support_db",
    table: "ticket_messages",
    timestampColumn: "created_at",
    envVar: "RETENTION_SUPPORT_MESSAGES_DAYS",
    defaultDays: 730,
    batchLimit: 10000,
    legalHoldExempt: false,
    extraPredicate: (intervalLiteral) =>
      `AND ticket_id IN (SELECT id FROM public.tickets WHERE status IN ('RESOLVED', 'CLOSED') AND updated_at < NOW() - INTERVAL ${intervalLiteral})`,
    description:
      "Support ticket conversations for tickets already RESOLVED or CLOSED (may contain free-text PII).",
  },
];

export function validateIdentifier(value, label) {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    throw new Error(
      `Invalid ${label}: "${String(value)}". Expected snake_case identifier.`,
    );
  }
  return value;
}

export function assertSafeRule(rule) {
  const target = `${rule.database}.${rule.table}`;
  if (
    PROTECTED_FINANCIAL_PATTERN.test(rule.table) ||
    PROTECTED_FINANCIAL_PATTERN.test(rule.database)
  ) {
    throw new Error(
      `Retention rule "${rule.id}" targets protected financial data (${target}); financial records require statutory retention and are excluded from automated purge.`,
    );
  }
  validateIdentifier(rule.database, "database");
  validateIdentifier(rule.table, "table");
  validateIdentifier(rule.timestampColumn, "timestampColumn");
  if (!Number.isInteger(rule.batchLimit) || rule.batchLimit <= 0) {
    throw new Error(`Retention rule "${rule.id}" has invalid batchLimit`);
  }
  return rule;
}

export function resolveRetentionDays(rule, env = process.env) {
  const raw = env[rule.envVar];
  if (raw === undefined || raw === "") return rule.defaultDays;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid ${rule.envVar}="${raw}": expected integer between 1 and 3650 days`,
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3650) {
    throw new Error(
      `Invalid ${rule.envVar}="${raw}": expected integer between 1 and 3650 days`,
    );
  }
  return parsed;
}

export function resolveEnabledRules(env = process.env) {
  const enabledRaw = String(env.RETENTION_JOB_ENABLED ?? "true").toLowerCase();
  if (enabledRaw === "false" || enabledRaw === "0" || enabledRaw === "no") {
    return [];
  }
  return RETENTION_RULES.map((rule) => {
    assertSafeRule(rule);
    return {
      ...rule,
      days: resolveRetentionDays(rule, env),
      batchLimit:
        Number.parseInt(
          String(env.RETENTION_BATCH_LIMIT ?? rule.batchLimit),
          10,
        ) > 0
          ? Number.parseInt(
              String(env.RETENTION_BATCH_LIMIT ?? rule.batchLimit),
              10,
            )
          : rule.batchLimit,
    };
  });
}

export function buildPostgresStatement(rule) {
  assertSafeRule(rule);
  const interval = `'${rule.days} days'`;
  const extra =
    typeof rule.extraPredicate === "function"
      ? ` ${rule.extraPredicate(interval)}`
      : "";
  return [
    `-- retention rule: ${rule.id} (${rule.database}.${rule.table}, keep ${rule.days} days)`,
    `WITH doomed AS (`,
    `  SELECT ctid`,
    `  FROM public.${rule.table}`,
    `  WHERE ${rule.timestampColumn} < NOW() - INTERVAL ${interval}${extra}`,
    `  LIMIT ${rule.batchLimit}`,
    `)`,
    `DELETE FROM public.${rule.table} AS target`,
    `USING doomed`,
    `WHERE target.ctid = doomed.ctid;`,
  ].join("\n");
}

export function buildClickHouseStatement(rule) {
  assertSafeRule(rule);
  return [
    `-- retention rule: ${rule.id} (${rule.database}.${rule.table}, keep ${rule.days} days)`,
    `ALTER TABLE ${rule.database}.${rule.table}`,
    `DELETE WHERE ${rule.timestampColumn} < now() - INTERVAL ${rule.days} DAY`,
    `SETTINGS mutations_sync = 1;`,
  ].join("\n");
}

/**
 * Builds one psql script per PostgreSQL deployment, switching databases with
 * `\connect` (credentials are reused from the psql invocation).
 */
export function buildPostgresScript(groups) {
  const sections = [];
  for (const [database, rules] of Object.entries(groups)) {
    validateIdentifier(database, "database");
    sections.push(`\\connect ${database}`);
    for (const rule of rules) {
      sections.push(buildPostgresStatement(rule));
    }
  }
  return `${sections.join("\n")}\n`;
}

export function buildClickHouseScript(rules) {
  return `${rules.map((rule) => buildClickHouseStatement(rule)).join("\n")}\n`;
}

export function buildRetentionPlan(env = process.env) {
  const rules = resolveEnabledRules(env);
  const postgresByDatabase = {};
  const clickhouse = [];

  for (const rule of rules) {
    if (rule.engine === "postgres") {
      (postgresByDatabase[rule.database] ??= []).push(rule);
    } else if (rule.engine === "clickhouse") {
      clickhouse.push(rule);
    } else {
      throw new Error(`Unsupported retention engine: ${String(rule.engine)}`);
    }
  }

  return {
    enabled: rules.length > 0,
    dryRun: String(env.RETENTION_DRY_RUN ?? "false").toLowerCase() === "true",
    rules,
    postgresByDatabase,
    clickhouse,
    postgresScript: buildPostgresScript(postgresByDatabase),
    clickhouseScript: buildClickHouseScript(clickhouse),
  };
}
