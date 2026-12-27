import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALL_LAREKMART_TOPICS,
  TIER_1_TOPICS,
  TIER_2_TOPICS,
  TIER_3_TOPICS,
  getTopicPartitionCount,
  getTopicTier,
} from "../src/init-topics";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

interface ParsedScaledObject {
  name: string;
  targetName: string;
  maxReplicaCount: number;
  triggerTypes: string[];
  triggers: Array<{
    consumerGroup: string;
    topic: string;
    bootstrapServers: string;
  }>;
}

/**
 * Minimal dependency-free parser for KEDA ScaledObject YAML manifests.
 */
function parseKedaScaledObjects(yamlText: string): ParsedScaledObject[] {
  const docs = yamlText.split(/^---\s*$/m);
  const results: ParsedScaledObject[] = [];

  for (const doc of docs) {
    if (!/kind:\s*ScaledObject\b/.test(doc)) continue;

    const nameMatch = doc.match(
      /metadata:\s*\n(?:\s+.*\n)*?\s+name:\s*([^\s#]+)/,
    );
    const targetMatch = doc.match(
      /scaleTargetRef:\s*\n(?:\s+.*\n)*?\s+name:\s*([^\s#]+)/,
    );
    const maxReplicaMatch = doc.match(/maxReplicaCount:\s*(\d+)/);

    assert.ok(nameMatch?.[1], "ScaledObject must have metadata.name");
    assert.ok(targetMatch?.[1], "ScaledObject must have scaleTargetRef.name");
    assert.ok(maxReplicaMatch?.[1], "ScaledObject must have maxReplicaCount");

    const triggersIdx = doc.search(/^ {2}triggers:\s*$/m);
    const triggersSection = triggersIdx === -1 ? "" : doc.slice(triggersIdx);
    const triggerTypes: string[] = [];
    for (const match of triggersSection.matchAll(
      /^\s*-\s+type:\s*([^\s#]+)/gm,
    )) {
      if (match[1]) triggerTypes.push(match[1]);
    }

    const triggers: ParsedScaledObject["triggers"] = [];
    const triggerBlocks = doc.split(/-\s+type:\s*kafka/).slice(1);
    for (const block of triggerBlocks) {
      const groupMatch = block.match(/consumerGroup:\s*([^\s#]+)/);
      const topicMatch = block.match(/topic:\s*([^\s#]+)/);
      const bootstrapMatch = block.match(/bootstrapServers:\s*([^\s#]+)/);
      if (groupMatch?.[1] && topicMatch?.[1]) {
        triggers.push({
          consumerGroup: groupMatch[1],
          topic: topicMatch[1],
          bootstrapServers: bootstrapMatch?.[1] ?? "",
        });
      }
    }

    results.push({
      name: nameMatch[1],
      targetName: targetMatch[1],
      maxReplicaCount: Number.parseInt(maxReplicaMatch[1], 10),
      triggerTypes,
      triggers,
    });
  }

  return results;
}

function runPartitionKedaAlignmentTests() {
  console.log("=== KEDA Consumer-Group Scaling & Partition Ceiling Tests ===");

  const allTopicsSet = new Set<string>(ALL_LAREKMART_TOPICS);

  // 1. Every tiered topic must exist in ALL_LAREKMART_TOPICS (catches typos like pricing.quote.generated)
  for (const [tierName, set] of [
    ["TIER_1_TOPICS", TIER_1_TOPICS],
    ["TIER_2_TOPICS", TIER_2_TOPICS],
    ["TIER_3_TOPICS", TIER_3_TOPICS],
  ] as const) {
    for (const topic of set) {
      assert.ok(
        allTopicsSet.has(topic),
        `${tierName} contains topic "${topic}" that is missing from ALL_LAREKMART_TOPICS`,
      );
    }
  }
  console.log("  ✓ All tiered topics exist in ALL_LAREKMART_TOPICS");

  // 2. Parse keda-scaledobjects.yaml and verify partition >= maxReplicaCount
  const kedaPath = path.join(
    REPO_ROOT,
    "infrastructure/kubernetes/base/autoscaling/keda-scaledobjects.yaml",
  );
  const kedaYaml = fs.readFileSync(kedaPath, "utf-8");
  const scaledObjects = parseKedaScaledObjects(kedaYaml);
  assert.ok(
    scaledObjects.length >= 6,
    `Expected at least 6 KEDA ScaledObjects (including order, inventory, payment), found ${scaledObjects.length}`,
  );

  for (const so of scaledObjects) {
    assert.ok(
      so.triggerTypes.length > 0,
      `ScaledObject ${so.name} must define at least one trigger`,
    );

    // Some workloads are intentionally not Kafka-lag bound (for example the
    // WebSocket-connection-bound chat-service). They must still scale on an
    // explicit non-Kafka signal; all Kafka triggers remain partition-checked.
    if (so.triggers.length === 0) {
      assert.ok(
        so.triggerTypes.some((type) =>
          ["prometheus", "cpu", "memory"].includes(type),
        ),
        `ScaledObject ${so.name} defines no kafka trigger and no supported non-kafka trigger`,
      );
      console.log(
        `  ✓ ${so.name} (maxReplicaCount=${so.maxReplicaCount}): non-kafka triggers [${so.triggerTypes.join(", ")}]`,
      );
      continue;
    }

    for (const trigger of so.triggers) {
      assert.ok(
        allTopicsSet.has(trigger.topic),
        `ScaledObject ${so.name} references unknown topic "${trigger.topic}"`,
      );

      assert.strictEqual(
        trigger.bootstrapServers,
        "kafka-cluster-kafka-bootstrap.kafka.svc.cluster.local:9092",
        `ScaledObject ${so.name} trigger ${trigger.topic} must point to Strimzi internal bootstrap`,
      );

      const partitions = getTopicPartitionCount(trigger.topic);
      assert.ok(
        partitions >= so.maxReplicaCount,
        `KEDA partition ceiling violation on ${so.name}: topic "${trigger.topic}" has ${partitions} partitions (${getTopicTier(trigger.topic)}), which is < maxReplicaCount=${so.maxReplicaCount}. Excess replicas would sit idle!`,
      );
    }

    console.log(
      `  ✓ ${so.name} (maxReplicaCount=${so.maxReplicaCount}): all ${so.triggers.length} kafka trigger topics have partitions >= ${so.maxReplicaCount}`,
    );
  }

  // 3. Cross-check KEDA consumer groups and topics against actual service source files
  const emailSrc = fs.readFileSync(
    path.join(REPO_ROOT, "apps/email-service/src/index.ts"),
    "utf-8",
  );
  const notificationConfigSrc = fs.readFileSync(
    path.join(REPO_ROOT, "apps/notification-service/internal/config/config.go"),
    "utf-8",
  );
  const notificationHandlerSrc = fs.readFileSync(
    path.join(
      REPO_ROOT,
      "apps/notification-service/internal/consumers/domain_events.go",
    ),
    "utf-8",
  );
  const analyticConfigSrc = fs.readFileSync(
    path.join(REPO_ROOT, "apps/analytic-service/internal/config/config.go"),
    "utf-8",
  );
  const analyticConsumerSrc = fs.readFileSync(
    path.join(
      REPO_ROOT,
      "apps/analytic-service/internal/ingestion/consumer.go",
    ),
    "utf-8",
  );

  const orderKafkaSrc = fs.readFileSync(
    path.join(REPO_ROOT, "apps/order-service/src/utils/kafka.ts"),
    "utf-8",
  );
  const orderSubSrc = fs.readFileSync(
    path.join(REPO_ROOT, "apps/order-service/src/utils/subscriptions.ts"),
    "utf-8",
  );
  const inventoryKafkaSrc = fs.readFileSync(
    path.join(REPO_ROOT, "apps/inventory-service/src/utils/kafka.ts"),
    "utf-8",
  );
  const inventoryConsumerSrc = fs.readFileSync(
    path.join(
      REPO_ROOT,
      "apps/inventory-service/src/workers/inventory-event.consumer.ts",
    ),
    "utf-8",
  );
  const paymentKafkaSrc = fs.readFileSync(
    path.join(REPO_ROOT, "apps/payment-service/src/utils/kafka.ts"),
    "utf-8",
  );
  const paymentSubSrc = fs.readFileSync(
    path.join(REPO_ROOT, "apps/payment-service/src/utils/subscriptions.ts"),
    "utf-8",
  );

  const serviceChecks: Record<
    string,
    { groupSource: string; topicSource: string }
  > = {
    "email-service": { groupSource: emailSrc, topicSource: emailSrc },
    "notification-service": {
      groupSource: notificationConfigSrc,
      topicSource: notificationConfigSrc + "\n" + notificationHandlerSrc,
    },
    "analytic-service": {
      groupSource: analyticConfigSrc,
      topicSource: analyticConsumerSrc,
    },
    "order-service": {
      groupSource: orderKafkaSrc,
      topicSource: orderSubSrc,
    },
    "inventory-service": {
      groupSource: inventoryKafkaSrc,
      topicSource: inventoryConsumerSrc,
    },
    "payment-service": {
      groupSource: paymentKafkaSrc,
      topicSource: paymentSubSrc,
    },
  };

  for (const requiredTarget of [
    "email-service",
    "notification-service",
    "analytic-service",
    "order-service",
    "inventory-service",
    "payment-service",
  ]) {
    const so = scaledObjects.find(
      (candidate) => candidate.targetName === requiredTarget,
    );
    assert.ok(
      so,
      `Missing KEDA ScaledObject for critical consumer deployment "${requiredTarget}"`,
    );
    assert.ok(
      so.triggers.length > 0,
      `Critical consumer deployment "${requiredTarget}" must define at least one kafka trigger`,
    );
  }

  // 4. Verify zero dual-HPA conflicts between static hpa.yaml and KEDA ScaledObjects
  const hpaYaml = fs.readFileSync(
    path.join(REPO_ROOT, "infrastructure/kubernetes/base/autoscaling/hpa.yaml"),
    "utf-8",
  );
  const staticHpaTargets = new Set<string>();
  for (const doc of hpaYaml.split(/^---\s*$/m)) {
    if (!/kind:\s*HorizontalPodAutoscaler\b/.test(doc)) continue;
    const targetMatch = doc.match(
      /scaleTargetRef:\s*\n(?:\s+.*\n)*?\s+name:\s*([^\s#]+)/,
    );
    if (targetMatch?.[1]) staticHpaTargets.add(targetMatch[1]);
  }
  for (const so of scaledObjects) {
    assert.ok(
      !staticHpaTargets.has(so.targetName),
      `Dual-HPA conflict: "${so.targetName}" has BOTH a KEDA ScaledObject and a static HorizontalPodAutoscaler in hpa.yaml`,
    );
  }
  console.log(
    "  ✓ Zero dual-HPA conflicts between KEDA ScaledObjects and static hpa.yaml",
  );

  for (const so of scaledObjects) {
    const check = serviceChecks[so.targetName];
    if (!check) continue;

    for (const trigger of so.triggers) {
      assert.ok(
        check.groupSource.includes(`"${trigger.consumerGroup}"`),
        `ScaledObject ${so.name} consumerGroup "${trigger.consumerGroup}" not found in ${so.targetName} source`,
      );
      assert.ok(
        check.topicSource.includes(`"${trigger.topic}"`),
        `ScaledObject ${so.name} trigger topic "${trigger.topic}" not subscribed by ${so.targetName}`,
      );
    }
    console.log(
      `  ✓ ${so.targetName} consumerGroup and trigger topics verified against live service source`,
    );
  }

  console.log(
    "=== ALL KEDA PARTITION & CONSUMER-GROUP ALIGNMENT TESTS PASSED ===",
  );
}

runPartitionKedaAlignmentTests();
