import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  RegionOwnershipError,
  RegionRouter,
  allocateInventoryByRegion,
  parseRegionRoutingTable,
  parseRegionRoutingTableJson,
  reconcileRegionalFinance,
  reconcileRegionalInventory,
  type RegionRoutingTable,
} from "../../src/regions/index.js";

function manifestRoutingTableJson(relativePath: string): string {
  const url = new URL(
    `../../../../infrastructure/kubernetes/multi-region/${relativePath}`,
    import.meta.url,
  );
  const yaml = readFileSync(url, "utf8");
  const match = /region-routing-table\.json:\s*\|\n([\s\S]+)$/.exec(yaml);
  assert.ok(match, `${relativePath} missing region-routing-table.json block`);
  return match[1]
    .split("\n")
    .map((line) => (line.startsWith("    ") ? line.slice(4) : line))
    .join("\n");
}

function activePassiveTable(
  overrides: Record<string, unknown> = {},
): RegionRoutingTable {
  return parseRegionRoutingTable({
    version: 1,
    mode: "active-passive",
    activeRegion: "us-east-1",
    failover: { enabled: false },
    regions: [
      {
        id: "us-east-1",
        role: "active",
        services: {
          "inventory-service":
            "http://inventory-service.larekmart-us-east.svc.cluster.local:8007",
          "order-service":
            "http://order-service.larekmart-us-east.svc.cluster.local:8001",
        },
        cells: ["cell-a"],
      },
      {
        id: "eu-west-1",
        role: "passive",
        serviceUrlTemplate:
          "http://{service}.larekmart-eu-west.svc.cluster.local:8080",
        cells: ["cell-b"],
      },
    ],
    serviceDomains: {
      "inventory-service": "inventory",
      "order-service": "orders",
    },
    dataOwnership: {
      inventory: {
        owner: "us-east-1",
        failoverOwner: "eu-west-1",
        consistencyModel: "single-writer",
        activeActive: false,
        rpoSeconds: 300,
        rtoSeconds: 1800,
        replication: "async-wal-archive",
      },
      orders: {
        owner: "us-east-1",
        failoverOwner: "eu-west-1",
        consistencyModel: "single-writer",
        activeActive: false,
        rpoSeconds: 60,
        rtoSeconds: 1800,
        replication: "mongodb-replica-set-cross-region",
      },
    },
    ...overrides,
  });
}

export async function runRegionRoutingTests(): Promise<void> {
  console.log(
    "▶ [UNIT] Running Multi-Region Routing, Allocation & Finance tests...",
  );

  // 1. Active-passive routes all traffic to the active region and owner
  const router = new RegionRouter(activePassiveTable());
  const primary = router.resolveUpstream(
    { authUserId: "usr_1" },
    "inventory-service",
    "http://fallback:8007",
  );
  assert.equal(primary.regionId, "us-east-1");
  assert.equal(primary.role, "active");
  assert.equal(primary.failover, false);
  assert.equal(primary.consistencyModel, "single-writer");
  assert.equal(
    primary.url,
    "http://inventory-service.larekmart-us-east.svc.cluster.local:8007",
  );
  assert.equal(router.ownsDomain("us-east-1", "inventory"), true);
  assert.equal(router.ownsDomain("eu-west-1", "inventory"), false);
  assert.deepEqual(router.getObjectives("inventory"), {
    rpoSeconds: 300,
    rtoSeconds: 1800,
  });

  // 2. Failover promotion routes traffic to the passive region when allowed
  const failoverRouter = new RegionRouter(
    activePassiveTable({
      failover: {
        enabled: true,
        promotedRegion: "eu-west-1",
        reason: "primary region outage drill",
        promotedAt: "2026-12-25T00:00:00Z",
      },
    }),
  );
  assert.equal(failoverRouter.getServingRegionId(), "eu-west-1");
  const promoted = failoverRouter.resolveUpstream(
    { authUserId: "usr_1" },
    "order-service",
    "http://fallback:8001",
  );
  assert.equal(promoted.regionId, "eu-west-1");
  assert.equal(promoted.role, "passive");
  assert.equal(promoted.failover, true);
  assert.equal(
    promoted.url,
    "http://order-service.larekmart-eu-west.svc.cluster.local:8080",
  );
  assert.equal(failoverRouter.ownsDomain("eu-west-1", "orders"), true);
  assert.equal(failoverRouter.ownsDomain("us-east-1", "orders"), false);

  // 3. Ownership violation when failover region is not permitted for a domain
  const forbiddenFailover = new RegionRouter(
    activePassiveTable({
      regions: [
        { id: "us-east-1", role: "active" },
        { id: "eu-west-1", role: "passive" },
        { id: "ap-south-1", role: "passive" },
      ],
      failover: { enabled: true, promotedRegion: "eu-west-1" },
      dataOwnership: {
        inventory: {
          owner: "us-east-1",
          failoverOwner: "ap-south-1",
          consistencyModel: "single-writer",
          activeActive: false,
          rpoSeconds: 300,
          rtoSeconds: 1800,
          replication: "async-wal-archive",
        },
      },
      serviceDomains: { "inventory-service": "inventory" },
    }),
  );
  assert.throws(
    () =>
      forbiddenFailover.resolveRegion(
        { authUserId: "usr_1" },
        "inventory-service",
      ),
    (err: unknown) => err instanceof RegionOwnershipError,
  );

  // 4. Config validation: active-active requires explicit consistency model
  assert.throws(
    () =>
      parseRegionRoutingTable({
        mode: "active-active",
        activeRegion: "us-east-1",
        regions: [
          { id: "us-east-1", role: "active" },
          { id: "eu-west-1", role: "active" },
        ],
        dataOwnership: {
          catalog: {
            owner: "us-east-1",
            consistencyModel: "eventual-crdt",
            activeActive: true,
            rpoSeconds: 30,
            rtoSeconds: 600,
            replication: "opensearch-cross-cluster",
          },
        },
      }),
    /consistencyModel is required in active-active mode/,
  );

  const activeActive = new RegionRouter(
    parseRegionRoutingTable({
      mode: "active-active",
      consistencyModel: "per-domain-explicit-consistency",
      activeRegion: "us-east-1",
      regions: [
        { id: "us-east-1", role: "active" },
        { id: "eu-west-1", role: "active" },
      ],
      serviceDomains: {
        "catalog-service": "catalog",
        "inventory-service": "inventory",
      },
      regionAssignments: { "catalog:usr_eu": "eu-west-1" },
      dataOwnership: {
        catalog: {
          owner: "us-east-1",
          consistencyModel: "eventual-crdt",
          activeActive: true,
          rpoSeconds: 30,
          rtoSeconds: 600,
          replication: "opensearch-cross-cluster",
        },
        inventory: {
          owner: "us-east-1",
          consistencyModel: "single-writer",
          activeActive: false,
          rpoSeconds: 300,
          rtoSeconds: 1800,
          replication: "async-wal-archive",
        },
      },
    }),
  );
  assert.equal(
    activeActive.resolveRegion({ authUserId: "usr_eu" }, "catalog-service")
      .regionId,
    "eu-west-1",
  );
  assert.equal(
    activeActive.resolveRegion({ authUserId: "usr_eu" }, "inventory-service")
      .regionId,
    "us-east-1",
    "Non-active-active domain must stay single-writer in active-active mode",
  );

  // 5. Active-passive validation rejects activeRegion with passive role
  assert.throws(
    () =>
      parseRegionRoutingTable({
        activeRegion: "us-east-1",
        regions: [{ id: "us-east-1", role: "passive" }],
        dataOwnership: {
          inventory: {
            owner: "us-east-1",
            consistencyModel: "single-writer",
            activeActive: false,
            rpoSeconds: 300,
            rtoSeconds: 1800,
            replication: "async",
          },
        },
      }),
    /must have role=active/,
  );

  // 6. Regional inventory allocation conserves quantity and honors reserves/caps
  const allocation = allocateInventoryByRegion(100, [
    { regionId: "eu-west-1", weight: 1 },
    { regionId: "us-east-1", weight: 1 },
    { regionId: "ap-south-1", weight: 2 },
  ]);
  assert.equal(allocation.conserved, true);
  assert.equal(
    allocation.allocations.reduce((sum, a) => sum + a.quantity, 0),
    100,
  );
  const byRegion = Object.fromEntries(
    allocation.allocations.map((a) => [a.regionId, a.quantity]),
  );
  assert.equal(byRegion["ap-south-1"], 50);
  assert.equal(byRegion["us-east-1"], 25);
  assert.equal(byRegion["eu-west-1"], 25);

  const withReserve = allocateInventoryByRegion(10, [
    { regionId: "us-east-1", weight: 1, minReserve: 4 },
    { regionId: "eu-west-1", weight: 1, minReserve: 2 },
  ]);
  assert.equal(
    withReserve.allocations.reduce((sum, a) => sum + a.quantity, 0),
    10,
  );
  assert.ok(
    withReserve.allocations.find((a) => a.regionId === "us-east-1")!.quantity >=
      4,
  );

  const capped = allocateInventoryByRegion(100, [
    { regionId: "us-east-1", weight: 1, maxShare: 0.2 },
    { regionId: "eu-west-1", weight: 9 },
  ]);
  assert.equal(
    capped.allocations.reduce((sum, a) => sum + a.quantity, 0),
    100,
  );
  assert.ok(
    capped.allocations.find((a) => a.regionId === "us-east-1")!.quantity <= 20,
  );

  assert.throws(
    () =>
      allocateInventoryByRegion(5, [
        { regionId: "us-east-1", weight: 1, minReserve: 4 },
        { regionId: "eu-west-1", weight: 1, minReserve: 4 },
      ]),
    /below total minimum reserves/,
  );

  // 7. Regional inventory reconciliation detects drift and negatives
  assert.equal(
    reconcileRegionalInventory(100, [
      { regionId: "us-east-1", quantity: 60 },
      { regionId: "eu-west-1", quantity: 40 },
    ]).conserved,
    true,
  );
  const drift = reconcileRegionalInventory(100, [
    { regionId: "us-east-1", quantity: 60 },
    { regionId: "eu-west-1", quantity: -5 },
  ]);
  assert.equal(drift.conserved, false);
  assert.equal(drift.violations.length, 1);

  // 8. Regional financial reconciliation produces zero-net settlement plan
  const finance = reconcileRegionalFinance([
    {
      regionId: "us-east-1",
      ledger: "orders",
      account: "receivable",
      amountMinor: 10000,
      currency: "USD",
    },
    {
      regionId: "eu-west-1",
      ledger: "payments",
      account: "merchant-payable",
      amountMinor: -10000,
      currency: "USD",
    },
  ]);
  assert.equal(finance.balanced, true);
  assert.equal(finance.globalNetMinor, 0);
  assert.deepEqual(finance.regionBalances, {
    "us-east-1": 10000,
    "eu-west-1": -10000,
  });
  assert.deepEqual(finance.settlements, [
    { fromRegion: "eu-west-1", toRegion: "us-east-1", amountMinor: 10000 },
  ]);

  const imbalanced = reconcileRegionalFinance([
    {
      regionId: "us-east-1",
      ledger: "orders",
      account: "receivable",
      amountMinor: 10000,
      currency: "USD",
    },
    {
      regionId: "eu-west-1",
      ledger: "payments",
      account: "merchant-payable",
      amountMinor: -9995,
      currency: "USD",
    },
  ]);
  assert.equal(imbalanced.balanced, false);
  assert.equal(imbalanced.globalNetMinor, 5);
  assert.ok(
    imbalanced.discrepancies.some((d) => d.type === "global-imbalance"),
  );

  const multiCurrency = reconcileRegionalFinance([
    {
      regionId: "us-east-1",
      ledger: "orders",
      account: "receivable",
      amountMinor: 100,
      currency: "USD",
    },
    {
      regionId: "eu-west-1",
      ledger: "orders",
      account: "receivable",
      amountMinor: -100,
      currency: "EUR",
    },
  ]);
  assert.ok(
    multiCurrency.discrepancies.some((d) => d.type === "currency-mixing"),
  );

  // 9. Shipped multi-region manifests parse as valid routing tables
  const baseTable = parseRegionRoutingTableJson(
    manifestRoutingTableJson("base/region-routing-table.yaml"),
  );
  assert.equal(baseTable.mode, "active-passive");
  assert.equal(baseTable.activeRegion, "us-east-1");
  assert.equal(baseTable.failover.enabled, false);
  assert.equal(baseTable.dataOwnership.orders?.failoverOwner, "eu-west-1");

  const failoverTable = parseRegionRoutingTableJson(
    manifestRoutingTableJson("failover/region-routing-table.yaml"),
  );
  assert.equal(failoverTable.failover.enabled, true);
  assert.equal(failoverTable.failover.promotedRegion, "eu-west-1");
  const manifestFailover = new RegionRouter(failoverTable);
  const failoverOrder = manifestFailover.resolveRegion(
    { authUserId: "usr_drill" },
    "order-service",
  );
  assert.equal(failoverOrder.regionId, "eu-west-1");
  assert.equal(failoverOrder.failover, true);
  assert.equal(manifestFailover.ownsDomain("eu-west-1", "orders"), true);

  const rollbackTable = parseRegionRoutingTableJson(
    manifestRoutingTableJson("failover/rollback-routing-table.yaml"),
  );
  assert.equal(rollbackTable.failover.enabled, false);
  assert.equal(rollbackTable.failover.promotedRegion, undefined);
  assert.deepEqual(rollbackTable.dataOwnership, baseTable.dataOwnership);

  const activeActiveTable = parseRegionRoutingTableJson(
    manifestRoutingTableJson("examples/active-active-routing-table.yaml"),
  );
  assert.equal(activeActiveTable.mode, "active-active");
  assert.equal(activeActiveTable.consistencyModel, "eventual-crdt");
  const manifestActiveActive = new RegionRouter(activeActiveTable);
  const manifestCatalog = manifestActiveActive.resolveRegion(
    { tenantId: "tenant-eu-1" },
    "catalog-service",
  );
  assert.equal(manifestCatalog.regionId, "eu-west-1");
  assert.equal(manifestCatalog.consistencyModel, "eventual-crdt");
  const manifestInventory = manifestActiveActive.resolveRegion(
    { tenantId: "tenant-eu-1" },
    "inventory-service",
  );
  assert.equal(manifestInventory.regionId, "us-east-1");
  assert.equal(manifestInventory.consistencyModel, "single-writer");

  console.log(
    "✔ [UNIT] Multi-Region Routing, Allocation & Finance tests passed",
  );
}
