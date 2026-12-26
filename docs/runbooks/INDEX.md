# Incident Runbooks Index

Operational runbooks not tied to a single alert (such as
[online-schema-change.md](./online-schema-change.md)) live alongside the alert
runbooks below.

Alertmanager annotations link to `https://docs.larekmart.com/runbooks/<slug>`.
Every alert defined in `infrastructure/observability/prometheus/rules/*.yml` maps
to a runbook below. Coverage is enforced in CI by
`node scripts/verify-slo-and-chaos.mjs`.

| Alert                                                                                                                                                                                                                                                                                                       | Runbook                                                  | Severity           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------ |
| `ServiceDown`                                                                                                                                                                                                                                                                                               | [service-down.md](./service-down.md)                     | critical           |
| `HighErrorRate`                                                                                                                                                                                                                                                                                             | [high-error-rate.md](./high-error-rate.md)               | critical           |
| `HighLatencyP99`                                                                                                                                                                                                                                                                                            | [high-latency-p99.md](./high-latency-p99.md)             | warning            |
| `BrowsingErrorBudgetBurnCritical`, `BrowsingErrorBudgetBurnWarning`, `SearchErrorBudgetBurnCritical`, `SearchErrorBudgetBurnWarning`, `InventoryErrorBudgetBurnCritical`, `InventoryErrorBudgetBurnWarning`, `CheckoutErrorBudgetBurnCritical`, `CheckoutErrorBudgetBurnWarning`, `SloErrorBudgetExhausted` | [error-budget-burn.md](./error-budget-burn.md)           | critical / warning |
| `BrowsingLatencySloBreach`, `SearchLatencySloBreach`, `InventoryLatencySloBreach`, `CheckoutLatencySloBreach`                                                                                                                                                                                               | [high-latency-p99.md](./high-latency-p99.md)             | warning            |
| `PodCrashLooping`, `PodNotReady`, `DeploymentReplicasMismatch`, `HighCPUUsage`, `LowMemoryAvailable`, `DiskSpaceRunningLow`, `DiskSpaceCritical`                                                                                                                                                            | [kubernetes-capacity.md](./kubernetes-capacity.md)       | critical / warning |
| `PostgresDown`, `PostgresConnectionsNearLimit`, `PgBouncerClientWaitHigh`, `PgBouncerPoolSaturated`, `MongoDBDown`                                                                                                                                                                                          | [database-saturation.md](./database-saturation.md)       | critical / warning |
| `RedisDown`, `RedisStateDown`, `RedisMemoryUsageHigh`, `RedisStateMemoryCritical`                                                                                                                                                                                                                           | [redis-failover.md](./redis-failover.md)                 | critical / warning |
| `KafkaConsumerLag`, `KafkaBrokerDown`, `SchemaRegistryDown`, `SchemaRegistryHighErrorRate`, `PostgresReplicationSlotInactive`, `PostgresReplicationSlotLagHigh`, `DebeziumServerDown`, `PollingOutboxPublishFailureSpike`, `PollingOutboxBacklogHigh`                                                       | [kafka-and-cdc.md](./kafka-and-cdc.md)                   | critical / warning |
| `PaymentOutboxDeadLettered`, `PaymentOutboxBufferingActive`, `InventoryPaymentAttestationRejectedSpike`, `CoreCheckoutConsumerLagHigh`                                                                                                                                                                      | [checkout-consistency.md](./checkout-consistency.md)     | critical           |
| `InventoryOutboxFallbackSpike`, `InventoryOutboxDeliveryFailure`                                                                                                                                                                                                                                            | [inventory-integrity.md](./inventory-integrity.md)       | critical / warning |
| `SyntheticCheckoutProbeFailure`, `SyntheticReadProbeDegraded`, `SyntheticProbeLatencyHigh`                                                                                                                                                                                                                  | [synthetic-probes.md](./synthetic-probes.md)             | critical / warning |
| `UptimeProbeFailed`, `UptimeProbeDegraded`, `UptimeProbeLatencyHigh`, `UptimeTlsCertificateExpiring`                                                                                                                                                                                                        | [uptime-blackbox.md](./uptime-blackbox.md)               | critical / warning |
| `ClientErrorRateHigh`                                                                                                                                                                                                                                                                                       | [client-error-telemetry.md](./client-error-telemetry.md) | warning            |
| `BruteForceAuthenticationDetected`, `AuthorizationBypassSpike`, `RateLimitThresholdBreached`, `FalcoCriticalSecurityEvent`, `PaymentWebhookSignatureFailureSpike`, `SSRFMetadataAccessAttempt`, `SecretStoreSyncFailure`                                                                                    | [security-incidents.md](./security-incidents.md)         | critical / warning |
| `HighFeatureDriftDetected`, `MLInferenceLatencyHigh`, `MLTrainingQualityGateRejected`                                                                                                                                                                                                                       | [mlops-incidents.md](./mlops-incidents.md)               | critical / warning |

## Security and continuity runbooks

Procedures that complement the alert-specific runbooks above:

- [security-incidents.md](./security-incidents.md) — security alert triage and containment.
- [digital-forensics.md](./digital-forensics.md) — evidence preservation, collection, and chain of custody.
- [ransomware-recovery.md](./ransomware-recovery.md) — ransomware containment, eradication, and restore.
- [online-schema-change.md](./online-schema-change.md) — zero-downtime schema migrations.

Enterprise security architecture documentation lives in
[THREAT-MODEL.md](../THREAT-MODEL.md),
[IDENTITY-ACCESS-MANAGEMENT.md](../IDENTITY-ACCESS-MANAGEMENT.md),
[SECURITY-OPERATIONS-SIEM.md](../SECURITY-OPERATIONS-SIEM.md),
[DATA-PROTECTION-CRYPTOGRAPHY.md](../DATA-PROTECTION-CRYPTOGRAPHY.md), and
[BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md](../BUSINESS-CONTINUITY-AND-RANSOMWARE-RECOVERY.md).
