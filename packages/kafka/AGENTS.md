# AGENTS.md — packages/kafka

Scope: `packages/kafka` only. Root rules still apply — start there.

## What this package is

The single place `kafkajs` is used. It exposes `createKafkaClient`,
`createProducer`, and `createConsumer` helpers and the local Kafka compose file.

Consumers: all backend services. Do not import app code into this package.

## Public API

- `createKafkaClient(serviceName, brokers?)` — creates a KafkaJS client with `clientId` set and
  explicit broker addresses (or falls back to environment / default local brokers).
- `createProducer(client)` — wraps `kafkajs` producer usage.
- `createConsumer(client, config)` — wraps consumer setup with single-message and batch-processing support.
  - `consumer.subscribe(topics, options?)` — subscribes to topics with single-message `eachMessage` handlers.
  - `consumer.subscribeBatch(topics, batchOptions?, retryOptions?)` — wraps `eachBatch` with high-throughput micro-batching, configurable `resolveOffset` / `commitOffsetsIfNecessary`, heartbeat management, and DLQ routing for batch failures.
  - Architectural blueprint: [docs/plans/hyperscale-flash-sale-architecture-hardening.md](../../docs/plans/hyperscale-flash-sale-architecture-hardening.md).

Current helper surface is intentionally small. Expose helpers, not raw clients.

## Kafka conventions

- Topic naming: `<entity>.<past-tense-event>` — `product.created`, `payment.successful`.
- Producer envelope: `{ value: payload }`.
- Consumers receive the parsed message and read `message.value`.
- Subscriptions: `[{ topicName, topicHandler }]`. A topic appears once per consumer.
- Consumer groups: one per service, named `<service>-group` or the service name for
  `email-service`.
- `fromBeginning` defaults to `false` (configurable per consumer via `ConsumerRetryOptions.fromBeginning`, per topic via `{ topicName, topicHandler, fromBeginning }`, or globally via `KAFKA_FROM_BEGINNING=true`). Side-effecting business consumers do not replay history unexpectedly; backfill/replay consumers opt in explicitly. Keep handlers idempotent for at-least-once delivery.
- `autoCreateTopics` defaults to `false` in `NODE_ENV=production` (failing fast if topics are not provisioned by `init-topics.ts` / Strimzi) and dynamically mirrors the central `RF=3` / `min.insync.replicas=2` policy in dev/test via `admin.describeCluster()`.

## Local infrastructure

- `packages/kafka/docker-compose.yml` runs 3 KRaft (ZooKeeper-less) brokers (`apache/kafka:3.8.0`, matching Strimzi `3.8.0`) on
  `127.0.0.1:9094`, `:9095`, `:9096` and Kafka UI (`provectuslabs/kafka-ui:v0.7.2`) on `127.0.0.1:8080`, with `RF=3`, `min.insync.replicas=2`, and `KAFKA_AUTO_CREATE_TOPICS_ENABLE=false`.
- Start it with `docker compose -f packages/kafka/docker-compose.yml up -d && pnpm --filter @repo/kafka topics:init`.
- Broker ports are bound to `127.0.0.1` only: a PLAINTEXT broker reachable from the
  network lets any peer impersonate any service on the event bus. Do not re-publish
  these ports on `0.0.0.0`; SASL/SCRAM + ACLs are required before any shared exposure.
- Broker addresses resolve from the `KAFKA_BROKERS` env var (comma-separated) when
  set, falling back to the three local development brokers. media-service uses this
  for its containerized single-broker setup. Note the local brokers are still bound
  to `127.0.0.1` only: do not re-publish them on `0.0.0.0` without SASL/SCRAM + ACLs.

## Error handling & Dead-Letter Queue (DLQ)

- `createConsumer` implements automated retry and Dead-Letter Queue routing by default (`ConsumerRetryOptions`):
  - **Poison-Pill Fast-Fail (Single & Batch)**: Non-transient errors (`SyntaxError`, `ZodError`, `ValidationError`) bypass retries and route directly to `<topic>.dlq` on attempt 1 in both `subscribe()` and `subscribeBatch()`.
  - **Exponential Backoff**: Transient handler errors retry up to `maxRetries` (default 3) with exponential backoff (default 1s, 2s, 4s).
  - **Strict Offset & DLQ Durability**: Offsets NEVER advance until either the handler succeeds or `<topic>.dlq` publishing succeeds. If the DLQ producer fails (or `enableDlq: false`), the error propagates directly out of `eachMessage` / `eachBatch` before `resolveOffset` or `commitOffsetsIfNecessary`.
  - **Isolated KafkaJS Compatibility Shim**: Node 20+ KafkaJS 2.x compatibility guards live in `src/kafkajs-compat.ts` (version-gated to `2.x`, opt-out via `KAFKAJS_DISABLE_NODE20_PATCH=true`).

## DLQ Operations & Guarded Replay Engine

- `discoverDlqTopics(kafkaAdmin)`: Discovers all provisioned `<topic>.dlq` topics across the cluster.
- `getDlqTopicSummaries(kafkaAdmin)`: Returns live partition watermarks, message counts, and offset ranges.
- `fetchDlqRecords(kafka, options)`: Inspects dead letters and parses error diagnostic headers without committing consumer offsets.
- `replayDeadLetter(kafka, record, options)`: Safely republishes messages back to source topics with provenance headers (`x-larekmart-replay-count`, `x-larekmart-replayed-by`, `x-larekmart-payload-modified`), while diverting repeat failures ($\ge 3$ replays) to terminal graveyard `<topic>.dlq.parked`.
- `runDlqMirrorWorker(kafka, opensearchNode?)`: Background daemon streaming all `*.dlq` events into OpenSearch (`larekmart-dlq-records`) in real time.
- CLI: Run `pnpm dlq` (`pnpm dlq list`, `pnpm dlq inspect <topic>`, `pnpm dlq replay <topic> <partition> <offset>`, `pnpm dlq mirror`).

## What not to do

- Do not instantiate `kafkajs` directly in apps. Use the package helpers.
- Do not add app-specific logic into this package.
- Do not export raw KafkaJS internals unnecessarily.
- Do not remove or rename public helpers without checking every consumer.

## Verification

```bash
pnpm --filter @repo/kafka test          # Unit tests (DLQ routing, poison pills, retry backoff)
pnpm --filter @repo/kafka check-types   # Type check
```
