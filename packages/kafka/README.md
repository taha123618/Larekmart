# `@repo/kafka`

KafkaJS client wrapper, Confluent Schema Registry wire-format support, Dead-Letter Queue (DLQ) poison-pill isolation, dynamic replication-aware topic provisioning, exponential retry backoff, and KRaft local Docker Compose infrastructure for Larekmart.

---

## Public API

- `createKafkaClient(serviceName, brokers?)`: Creates a KafkaJS instance resolving brokers from explicit arguments, `KAFKA_BROKERS` / `KAFKA_BOOTSTRAP_SERVERS`, or local defaults (`localhost:9094,9095,9096`).
- `createProducer(client)`: Helper wrapping producer connection, W3C `traceparent` header propagation, and publishing with `{ value: payload }` envelope. `allowAutoTopicCreation` defaults to `false` in production.
- `createConsumer(client, groupId, options?)`: Helper wrapping consumer coordination, partition subscriptions, poison-pill DLQ routing, exponential retry backoff, crash auto-recovery, and batch processing.
  - `consumer.subscribe(topics)`: Message-by-message consumption with retry `heartbeat()` calls, deduplicated DLQ producer initialization, and fail-closed DLQ routing.
  - `consumer.subscribeBatch(topics)`: High-throughput batch consumption (`eachBatch`) with micro-batch chunking, automated `heartbeat()` calls, per-item poison-pill isolation, and automatic `CRASH` recovery.
  - `fromBeginning`: Defaults to `false` (overridable via `KAFKA_FROM_BEGINNING=true` or per-topic `fromBeginning: true`) so new side-effecting consumer groups do not accidentally replay historical events.
  - `autoCreateTopics`: Defaults to `false` in production (failing fast if topics are not provisioned via `topics:init` or Strimzi `KafkaTopic` manifests) and uses dynamic cluster broker count (`RF=3`, `min.insync.replicas=2`) in non-production.

---

## Dead-Letter Queue (DLQ) & Offset Safety

- **Poison-Pill Fast-Fail**: Non-transient errors (`SyntaxError`, `ZodError`, `ValidationError`) bypass retries and route directly to `<topic>.dlq` on attempt 1 (both single-message and batch paths).
- **Exponential Backoff with Heartbeats**: Transient handler errors retry up to `maxRetries` (default `3`) with exponential backoff (`1s`, `2s`, `4s`) while sending Kafka group heartbeats between retries to prevent spurious rebalances.
- **Fail-Closed Offset Commit**: `dispatchToDlq()` never swallows publish failures and throws if `enableDlq: false` — Kafka offsets are NEVER committed unless a message was successfully processed or durably persisted to `<topic>.dlq`.

---

## Local KRaft Cluster

Start the 3-broker **ZooKeeper-less KRaft** Apache Kafka `3.8.0` cluster with Kafka UI (`v0.7.2`):

```bash
docker compose -f packages/kafka/docker-compose.yml up -d
```

- **Brokers (KRaft)**: `localhost:9094`, `localhost:9095`, `localhost:9096`
- **Kafka UI**: `http://localhost:8080`

---

## Verification & Testing

```bash
# Offline unit tests (DLQ routing, offset safety, poison-pill fast-fail, batch consumers)
pnpm --filter @repo/kafka test

# Type check
pnpm --filter @repo/kafka check-types
```
