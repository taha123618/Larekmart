import { env } from "../config/env.js";
import { logger } from "../observability/logger.js";
import {
  isRegionsEnabled,
  loadRegionRoutingTable,
} from "./region-config.js";
import { RegionRouter } from "./region-router.js";

export * from "./types.js";
export * from "./region-config.js";
export * from "./region-router.js";
export * from "./regional-allocation.js";

let cachedRouter: RegionRouter | undefined;
let initialized = false;

export function regionsRoutingEnabled(): boolean {
  return isRegionsEnabled(env.REGIONS_ENABLED);
}

/**
 * Lazily construct the process-wide region router. Returns null when regional
 * routing is disabled so the gateway routes to static route targets.
 */
export function getRegionRouter(): RegionRouter | null {
  if (initialized) return cachedRouter ?? null;
  initialized = true;
  if (!regionsRoutingEnabled()) return null;
  const table = loadRegionRoutingTable({
    routingTableJson: env.REGION_ROUTING_TABLE,
    routingTablePath: env.REGION_ROUTING_TABLE_PATH,
    regionId: env.REGION_ID,
  });
  cachedRouter = new RegionRouter(table);
  logger.info("Regional routing enabled", {
    mode: table.mode,
    activeRegion: table.activeRegion,
    failover: table.failover,
    regions: table.regions.map((r) => r.id),
  });
  return cachedRouter;
}

export function resetRegionRouterForTests(): void {
  cachedRouter = undefined;
  initialized = false;
}
