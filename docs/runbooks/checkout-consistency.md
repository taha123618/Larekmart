# Runbook: Checkout & Payment Consistency

**Alerts:** `PaymentOutboxDeadLettered`, `PaymentOutboxBufferingActive`,
`InventoryPaymentAttestationRejectedSpike`, `CoreCheckoutConsumerLagHigh`

## Diagnosis

1. Check payment outbox state and DLQ counts:

   ```bash
   kubectl logs -n larekmart -l app.kubernetes.io/name=payment-service --tail=200 | grep -i outbox
   ```

   Inspect Redis/durable outbox keys and DLQ; query `payment-outbox` dead-letter entries.

2. Check `inventory_payment_verification_rejected_total` and attestation errors for
   `inventory-service`; verify Stripe webhook signatures and event ordering.
3. Check core checkout consumer group lag (`order-group`, `inventory-service-group`, `payment-group`).
4. Validate the single source of truth: PostgreSQL inventory ledger invariant
   `availableQuantity + reservedQuantity + soldQuantity = quantity` (all non-negative);
   reconcile recent orders against payment ledger entries.

## Mitigation

- **Dead-lettered payment events**: inspect payload, fix validation/transient dependency,
  replay DLQ messages idempotently (event IDs dedupe via inbox).
- **Outbox buffering active**: Redis state outage likely — follow `redis-failover.md`;
  payments must remain durable (outbox falls back to PostgreSQL/Redis recovery).
- **Attestation rejected spike**: Stripe paid-session verification failing; verify API keys
  and Stripe status, check for forged webhook attempts (security runbook).
- **Checkout lag**: scale consumers via KEDA (within partition cap), check MongoDB/DynamoDB
  latency and DB saturation.
- Never manually mutate reservation counts; use compensation events (`inventory.reservation.released`).

## Verify

Outbox DLQ empty, consumer lag recovered, invariant query returns zero violations,
synthetic checkout probe passes.
