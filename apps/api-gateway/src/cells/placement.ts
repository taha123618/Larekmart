import { createHash } from "node:crypto";
import type {
  CellDefinition,
  PlacementAssignments,
  PlacementEntity,
  PlacementEntityKind,
  PlacementMove,
  PlacementResult,
} from "./types.js";

export const PLACEMENT_KINDS: PlacementEntityKind[] = [
  "warehouse",
  "seller",
  "vendor",
  "tenant",
  "user",
];

/** Deterministic hash in the open interval (0, 1) derived from SHA-256. */
export function hashToUnitInterval(key: string): number {
  const digest = createHash("sha256").update(key).digest();
  const value = digest.readUInt32BE(0) / 0xffffffff;
  // Avoid exact 0/1 boundaries for log-based weighted rendezvous scoring.
  return Math.min(1 - Number.EPSILON, Math.max(Number.EPSILON, value));
}

function rendezvousScore(key: string, cellId: string, weight: number): number {
  const unit = hashToUnitInterval(`${key}::${cellId}`);
  return -weight / Math.log(unit);
}

export function pickWeightedCell(
  key: string,
  cells: CellDefinition[],
): CellDefinition | undefined {
  let best: CellDefinition | undefined;
  let bestScore = -Infinity;
  for (const cell of cells) {
    const score = rendezvousScore(
      key,
      cell.id,
      cell.weight > 0 ? cell.weight : 1,
    );
    if (
      score > bestScore ||
      (score === bestScore && (!best || cell.id < best.id))
    ) {
      best = cell;
      bestScore = score;
    }
  }
  return best;
}

function emptyAssignments(): PlacementAssignments {
  return {
    warehouse: {},
    seller: {},
    vendor: {},
    tenant: {},
    user: {},
  };
}

/**
 * Compute deterministic, capacity-aware placement for entities across active
 * cells. Pinned entities stay on their cell when it is active. Remaining
 * entities are placed by weighted capacity targets with hash-ordered tie
 * breaking so repeated runs always produce the same plan.
 */
export function placeEntities(
  cells: CellDefinition[],
  entities: PlacementEntity[],
  currentAssignments?: Partial<
    Record<PlacementEntityKind, Record<string, string>>
  >,
): PlacementResult {
  const active = cells
    .filter((c) => c.status === "active" && c.weight > 0)
    .sort((a, b) => a.id.localeCompare(b.id));

  if (active.length === 0) {
    throw new Error(
      "Cannot place entities: no active cells with positive weight",
    );
  }

  const deduped = new Map<string, PlacementEntity>();
  for (const entity of entities) {
    const composite = `${entity.kind}:${entity.key}`;
    if (deduped.has(composite)) continue;
    const cellIds = new Set(active.map((c) => c.id));
    const pinned =
      entity.pinnedCell && cellIds.has(entity.pinnedCell)
        ? entity.pinnedCell
        : undefined;
    deduped.set(
      composite,
      pinned
        ? { ...entity, pinnedCell: pinned }
        : { ...entity, pinnedCell: undefined },
    );
  }

  const sortedEntities = [...deduped.values()].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    return a.key.localeCompare(b.key);
  });

  const totalWeight = active.reduce((sum, c) => sum + c.weight, 0);
  const totalEntities = sortedEntities.length;
  const capacity: Record<string, number> = {};
  const fractional: Array<{ id: string; fraction: number }> = [];
  let assignedFloor = 0;
  for (const cell of active) {
    const raw = (totalEntities * cell.weight) / totalWeight;
    const floor = Math.floor(raw);
    capacity[cell.id] = floor;
    assignedFloor += floor;
    fractional.push({ id: cell.id, fraction: raw - floor });
  }
  const remainder = totalEntities - assignedFloor;
  fractional
    .sort((a, b) =>
      b.fraction !== a.fraction
        ? b.fraction - a.fraction
        : a.id.localeCompare(b.id),
    )
    .slice(0, remainder)
    .forEach((entry) => {
      capacity[entry.id] = (capacity[entry.id] ?? 0) + 1;
    });

  const counts: Record<string, number> = {};
  for (const cell of active) counts[cell.id] = 0;
  const placements = new Map<string, string>();

  // Pinned entities claim capacity first.
  for (const entity of sortedEntities) {
    if (!entity.pinnedCell) continue;
    placements.set(`${entity.kind}:${entity.key}`, entity.pinnedCell);
    counts[entity.pinnedCell] = (counts[entity.pinnedCell] ?? 0) + 1;
  }

  const unpinned = sortedEntities
    .filter((entity) => !entity.pinnedCell)
    .sort((a, b) => {
      const ha = hashToUnitInterval(`${a.kind}:${a.key}`);
      const hb = hashToUnitInterval(`${b.kind}:${b.key}`);
      return ha !== hb ? ha - hb : a.key.localeCompare(b.key);
    });

  for (const entity of unpinned) {
    // Prefer cells still below their weighted capacity target.
    const withCapacity = active.filter(
      (cell) => (counts[cell.id] ?? 0) < (capacity[cell.id] ?? 0),
    );
    const candidates = withCapacity.length > 0 ? withCapacity : active;
    const chosen = pickWeightedCell(`${entity.kind}:${entity.key}`, candidates);
    if (!chosen) continue;
    placements.set(`${entity.kind}:${entity.key}`, chosen.id);
    counts[chosen.id] = (counts[chosen.id] ?? 0) + 1;
  }

  const assignments = emptyAssignments();
  for (const entity of sortedEntities) {
    const target = placements.get(`${entity.kind}:${entity.key}`);
    if (!target) continue;
    assignments[entity.kind][entity.key] = target;
  }

  const moves: PlacementMove[] = [];
  for (const entity of sortedEntities) {
    const to = assignments[entity.kind][entity.key];
    if (!to) continue;
    const from = currentAssignments?.[entity.kind]?.[entity.key];
    if (from && from !== to) {
      moves.push({ kind: entity.kind, key: entity.key, from, to });
    }
  }

  return { assignments, counts, moves };
}
