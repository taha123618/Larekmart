import { placeEntities } from "./placement.js";
import type {
  CellRoutingTable,
  PlacementAssignments,
  PlacementEntity,
  PlacementEntityKind,
} from "./types.js";
import { PLACEMENT_KINDS } from "./placement.js";

export interface PlacementChange {
  kind: PlacementEntityKind;
  key: string;
  from?: string;
  to: string;
  reason: "missing-assignment" | "move" | "remove-orphan";
}

export interface PlacementReconciliation {
  changes: PlacementChange[];
  unchangedCount: number;
  assignments: PlacementAssignments;
  counts: Record<string, number>;
}

const ASSIGNMENT_FIELD: Record<
  PlacementEntityKind,
  keyof NonNullable<CellRoutingTable["assignments"]>
> = {
  warehouse: "warehouses",
  seller: "sellers",
  vendor: "vendors",
  tenant: "tenants",
  user: "users",
};

/**
 * Recompute desired entity placement and diff it against the routing table's
 * current assignments. Emits moves for entities whose cell changed and removals
 * for assignments that no longer correspond to a live entity.
 */
export function reconcilePlacements(
  table: CellRoutingTable,
  entities: PlacementEntity[],
): PlacementReconciliation {
  const current = table.assignments ?? {};
  const currentByKind: Partial<
    Record<PlacementEntityKind, Record<string, string>>
  > = {};
  for (const kind of PLACEMENT_KINDS) {
    const existing = current[ASSIGNMENT_FIELD[kind]];
    if (existing) currentByKind[kind] = existing;
  }
  const placement = placeEntities(table.cells, entities, currentByKind);
  const changes: PlacementChange[] = [];
  let unchangedCount = 0;

  for (const kind of PLACEMENT_KINDS) {
    const desired = placement.assignments[kind];
    const existing = current[ASSIGNMENT_FIELD[kind]] ?? {};
    const desiredKeys = new Set(Object.keys(desired));

    for (const [key, to] of Object.entries(desired)) {
      const from = existing[key];
      if (!from) {
        changes.push({ kind, key, to, reason: "missing-assignment" });
      } else if (from !== to) {
        changes.push({ kind, key, from, to, reason: "move" });
      } else {
        unchangedCount += 1;
      }
    }

    for (const key of Object.keys(existing)) {
      if (!desiredKeys.has(key)) {
        changes.push({
          kind,
          key,
          from: existing[key],
          to: "",
          reason: "remove-orphan",
        });
      }
    }
  }

  return {
    changes,
    unchangedCount,
    assignments: placement.assignments,
    counts: placement.counts,
  };
}

/**
 * Produce a new routing table with reconciled assignments applied. Input table
 * is not mutated.
 */
export function applyPlacementReconciliation(
  table: CellRoutingTable,
  entities: PlacementEntity[],
): { table: CellRoutingTable; changes: PlacementChange[] } {
  const result = reconcilePlacements(table, entities);
  const assignments = {
    warehouses: { ...result.assignments.warehouse },
    sellers: { ...result.assignments.seller },
    vendors: { ...result.assignments.vendor },
    tenants: { ...result.assignments.tenant },
    users: { ...result.assignments.user },
  };
  return {
    table: { ...table, assignments },
    changes: result.changes,
  };
}

export type CrossCellOperationKind =
  | "inventory-transfer"
  | "financial-settlement"
  | "order-handoff";

export interface CrossCellOperation {
  workflowId: string;
  entityKey: string;
  sourceCell: string;
  targetCell: string;
  kind: CrossCellOperationKind;
  /** Signed quantity moved out of source into target (positive = source→target). */
  quantity: number;
  /** Signed minor-unit amount moved out of source into target. */
  amountMinor: number;
  idempotencyKey: string;
  status: "applied" | "pending" | "failed";
}

export interface ReconciliationDiscrepancy {
  type:
    | "self-transfer"
    | "conflicting-duplicate"
    | "quantity-not-conserved"
    | "amount-not-conserved";
  workflowId?: string;
  entityKey?: string;
  cellId?: string;
  detail: string;
}

export interface CrossCellReconciliationResult {
  conserved: boolean;
  discrepancies: ReconciliationDiscrepancy[];
  appliedCount: number;
  ignoredDuplicates: number;
  pendingCount: number;
  failedCount: number;
}

function operationFingerprint(op: CrossCellOperation): string {
  return [
    op.workflowId,
    op.entityKey,
    op.sourceCell,
    op.targetCell,
    op.kind,
    String(op.quantity),
    String(op.amountMinor),
  ].join("|");
}

/**
 * Reconcile cross-cell workflow operations for conservation of inventory
 * quantity and financial amounts, with idempotent duplicate handling.
 *
 * For each workflow entity, applied transfers of the same kind must sum to zero
 * across the cells involved. Duplicate idempotency keys with identical payloads
 * are ignored; conflicting payloads are reported as discrepancies.
 */
export function reconcileCrossCellOperations(
  operations: CrossCellOperation[],
): CrossCellReconciliationResult {
  const discrepancies: ReconciliationDiscrepancy[] = [];
  const seen = new Map<string, string>();
  const effective: CrossCellOperation[] = [];
  let ignoredDuplicates = 0;
  let pendingCount = 0;
  let failedCount = 0;

  for (const op of operations) {
    const fingerprint = operationFingerprint(op);
    const previous = seen.get(op.idempotencyKey);
    if (previous !== undefined) {
      if (previous !== fingerprint) {
        discrepancies.push({
          type: "conflicting-duplicate",
          workflowId: op.workflowId,
          entityKey: op.entityKey,
          detail: `idempotency key ${op.idempotencyKey} reused with different payload`,
        });
      } else {
        ignoredDuplicates += 1;
      }
      continue;
    }
    seen.set(op.idempotencyKey, fingerprint);

    if (op.sourceCell === op.targetCell && op.workflowId !== "") {
      discrepancies.push({
        type: "self-transfer",
        workflowId: op.workflowId,
        entityKey: op.entityKey,
        cellId: op.sourceCell,
        detail: `operation ${op.idempotencyKey} transfers to its own cell`,
      });
    }
    if (op.status === "pending") {
      pendingCount += 1;
      continue;
    }
    if (op.status === "failed") {
      failedCount += 1;
      continue;
    }
    effective.push(op);
  }

  interface Bucket {
    quantity: number;
    amountMinor: number;
    cells: Set<string>;
  }
  const buckets = new Map<string, Bucket>();
  for (const op of effective) {
    if (op.kind === "order-handoff") continue;
    const bucketKey = `${op.workflowId}::${op.entityKey}::${op.kind}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = { quantity: 0, amountMinor: 0, cells: new Set() };
      buckets.set(bucketKey, bucket);
    }
    bucket.quantity += op.quantity;
    bucket.amountMinor += op.amountMinor;
    bucket.cells.add(op.sourceCell);
    bucket.cells.add(op.targetCell);
  }

  for (const [bucketKey, bucket] of buckets) {
    const [workflowId, entityKey, kind] = bucketKey.split("::");
    if (kind === "inventory-transfer" && bucket.quantity !== 0) {
      discrepancies.push({
        type: "quantity-not-conserved",
        workflowId,
        entityKey,
        detail: `inventory quantity delta ${bucket.quantity} across cells ${[...bucket.cells].sort((a, b) => a.localeCompare(b)).join(",")}`,
      });
    }
    if (kind === "financial-settlement" && bucket.amountMinor !== 0) {
      discrepancies.push({
        type: "amount-not-conserved",
        workflowId,
        entityKey,
        detail: `financial amount delta ${bucket.amountMinor} across cells ${[...bucket.cells].sort((a, b) => a.localeCompare(b)).join(",")}`,
      });
    }
  }

  return {
    conserved: discrepancies.length === 0,
    discrepancies,
    appliedCount: effective.length,
    ignoredDuplicates,
    pendingCount,
    failedCount,
  };
}
