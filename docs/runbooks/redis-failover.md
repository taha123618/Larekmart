# Runbook: Redis Failure / Memory Pressure

**Alerts:** `RedisDown`, `RedisStateDown`, `RedisMemoryUsageHigh`, `RedisStateMemoryCritical`

## Diagnosis

```bash
kubectl get pods -n larekmart -l app.kubernetes.io/name=redis-state
kubectl logs -n larekmart -l app.kubernetes.io/name=redis-state --tail=100
kubectl exec -n larekmart deploy/redis-state -- redis-cli -p 6379 INFO memory | head -30
```

- `redis-state` (port 6380 in-cluster state plane) uses `noeviction` + AOF for stock
  gatekeeper, idempotency, presence, and payment outbox replay.
- Cache Redis (Sentinel cluster) handles read caching with eviction.

## Mitigation

- **State Redis down**: Kubernetes restarts pod from AOF; verify Sentinel failover for cache plane.
  During outage inventory-service falls back safely (no oversell) and payment outbox buffers
  (see `PaymentOutboxBufferingActive`).
- **Memory critical**: identify key growth (`redis-cli --bigkeys`), expire stale keys,
  never switch `noeviction` to allkeys-lru for the state plane (would lose idempotency/stock locks).
  Scale memory limit/pod resources; verify TTLs on idempotency keys.
- **Persistent crash**: check AOF corruption, disk space on Redis PVC, and node memory.

## Verify

`redis_up == 1`, sentinel has master, no memory alerts, gatekeeper claims working,
checkout latency recovered.
