import assert from "node:assert/strict";
import {
  CellRouter,
  extractCellRoutingInput,
  parseCellRoutingTable,
  parseCellRoutingTableJson,
  placeEntities,
  reconcileCrossCellOperations,
  applyPlacementReconciliation,
  type CellRoutingTable,
  type CrossCellOperation,
} from "../../src/cells/index.js";

function buildTable(): CellRoutingTable {
  return parseCellRoutingTable({
    version: 1,
    defaultCell: "cell-a",
    cells: [
      {
        id: "cell-a",
        region: "us-east-1",
        status: "active",
        weight: 3,
        services: {
          "inventory-service":
            "http://inventory-service.larekmart-cell-a.svc.cluster.local:8007",
        },
      },
      {
        id: "cell-b",
        region: "eu-west-1",
        status: "active",
        weight: 1,
        serviceUrlTemplate:
          "http://{service}.larekmart-{cell}.svc.cluster.local:{port}",
        defaultServicePort: "8000",
        servicePorts: { "inventory-service": "8007" },
      },
      { id: "cell-c", status: "draining", weight: 1 },
    ],
    assignments: {
      warehouses: { "wh-1": "cell-b" },
      sellers: { "sel-1": "cell-a" },
      vendors: { "ven-1": "cell-b" },
      tenants: { "ten-1": "cell-a" },
      users: { "usr-1": "cell-b" },
      guests: { "guest-1": "cell-a" },
      sessions: { "sess-1": "cell-b" },
    },
  });
}

export async function runCellRouterTests(): Promise<void> {
  console.log(
    "▶ [UNIT] Running Cell Routing, Placement & Reconciliation tests...",
  );

  const router = new CellRouter(buildTable());

  // 1. Assignment precedence: warehouse > seller > vendor > tenant > user > guest > session
  const fullInput = {
    warehouseId: "wh-1",
    sellerId: "sel-1",
    vendorId: "ven-1",
    tenantId: "ten-1",
    authUserId: "usr-1",
    guestToken: "guest-1",
    sessionId: "sess-1",
    clientIp: "203.0.113.7",
  };
  assert.equal(router.resolveCell(fullInput)?.cellId, "cell-b");
  assert.equal(router.resolveCell(fullInput)?.reason, "warehouse");

  const { warehouseId: _w, ...withoutWarehouse } = fullInput;
  assert.equal(router.resolveCell(withoutWarehouse)?.reason, "seller");
  assert.equal(router.resolveCell(withoutWarehouse)?.cellId, "cell-a");

  const { sellerId: _s, ...withoutSeller } = withoutWarehouse;
  assert.equal(router.resolveCell(withoutSeller)?.reason, "vendor");

  const { vendorId: _v, ...withoutVendor } = withoutSeller;
  assert.equal(router.resolveCell(withoutVendor)?.reason, "tenant");

  const { tenantId: _t, ...withoutTenant } = withoutVendor;
  assert.equal(router.resolveCell(withoutTenant)?.reason, "user");
  assert.equal(router.resolveCell(withoutTenant)?.cellId, "cell-b");

  const { authUserId: _u, ...withoutUser } = withoutTenant;
  assert.equal(router.resolveCell(withoutUser)?.reason, "guest");

  const { guestToken: _g, ...withoutGuest } = withoutUser;
  assert.equal(router.resolveCell(withoutGuest)?.reason, "session");

  const { sessionId: _sess, ...anonymous } = withoutGuest;
  const anonymousResolution = router.resolveCell(anonymous);
  assert.equal(anonymousResolution?.reason, "hash");
  assert.equal(
    anonymousResolution?.cellId,
    router.resolveCell(anonymous)?.cellId,
    "Anonymous hash routing must be deterministic",
  );

  // 2. Unknown or inactive assignments fall through to lower priority / hash
  const unknownWarehouse = router.resolveCell({
    warehouseId: "wh-unknown",
    sellerId: "sel-1",
  });
  assert.equal(unknownWarehouse?.reason, "seller");

  const drainingTarget = router.resolveCell({
    warehouseId: "wh-1",
    sellerId: "sel-1",
  });
  // cell-b active, so wh-1 resolves cleanly; draining cell-c is never selected
  const withDrainingAssignment = new CellRouter(
    parseCellRoutingTable({
      cells: [
        { id: "cell-a", status: "active", weight: 1 },
        { id: "cell-c", status: "draining", weight: 1 },
      ],
      assignments: { warehouses: { "wh-x": "cell-c" } },
    }),
  );
  const fallback = withDrainingAssignment.resolveCell({ warehouseId: "wh-x" });
  assert.equal(fallback?.reason, "hash");
  assert.equal(fallback?.cellId, "cell-a");

  // 3. Region scoping restricts candidate cells
  const euOnly = router.resolveCell({ authUserId: "usr-unknown" }, "eu-west-1");
  assert.equal(euOnly?.cellId, "cell-b");

  // 4. Upstream URL resolution: explicit map, template, fallback
  assert.equal(
    router.resolveServiceUrl(
      "cell-a",
      "inventory-service",
      "http://localhost:8007",
    ),
    "http://inventory-service.larekmart-cell-a.svc.cluster.local:8007",
  );
  assert.equal(
    router.resolveServiceUrl(
      "cell-b",
      "catalog-service",
      "http://localhost:8010",
    ),
    "http://catalog-service.larekmart-cell-b.svc.cluster.local:8000",
  );
  assert.equal(
    router.resolveServiceUrl("cell-b", "order-service", "http://fallback:8001"),
    "http://order-service.larekmart-cell-b.svc.cluster.local:8000",
  );
  assert.equal(
    router.resolveServiceUrl(
      "cell-b",
      "inventory-service",
      "http://fallback:8007",
    ),
    "http://inventory-service.larekmart-cell-b.svc.cluster.local:8007",
  );
  assert.equal(
    router.resolveServiceUrl(
      "missing-cell",
      "order-service",
      "http://fallback:8001",
    ),
    "http://fallback:8001",
  );

  const upstream = router.resolveUpstream(
    { warehouseId: "wh-1" },
    "inventory-service",
    "http://fallback:8007",
  );
  assert.equal(upstream.cellId, "cell-b");
  assert.equal(upstream.reason, "warehouse");
  assert.equal(
    upstream.url,
    "http://inventory-service.larekmart-cell-b.svc.cluster.local:8007",
  );

  // 5. Table validation rejects malformed configuration
  assert.throws(() => parseCellRoutingTableJson("{not-json"), /not valid JSON/);
  assert.throws(
    () =>
      parseCellRoutingTable({
        cells: [
          { id: "a", status: "active", weight: 1 },
          { id: "a", status: "active", weight: 1 },
        ],
      }),
    /duplicate cell id/,
  );
  assert.throws(
    () =>
      parseCellRoutingTable({
        cells: [{ id: "a", status: "active", weight: 1 }],
        assignments: { users: { u1: "unknown" } },
      }),
    /unknown cell/,
  );
  assert.throws(
    () =>
      parseCellRoutingTable({
        cells: [{ id: "a", status: "active", weight: 0 }],
      }),
    /weight must be a positive number/,
  );
  assert.throws(() => parseCellRoutingTable({ cells: [] }), /non-empty array/);

  // 6. Input extraction uses verified identity, query/path hints, and ignores spoofed headers
  const input = extractCellRoutingInput({
    authUserId: "usr_verified",
    url: "/api/v1/warehouses/wh-9/orders?sellerId=sel-7",
    query: {},
    headers: {
      "x-guest-token": "guest-abc",
      "x-session-id": "sess-xyz",
      "x-seller-id": "spoofed-seller",
      "x-warehouse-id": "spoofed-warehouse",
    },
  });
  assert.equal(input.authUserId, "usr_verified");
  assert.equal(input.warehouseId, "wh-9");
  assert.equal(input.sellerId, "sel-7");
  assert.equal(input.guestToken, "guest-abc");
  assert.equal(input.sessionId, "sess-xyz");
  assert.equal(
    (input as unknown as Record<string, unknown>).headers,
    undefined,
  );

  // 7. Deterministic capacity-aware placement with pins and weighted targets
  const cells = [
    { id: "cell-a", status: "active" as const, weight: 3 },
    { id: "cell-b", status: "active" as const, weight: 1 },
    { id: "cell-c", status: "disabled" as const, weight: 1 },
  ];
  const entities = Array.from({ length: 100 }, (_, i) => ({
    kind: "seller" as const,
    key: `seller-${String(i).padStart(3, "0")}`,
  }));
  const first = placeEntities(cells, entities);
  const second = placeEntities(cells, entities);
  assert.deepEqual(first, second, "Placement must be deterministic");
  assert.equal(first.counts["cell-a"], 75);
  assert.equal(first.counts["cell-b"], 25);
  assert.equal(first.counts["cell-c"], undefined);

  const pinnedResult = placeEntities(cells, [
    ...entities,
    { kind: "warehouse", key: "wh-pinned", pinnedCell: "cell-b" },
  ]);
  assert.equal(pinnedResult.assignments.warehouse["wh-pinned"], "cell-b");
  assert.equal(pinnedResult.counts["cell-b"], 25);

  const rebalanced = placeEntities(cells, entities, {
    seller: first.assignments.seller,
  });
  assert.equal(rebalanced.moves.length, 0);

  // 8. Placement reconciliation detects moves, missing assignments and orphans
  const table = buildTable();
  const reconciled = applyPlacementReconciliation(table, [
    { kind: "warehouse", key: "wh-1" },
    { kind: "user", key: "usr-1" },
    { kind: "seller", key: "new-seller" },
  ]);
  const reasons = reconciled.changes.map((c) => c.reason);
  assert.ok(
    reasons.includes("missing-assignment"),
    "Expected missing seller assignment",
  );
  assert.ok(
    reasons.includes("remove-orphan"),
    "Expected orphan assignment removal",
  );
  assert.ok(
    reconciled.table.assignments?.sellers?.["new-seller"],
    "New seller should receive a placement",
  );
  assert.deepEqual(
    Object.keys(table.assignments?.sellers ?? {}),
    ["sel-1"],
    "Input routing table must not be mutated",
  );
  assert.notEqual(reconciled.table.assignments, table.assignments);

  // 9. Cross-cell ledger conservation and idempotency
  const operations: CrossCellOperation[] = [
    {
      workflowId: "wf-1",
      entityKey: "sku-1",
      sourceCell: "cell-a",
      targetCell: "cell-b",
      kind: "inventory-transfer",
      quantity: -10,
      amountMinor: 0,
      idempotencyKey: "op-1",
      status: "applied",
    },
    {
      workflowId: "wf-1",
      entityKey: "sku-1",
      sourceCell: "cell-b",
      targetCell: "cell-a",
      kind: "inventory-transfer",
      quantity: 10,
      amountMinor: 0,
      idempotencyKey: "op-2",
      status: "applied",
    },
    {
      workflowId: "wf-1",
      entityKey: "sku-1",
      sourceCell: "cell-a",
      targetCell: "cell-b",
      kind: "inventory-transfer",
      quantity: -10,
      amountMinor: 0,
      idempotencyKey: "op-1",
      status: "applied",
    },
    {
      workflowId: "wf-2",
      entityKey: "order-1",
      sourceCell: "cell-a",
      targetCell: "cell-b",
      kind: "financial-settlement",
      quantity: 0,
      amountMinor: -500,
      idempotencyKey: "fin-1",
      status: "applied",
    },
    {
      workflowId: "wf-2",
      entityKey: "order-1",
      sourceCell: "cell-b",
      targetCell: "cell-a",
      kind: "financial-settlement",
      quantity: 0,
      amountMinor: 500,
      idempotencyKey: "fin-2",
      status: "applied",
    },
  ];
  const result = reconcileCrossCellOperations(operations);
  assert.equal(result.conserved, true, JSON.stringify(result.discrepancies));
  assert.equal(result.ignoredDuplicates, 1);
  assert.equal(result.appliedCount, 4);

  const broken = reconcileCrossCellOperations([
    operations[0]!,
    { ...operations[3]! },
  ]);
  assert.equal(broken.conserved, false);
  assert.ok(
    broken.discrepancies.some((d) => d.type === "quantity-not-conserved"),
  );
  assert.ok(
    broken.discrepancies.some((d) => d.type === "amount-not-conserved"),
  );

  const conflicting = reconcileCrossCellOperations([
    operations[0]!,
    { ...operations[0]!, quantity: -5, idempotencyKey: "op-1" },
  ]);
  assert.ok(
    conflicting.discrepancies.some((d) => d.type === "conflicting-duplicate"),
  );

  const selfTransfer = reconcileCrossCellOperations([
    {
      ...operations[0]!,
      workflowId: "wf-self",
      sourceCell: "cell-a",
      targetCell: "cell-a",
      idempotencyKey: "op-self",
    },
  ]);
  assert.ok(selfTransfer.discrepancies.some((d) => d.type === "self-transfer"));

  console.log(
    "✔ [UNIT] Cell Routing, Placement & Reconciliation tests passed",
  );
}
