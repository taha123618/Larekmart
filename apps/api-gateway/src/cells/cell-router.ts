import { GATEWAY_HEADERS } from "@repo/types";
import type {
  CellAssignments,
  CellDefinition,
  CellResolution,
  CellRoutingInput,
  CellRoutingTable,
  UpstreamResolution,
} from "./types.js";
import { pickWeightedCell } from "./placement.js";

function firstHeader(
  headers: Record<string, unknown> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    const first = value[0];
    return typeof first === "string" && first.trim() !== "" ? first : undefined;
  }
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function queryValue(
  query: Record<string, unknown> | undefined,
  keys: string[],
): string | undefined {
  if (!query) return undefined;
  for (const key of keys) {
    const value = query[key];
    if (typeof value === "string" && value.trim() !== "") return value;
    if (Array.isArray(value)) {
      const first = value.find((v) => typeof v === "string" && v.trim() !== "");
      if (typeof first === "string") return first;
    }
  }
  return undefined;
}

function pathEntity(
  url: string | undefined,
  segment: string,
): string | undefined {
  if (!url) return undefined;
  const match = new RegExp(`/${segment}s?/([^/?#]+)`, "i").exec(url);
  const value = match?.[1];
  return value ? decodeURIComponent(value) : undefined;
}

export interface RequestLike {
  authUserId?: string;
  ip?: string;
  url?: string;
  headers?: Record<string, unknown>;
  query?: Record<string, unknown>;
}

/**
 * Derive cell-routing inputs from a verified gateway request. Only the verified
 * auth user id is trusted as identity; query/path entity ids are shard hints
 * and never used for authorization.
 */
export function extractCellRoutingInput(
  request: RequestLike,
): CellRoutingInput {
  const headers = request.headers;
  const query = request.query as Record<string, unknown> | undefined;
  const url = request.url ?? "";

  const queryPart = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
  const urlQuery: Record<string, unknown> = {};
  if (queryPart) {
    for (const pair of queryPart.split("&")) {
      const [rawKey, rawValue = ""] = pair.split("=");
      if (!rawKey) continue;
      try {
        urlQuery[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue);
      } catch {
        urlQuery[rawKey] = rawValue;
      }
    }
  }
  const mergedQuery: Record<string, unknown> = {
    ...urlQuery,
    ...(query ?? {}),
  };

  const guestToken = firstHeader(headers, GATEWAY_HEADERS.GUEST_TOKEN);
  const sessionId = firstHeader(headers, GATEWAY_HEADERS.CLIENT_SESSION_ID);

  const warehouseId =
    queryValue(mergedQuery, ["warehouseId", "warehouse_id", "warehouse"]) ??
    pathEntity(url, "warehouse");
  const sellerId =
    queryValue(mergedQuery, ["sellerId", "seller_id", "seller"]) ??
    pathEntity(url, "seller");
  const vendorId =
    queryValue(mergedQuery, ["vendorId", "vendor_id", "vendor"]) ??
    pathEntity(url, "vendor");
  const tenantId =
    queryValue(mergedQuery, ["tenantId", "tenant_id", "tenant"]) ??
    pathEntity(url, "tenant");

  const input: CellRoutingInput = {
    path: url.split("?")[0] ?? url,
    query: mergedQuery,
  };
  if (request.authUserId) input.authUserId = request.authUserId;
  if (request.ip) input.clientIp = request.ip;
  if (warehouseId) input.warehouseId = warehouseId;
  if (sellerId) input.sellerId = sellerId;
  if (vendorId) input.vendorId = vendorId;
  if (tenantId) input.tenantId = tenantId;
  if (guestToken) input.guestToken = guestToken;
  if (sessionId) input.sessionId = sessionId;
  return input;
}

export class CellRouter {
  private readonly table: CellRoutingTable;
  private readonly byId: Map<string, CellDefinition>;

  constructor(table: CellRoutingTable) {
    this.table = table;
    this.byId = new Map(table.cells.map((cell) => [cell.id, cell]));
  }

  getTable(): CellRoutingTable {
    return this.table;
  }

  getCells(): CellDefinition[] {
    return [...this.table.cells];
  }

  private activeCells(region?: string): CellDefinition[] {
    const active = this.table.cells
      .filter((cell) => cell.status === "active")
      .sort((a, b) => a.id.localeCompare(b.id));
    if (!region) return active;
    const regional = active.filter((cell) => cell.region === region);
    return regional.length > 0 ? regional : active;
  }

  private lookupAssignment(
    map: Record<string, string> | undefined,
    key: string | undefined,
    reason: CellResolution["reason"],
    entityKind: string,
  ): CellResolution | undefined {
    if (!map || !key) return undefined;
    const cellId = map[key];
    if (!cellId) return undefined;
    const cell = this.byId.get(cellId);
    if (!cell || cell.status !== "active") return undefined;
    return {
      cellId,
      reason,
      assignmentKey: `${entityKind}:${key}`,
      ...(cell.region ? { region: cell.region } : {}),
    };
  }

  private assignmentsFor(
    kind: keyof CellAssignments,
  ): Record<string, string> | undefined {
    return this.table.assignments?.[kind];
  }

  /**
   * Resolve the owning cell for a request.
   *
   * Precedence: warehouse > seller > vendor > tenant > user > guest > session,
   * then deterministic weighted hashing over active cells (sticky per identity).
   */
  resolveCell(input: CellRoutingInput, region?: string): CellResolution | null {
    const active = this.activeCells(region);
    const allowed = new Set(active.map((cell) => cell.id));
    const accept = (
      res: CellResolution | undefined,
    ): CellResolution | undefined => {
      if (!res) return undefined;
      if (region && active.length > 0 && !allowed.has(res.cellId))
        return undefined;
      return res;
    };

    const explicit: Array<
      [keyof CellAssignments, string | undefined, CellResolution["reason"]]
    > = [
      ["warehouses", input.warehouseId, "warehouse"],
      ["sellers", input.sellerId, "seller"],
      ["vendors", input.vendorId, "vendor"],
      ["tenants", input.tenantId, "tenant"],
      ["users", input.authUserId, "user"],
      ["guests", input.guestToken, "guest"],
      ["sessions", input.sessionId, "session"],
    ];

    for (const [kind, key, reason] of explicit) {
      const resolved = accept(
        this.lookupAssignment(this.assignmentsFor(kind), key, reason, kind),
      );
      if (resolved) return resolved;
    }

    if (active.length === 0) {
      if (this.table.defaultCell) {
        const cell = this.byId.get(this.table.defaultCell);
        return {
          cellId: this.table.defaultCell,
          reason: "default",
          ...(cell?.region ? { region: cell.region } : {}),
        };
      }
      return null;
    }

    const identityKey =
      input.authUserId ||
      input.sessionId ||
      input.guestToken ||
      input.warehouseId ||
      input.sellerId ||
      input.tenantId ||
      input.vendorId ||
      input.clientIp ||
      "anonymous";
    const chosen = pickWeightedCell(`route:${identityKey}`, active);
    if (!chosen) return null;
    return {
      cellId: chosen.id,
      reason: "hash",
      assignmentKey: `route:${identityKey}`,
      ...(chosen.region ? { region: chosen.region } : {}),
    };
  }

  resolveServiceUrl(
    cellId: string,
    serviceName: string,
    fallbackBase: string,
  ): string {
    const cell = this.byId.get(cellId);
    if (!cell) return fallbackBase;
    const explicit = cell.services?.[serviceName];
    if (explicit) return explicit;
    if (cell.serviceUrlTemplate) {
      let templated = cell.serviceUrlTemplate
        .replace(/\{service\}/g, serviceName)
        .replace(/\{cell\}/g, cell.id);
      const port = cell.servicePorts?.[serviceName] ?? cell.defaultServicePort;
      if (port) {
        templated = templated.replace(/\{port\}/g, port);
      }
      if (/^https?:\/\//i.test(templated) && !templated.includes("{")) {
        return templated.replace(/\/+$/, "");
      }
    }
    return fallbackBase;
  }

  resolveUpstream(
    input: CellRoutingInput,
    serviceName: string,
    fallbackBase: string,
    region?: string,
  ): UpstreamResolution {
    const resolution = this.resolveCell(input, region);
    if (!resolution) {
      return { url: fallbackBase, cellId: "", reason: "default" };
    }
    return {
      url: this.resolveServiceUrl(resolution.cellId, serviceName, fallbackBase),
      cellId: resolution.cellId,
      reason: resolution.reason,
    };
  }
}
