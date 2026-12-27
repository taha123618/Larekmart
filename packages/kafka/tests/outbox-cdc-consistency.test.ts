import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf-8");
}

function runOutboxCdcConsistencyTests() {
  console.log("=== Debezium CDC & Polling Outbox Consistency Tests ===");

  // 1. Validate Debezium .properties files (inventory & payout)
  for (const domain of ["inventory", "payout"] as const) {
    const props = readRepoFile(
      `infrastructure/cdc/debezium/${domain}/application.properties`,
    );

    assert.ok(
      props.includes("debezium.sink.kafka.producer.acks=all"),
      `Debezium ${domain} must enforce acks=all`,
    );
    assert.ok(
      props.includes("debezium.sink.kafka.producer.enable.idempotence=true"),
      `Debezium ${domain} must enable Kafka idempotent producer`,
    );
    assert.ok(
      props.includes(
        "debezium.source.offset.storage.kafka.replication.factor=3",
      ),
      `Debezium ${domain} offset storage topic must use RF=3 (not RF=1)`,
    );
    assert.ok(
      props.includes("debezium.source.publication.autocreate.mode=filtered"),
      `Debezium ${domain} must use filtered publication mode (outbox_events only)`,
    );
    assert.ok(
      /debezium\.source\.heartbeat\.interval\.ms=\d+/.test(props),
      `Debezium ${domain} must configure heartbeat.interval.ms to prevent WAL retention bloat`,
    );
    assert.ok(
      props.includes("id:header:x-event-id"),
      `Debezium ${domain} must place outbox id into x-event-id header for parity with polling outboxes`,
    );
    console.log(
      `  ✓ Debezium ${domain} application.properties hardened (RF=3 offsets, acks=all, idempotence, heartbeat, filtered pub, x-event-id)`,
    );
  }

  // 2. Validate Kubernetes Debezium manifest parity & secret/host correctness
  const k8sDebezium = readRepoFile(
    "infrastructure/kubernetes/base/messaging/debezium-cdc.yaml",
  );
  assert.ok(
    !k8sDebezium.includes("name: common-secrets"),
    "debezium-cdc.yaml must not reference nonexistent `common-secrets`",
  );
  assert.ok(
    k8sDebezium.includes("name: larekmart-secrets"),
    "debezium-cdc.yaml must reference `larekmart-secrets`",
  );
  assert.ok(
    k8sDebezium.includes("name: larekmart-common-config"),
    "debezium-cdc.yaml must source POSTGRES_HOST/POSTGRES_USER from `larekmart-common-config`",
  );
  assert.ok(
    k8sDebezium.includes("DEBEZIUM_SINK_KAFKA_PRODUCER_ACKS") &&
      k8sDebezium.includes("DEBEZIUM_SINK_KAFKA_PRODUCER_ENABLE_IDEMPOTENCE") &&
      k8sDebezium.includes(
        "DEBEZIUM_SOURCE_OFFSET_STORAGE_KAFKA_REPLICATION_FACTOR",
      ) &&
      k8sDebezium.includes("DEBEZIUM_SOURCE_HEARTBEAT_INTERVAL_MS") &&
      k8sDebezium.includes("DEBEZIUM_SOURCE_PUBLICATION_AUTOCREATE_MODE"),
    "debezium-cdc.yaml must enforce full durability & WAL safety parity with application.properties",
  );
  assert.ok(
    k8sDebezium.includes("/q/health/live") &&
      k8sDebezium.includes("/q/health/ready") &&
      k8sDebezium.includes("prometheus.io/scrape"),
    "debezium-cdc.yaml must declare liveness/readiness probes and Prometheus scraping",
  );
  assert.ok(
    k8sDebezium.includes("id:header:x-event-id"),
    "debezium-cdc.yaml must propagate x-event-id header",
  );
  console.log(
    "  ✓ Kubernetes debezium-cdc.yaml secrets, host, probes, Prometheus annotations, and durability verified",
  );

  // 3. Validate Docker Compose CDC healthchecks
  const composeCdc = readRepoFile("docker-compose.cdc.yml");
  assert.ok(
    (composeCdc.match(/\/q\/health\/ready/g) ?? []).length >= 2,
    "docker-compose.cdc.yml must declare /q/health/ready healthchecks for both Debezium services",
  );
  console.log("  ✓ docker-compose.cdc.yml healthchecks verified");

  // 4. Validate polling outbox relays propagate consistent x-event-id & x-outbox-mechanism headers
  const pollingRelays = [
    "apps/order-service/src/outbox/outbox-relay.ts",
    "apps/product-service/src/outbox/outbox-relay.ts",
    "apps/review-service/src/workers/outbox-relay.ts",
    "apps/pricing-service/src/workers/outbox-relay.ts",
    "apps/return-service/src/workers/outbox.worker.ts",
    "apps/inventory-service/src/outbox/inventory-outbox.ts",
  ];
  for (const relayPath of pollingRelays) {
    const src = readRepoFile(relayPath);
    assert.ok(
      src.includes('"x-event-id"'),
      `Polling relay ${relayPath} must propagate x-event-id header`,
    );
    assert.ok(
      src.includes('"x-outbox-mechanism": "polling"'),
      `Polling relay ${relayPath} must propagate x-outbox-mechanism=polling header`,
    );
  }
  // Ensure pricing-service retention purge uses Drizzle `and(...)`, never JS `&&`
  const pricingRelay = readRepoFile(
    "apps/pricing-service/src/workers/outbox-relay.ts",
  );
  assert.ok(
    !pricingRelay.includes('eq(pricingOutbox.status, "PUBLISHED") &&'),
    "pricing-service outbox retention purge must use Drizzle and(...), not JS &&",
  );
  console.log(
    `  ✓ All ${pollingRelays.length} polling outbox relays verified for header parity and safe retention queries`,
  );

  // 5. Validate Alertmanager has symmetrical alerts for BOTH Debezium CDC and Polling Outboxes
  const alertsYml = readRepoFile(
    "infrastructure/observability/prometheus/rules/alerts.yml",
  );
  for (const requiredAlert of [
    "PostgresReplicationSlotInactive",
    "PostgresReplicationSlotLagHigh",
    "DebeziumServerDown",
    "PollingOutboxPublishFailureSpike",
    "PollingOutboxBacklogHigh",
    "PaymentOutboxDeadLettered",
  ]) {
    assert.ok(
      alertsYml.includes(`alert: ${requiredAlert}`),
      `alerts.yml missing required outbox/CDC alert: ${requiredAlert}`,
    );
  }
  console.log(
    "  ✓ Alertmanager rules verified for both Debezium CDC and polling outbox parity",
  );

  console.log(
    "=== ALL DEBEZIUM CDC & POLLING OUTBOX CONSISTENCY TESTS PASSED ===",
  );
}

runOutboxCdcConsistencyTests();
