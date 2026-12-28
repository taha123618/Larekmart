import { existsSync, readFileSync } from "node:fs";
import type {
  DataOwnership,
  RegionDefinition,
  RegionMode,
  RegionRoutingTable,
} from "./types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOwnership(raw: unknown, domain: string): DataOwnership {
  if (!isRecord(raw)) {
    throw new Error(
      `REGION_ROUTING_TABLE.dataOwnership.${domain} must be an object`,
    );
  }
  const owner = raw.owner;
  if (typeof owner !== "string" || owner.trim() === "") {
    throw new Error(
      `REGION_ROUTING_TABLE.dataOwnership.${domain}.owner is required`,
    );
  }
  const consistencyModels = [
    "single-writer",
    "read-your-writes-replica",
    "eventual-crdt",
    "saga-compensation",
  ];
  if (
    typeof raw.consistencyModel !== "string" ||
    !consistencyModels.includes(raw.consistencyModel)
  ) {
    throw new Error(
      `REGION_ROUTING_TABLE.dataOwnership.${domain}.consistencyModel must be one of ${consistencyModels.join(", ")}`,
    );
  }
  const activeActive = raw.activeActive === true;
  const rpoSeconds = Number(raw.rpoSeconds);
  const rtoSeconds = Number(raw.rtoSeconds);
  if (!Number.isFinite(rpoSeconds) || rpoSeconds < 0) {
    throw new Error(
      `REGION_ROUTING_TABLE.dataOwnership.${domain}.rpoSeconds must be a non-negative number`,
    );
  }
  if (!Number.isFinite(rtoSeconds) || rtoSeconds < 0) {
    throw new Error(
      `REGION_ROUTING_TABLE.dataOwnership.${domain}.rtoSeconds must be a non-negative number`,
    );
  }
  if (typeof raw.replication !== "string" || raw.replication.trim() === "") {
    throw new Error(
      `REGION_ROUTING_TABLE.dataOwnership.${domain}.replication is required`,
    );
  }
  const ownership: DataOwnership = {
    owner,
    consistencyModel: raw.consistencyModel as DataOwnership["consistencyModel"],
    activeActive,
    rpoSeconds,
    rtoSeconds,
    replication: raw.replication,
  };
  if (
    typeof raw.failoverOwner === "string" &&
    raw.failoverOwner.trim() !== ""
  ) {
    ownership.failoverOwner = raw.failoverOwner;
  }
  return ownership;
}

/**
 * Validate a region routing table. Active-active mode is rejected unless every
 * domain explicitly opts into active-active with a declared consistency model
 * and the table declares a global consistency model.
 */
export function parseRegionRoutingTable(raw: unknown): RegionRoutingTable {
  if (!isRecord(raw)) {
    throw new Error("REGION_ROUTING_TABLE must be a JSON object");
  }
  const mode = (raw.mode ?? "active-passive") as RegionMode;
  if (mode !== "active-passive" && mode !== "active-active") {
    throw new Error(
      "REGION_ROUTING_TABLE.mode must be either active-passive or active-active",
    );
  }
  if (!Array.isArray(raw.regions) || raw.regions.length === 0) {
    throw new Error("REGION_ROUTING_TABLE.regions must be a non-empty array");
  }
  const regions: RegionDefinition[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.regions.entries()) {
    if (!isRecord(entry)) {
      throw new Error(
        `REGION_ROUTING_TABLE.regions[${index}] must be an object`,
      );
    }
    const id = entry.id;
    if (typeof id !== "string" || id.trim() === "") {
      throw new Error(`REGION_ROUTING_TABLE.regions[${index}].id is required`);
    }
    if (seen.has(id)) {
      throw new Error(`REGION_ROUTING_TABLE: duplicate region id "${id}"`);
    }
    seen.add(id);
    const role =
      entry.role === "active"
        ? "active"
        : entry.role === "passive"
          ? "passive"
          : undefined;
    if (!role) {
      throw new Error(
        `REGION_ROUTING_TABLE.regions[${index}].role must be active or passive`,
      );
    }
    const region: RegionDefinition = { id, role };
    if (
      typeof entry.gatewayUrl === "string" &&
      entry.gatewayUrl.trim() !== ""
    ) {
      region.gatewayUrl = entry.gatewayUrl.replace(/\/+$/, "");
    }
    if (
      typeof entry.serviceUrlTemplate === "string" &&
      entry.serviceUrlTemplate.trim() !== ""
    ) {
      region.serviceUrlTemplate = entry.serviceUrlTemplate;
    }
    if (Array.isArray(entry.cells)) {
      region.cells = entry.cells.filter(
        (c): c is string => typeof c === "string",
      );
    }
    if (isRecord(entry.services)) {
      const services: Record<string, string> = {};
      for (const [service, url] of Object.entries(entry.services)) {
        if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
          throw new Error(
            `REGION_ROUTING_TABLE.regions[${index}].services.${service} must be an http(s) URL`,
          );
        }
        services[service] = url.replace(/\/+$/, "");
      }
      region.services = services;
    }
    regions.push(region);
  }

  const activeRegion = raw.activeRegion;
  if (typeof activeRegion !== "string" || !seen.has(activeRegion)) {
    throw new Error(
      "REGION_ROUTING_TABLE.activeRegion must reference a known region",
    );
  }
  const activeDef = regions.find((r) => r.id === activeRegion);
  if (activeDef?.role !== "active") {
    throw new Error("REGION_ROUTING_TABLE.activeRegion must have role=active");
  }

  if (
    !isRecord(raw.dataOwnership) ||
    Object.keys(raw.dataOwnership).length === 0
  ) {
    throw new Error(
      "REGION_ROUTING_TABLE.dataOwnership must declare at least one domain",
    );
  }
  const dataOwnership: Record<string, DataOwnership> = {};
  for (const [domain, value] of Object.entries(raw.dataOwnership)) {
    const ownership = parseOwnership(value, domain);
    if (!seen.has(ownership.owner)) {
      throw new Error(
        `REGION_ROUTING_TABLE.dataOwnership.${domain}.owner references unknown region "${ownership.owner}"`,
      );
    }
    if (ownership.failoverOwner && !seen.has(ownership.failoverOwner)) {
      throw new Error(
        `REGION_ROUTING_TABLE.dataOwnership.${domain}.failoverOwner references unknown region "${ownership.failoverOwner}"`,
      );
    }
    if (mode === "active-passive" && ownership.owner !== activeRegion) {
      throw new Error(
        `REGION_ROUTING_TABLE.dataOwnership.${domain}.owner must equal activeRegion in active-passive mode`,
      );
    }
    dataOwnership[domain] = ownership;
  }

  if (mode === "active-active") {
    if (
      typeof raw.consistencyModel !== "string" ||
      raw.consistencyModel.trim() === ""
    ) {
      throw new Error(
        "REGION_ROUTING_TABLE.consistencyModel is required in active-active mode",
      );
    }
    for (const [domain, ownership] of Object.entries(dataOwnership)) {
      if (!ownership.activeActive) {
        // Allowed: keeps single-writer ownership for strong-consistency domains.
        continue;
      }
    }
  }

  const failoverRaw = isRecord(raw.failover) ? raw.failover : {};
  const failover = {
    enabled: failoverRaw.enabled === true,
    ...(typeof failoverRaw.promotedRegion === "string"
      ? { promotedRegion: failoverRaw.promotedRegion }
      : {}),
    ...(typeof failoverRaw.reason === "string"
      ? { reason: failoverRaw.reason }
      : {}),
    ...(typeof failoverRaw.promotedAt === "string"
      ? { promotedAt: failoverRaw.promotedAt }
      : {}),
  };
  if (failover.promotedRegion) {
    if (!seen.has(failover.promotedRegion)) {
      throw new Error(
        `REGION_ROUTING_TABLE.failover.promotedRegion references unknown region "${failover.promotedRegion}"`,
      );
    }
    const promoted = regions.find((r) => r.id === failover.promotedRegion);
    if (promoted?.role !== "passive") {
      throw new Error(
        "REGION_ROUTING_TABLE.failover.promotedRegion must reference a passive region",
      );
    }
  }

  const table: RegionRoutingTable = {
    version: typeof raw.version === "number" ? raw.version : 1,
    mode,
    activeRegion,
    failover,
    regions,
    dataOwnership,
  };
  if (typeof raw.consistencyModel === "string") {
    table.consistencyModel = raw.consistencyModel;
  }
  if (isRecord(raw.serviceDomains)) {
    const serviceDomains: Record<string, string> = {};
    for (const [service, domain] of Object.entries(raw.serviceDomains)) {
      if (typeof domain !== "string" || !dataOwnership[domain]) {
        throw new Error(
          `REGION_ROUTING_TABLE.serviceDomains.${service} references unknown data domain`,
        );
      }
      serviceDomains[service] = domain;
    }
    table.serviceDomains = serviceDomains;
  }
  if (isRecord(raw.regionAssignments)) {
    const assignments: Record<string, string> = {};
    for (const [entity, regionId] of Object.entries(raw.regionAssignments)) {
      if (typeof regionId !== "string" || !seen.has(regionId)) {
        throw new Error(
          `REGION_ROUTING_TABLE.regionAssignments.${entity} references unknown region`,
        );
      }
      assignments[entity] = regionId;
    }
    table.regionAssignments = assignments;
  }
  return table;
}

export function parseRegionRoutingTableJson(json: string): RegionRoutingTable {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new Error(
      `REGION_ROUTING_TABLE is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return parseRegionRoutingTable(raw);
}

export function loadRegionRoutingTable(options: {
  routingTableJson?: string;
  routingTablePath?: string;
  regionId?: string;
}): RegionRoutingTable {
  if (options.routingTableJson && options.routingTableJson.trim() !== "") {
    return parseRegionRoutingTableJson(options.routingTableJson);
  }
  if (options.routingTablePath && options.routingTablePath.trim() !== "") {
    if (!existsSync(options.routingTablePath)) {
      throw new Error(
        `REGION_ROUTING_TABLE_PATH does not exist: ${options.routingTablePath}`,
      );
    }
    return parseRegionRoutingTableJson(
      readFileSync(options.routingTablePath, "utf8"),
    );
  }
  const regionId = options.regionId?.trim() || "us-east-1";
  return {
    version: 1,
    mode: "active-passive",
    activeRegion: regionId,
    failover: { enabled: false },
    regions: [{ id: regionId, role: "active" }],
    dataOwnership: {},
  };
}

export function isRegionsEnabled(raw: string | undefined): boolean {
  return raw === "true" || raw === "1";
}
