# Runbook: Database Saturation (PostgreSQL / PgBouncer / MongoDB)

**Alerts:** `PostgresDown`, `PostgresConnectionsNearLimit`, `PgBouncerClientWaitHigh`,
`PgBouncerPoolSaturated`, `MongoDBDown`

## Diagnosis

```bash
kubectl get pods -n larekmart -l app.kubernetes.io/name=postgres
kubectl logs -n larekmart -l app.kubernetes.io/name=pgbouncer --tail=100
kubectl exec -n larekmart deploy/postgres -- psql -U postgres -c \
  "SELECT state, wait_event_type, count(*) FROM pg_stat_activity GROUP BY 1,2 ORDER BY 3 DESC;"
```

Prometheus checks:

```promql
pgbouncer_pools_client_waiting_connections
pg_stat_activity_count{state="active"}
rate(pg_stat_database_xact_rollback[5m])
```

- Check `MAX_POOL_*` / `MAX_REPLICAS_*` budgets against `workload-connection-budgets` ConfigMap;
  pooled connection math is validated by `scripts/verify-capacity-budgets.mjs` (write 340/400, read 170/200).
- Check long-running transactions/locks: `pg_locks` blocking queries, idle-in-transaction.

## Mitigation

- **Pool saturation**: find offending service, enable/verify circuit breakers and rate limits
  at gateway; reduce pool size for non-critical consumers; scale read traffic to the read
  PgBouncer/replica plane (RYW respects replay LSN).
- **Connection storm**: confirm PgBouncer `query_wait_timeout` (15s) fails fast; kill idle
  transactions; consider restarting the runaway consumer pod (KEDA lag trigger).
- **Postgres down**: failover to replica if available; restore service; verify WAL replay.
- **MongoDB down**: order-service outbox buffers durably; fail primary over to shard replica set member.
- Never raise DB connections beyond `max_connections` budget without updating budgets and CI gate.

## Verify

Wait time < 50ms, no saturated pool alerts, 5xx and checkout latency recovered.
