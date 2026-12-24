# Runbook: Kafka, Schema Registry & CDC

**Alerts:** `KafkaConsumerLag`, `KafkaBrokerDown`, `SchemaRegistryDown`,
`SchemaRegistryHighErrorRate`, `PostgresReplicationSlotInactive`,
`PostgresReplicationSlotLagHigh`, `DebeziumServerDown`,
`PollingOutboxPublishFailureSpike`, `PollingOutboxBacklogHigh`

## Diagnosis

```bash
kubectl get kafka,kafkatopic -n kafka
kubectl get pods -n kafkacat 2>/dev/null || kubectl get pods -n larekmart -l app.kubernetes.io/name=kafka
kubectl logs -n larekmart deploy/debezium-cdc --tail=100
```

- Check consumer lag per group/topic (`kafka_consumergroup_lag`), DLQ topic depth,
  broker disk usage, under-replicated partitions (`kafka_server_..._UnderReplicatedPartitions`).
- CDC: confirm replication slot active and WAL lag
  (`pg_replication_slots_active`, `pg_replication_slots_pg_wal_lsn_diff`).

## Mitigation

- **Consumer lag**: KEDA Kafka scaler should scale up to partition cap; confirm
  `kubectl get scaledobject -n larekmart`. Check poison-pill DLQ (inspect DLQ topic,
  fix consumer, replay with tooling). Ensure `maxReplicaCount <= partition count`.
- **Broker down**: RF=3/min ISR=2; wait for leadership election, restart crashed broker pod,
  verify disk (retention/compaction).
- **Schema Registry down**: producer/consumer schema validation failures; restore Karapace pod,
  verify compatibility config.
- **Replication slot inactive/lag**: restart Debezium connector (`kubectl delete pod` triggers
  rebalance), verify slot is active, monitor WAL archive disk; drop stale unused slots carefully.
- **Polling outbox backlog/failures**: check outbox relay workers, DB connectivity, Kafka
  publish auth; topics are created with retention from `messaging/kafka-topics.yaml`.

## Verify

Lag returns below threshold, DLQ stable, replication slot active with lag < 100MB,
no schema registry errors.
