import { env } from "../config/env.js";
import {
  isCellsEnabled,
  loadCellRoutingTable,
} from "./cell-config.js";
import { CellRouter } from "./cell-router.js";
import { logger } from "../observability/logger.js";

export * from "./types.js";
export * from "./cell-config.js";
export * from "./placement.js";
export * from "./cell-router.js";
export * from "./reconciliation.js";

let cachedRouter: CellRouter | undefined;
let initialized = false;

export function cellsRoutingEnabled(): boolean {
  return isCellsEnabled(env.CELLS_ENABLED);
}

/**
 * Lazily construct the process-wide cell router from environment config.
 * Returns null when cell routing is disabled so the gateway behaves exactly as
 * a single-region deployment.
 */
export function getCellRouter(): CellRouter | null {
  if (initialized) return cachedRouter ?? null;
  initialized = true;
  if (!cellsRoutingEnabled()) {
    return null;
  }
  const table = loadCellRoutingTable({
    routingTableJson: env.CELL_ROUTING_TABLE,
    routingTablePath: env.CELL_ROUTING_TABLE_PATH,
    cellId: env.CELL_ID,
    region: env.REGION_ID,
  });
  cachedRouter = new CellRouter(table);
  logger.info("Cell routing enabled", {
    cells: table.cells.map((c) => c.id),
    defaultCell: table.defaultCell,
  });
  return cachedRouter;
}

export function resetCellRouterForTests(): void {
  cachedRouter = undefined;
  initialized = false;
}
