# Runbook: Inventory Integrity

**Alerts:** `InventoryOutboxFallbackSpike`, `InventoryOutboxDeliveryFailure`

## Diagnosis

- Check inventory outbox relay metrics (`inventory_outbox_events_total{outcome=...}`),
  fallback counts (Redis-unavailable writes queued in PostgreSQL outbox), and DLQ.
- Inspect gatekeeper state vs PostgreSQL ledger:

  ```sql
  SELECT "variantId",
         "availableQuantity" + "reservedQuantity" + "soldQuantity" AS total,
         quantity
  FROM inventory
  WHERE "availableQuantity" < 0 OR "reservedQuantity" < 0 OR "soldQuantity" < 0
     OR "availableQuantity" + "reservedQuantity" + "soldQuantity" <> quantity;
  ```

- Confirm Redis state pod health (`redis-failover.md`).

## Mitigation

- **Fallback spike**: Redis state outage or pub/sub failure; restore Redis, let outbox
  relay catch up (`inventory-service` workers), verify gatekeeper re-sync.
- **Delivery failure**: Kafka unavailable — follow `kafka-and-cdc.md`; outbox retains events
  until publish succeeds; do not drain without confirming broker health.
- **Invariant violations**: immediately stop affected reservations (feature flag / gateway
  route block), run reconciliation job, restore from PostgreSQL ledger authority, open incident.

## Verify

`InventoryOutboxFallbackSpike` resolved, outbox backlog drains, invariant query returns 0 rows,
oversell metrics (`inventory_oversell_prevented_total`) show protection working.
