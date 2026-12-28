import { existsSync, readFileSync } from "node:fs";
import type {
  CellAssignments,
  CellDefinition,
  CellRoutingTable,
  CellStatus,
} from "./types.js";

const CELL_STATUSES: CellStatus[] = ["active", "draining", "disabled"];
const ASSIGNMENT_KEYS: Array<keyof CellAssignments> = [
  "warehouses",
  "sellers",
  "vendors",
  "tenants",
  "users",
  "guests",
  "sessions",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAssignmentMap(
  raw: unknown,
  label: string,
  cellIds: Set<string>,
): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    throw new Error(
      `CELL_ROUTING_TABLE: assignments.${label} must be an object`,
    );
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new Error(
        `CELL_ROUTING_TABLE: assignments.${label}.${key} must be a cell id string`,
      );
    }
    if (!cellIds.has(value)) {
      throw new Error(
        `CELL_ROUTING_TABLE: assignments.${label}.${key} references unknown cell "${value}"`,
      );
    }
    out[key] = value;
  }
  return out;
}

/**
 * Validate and normalize a cell routing table loaded from configuration.
 * Throws on malformed input so misconfiguration fails fast at startup.
 */
export function parseCellRoutingTable(raw: unknown): CellRoutingTable {
  if (!isRecord(raw)) {
    throw new Error("CELL_ROUTING_TABLE must be a JSON object");
  }
  if (!Array.isArray(raw.cells) || raw.cells.length === 0) {
    throw new Error("CELL_ROUTING_TABLE.cells must be a non-empty array");
  }

  const cells: CellDefinition[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.cells.entries()) {
    if (!isRecord(entry)) {
      throw new Error(`CELL_ROUTING_TABLE.cells[${index}] must be an object`);
    }
    const id = entry.id;
    if (typeof id !== "string" || id.trim() === "") {
      throw new Error(`CELL_ROUTING_TABLE.cells[${index}].id must be a string`);
    }
    if (seen.has(id)) {
      throw new Error(`CELL_ROUTING_TABLE: duplicate cell id "${id}"`);
    }
    seen.add(id);

    const status =
      entry.status === undefined ? "active" : (entry.status as CellStatus);
    if (!CELL_STATUSES.includes(status)) {
      throw new Error(
        `CELL_ROUTING_TABLE.cells[${index}].status must be one of ${CELL_STATUSES.join(", ")}`,
      );
    }

    const weight = entry.weight === undefined ? 1 : Number(entry.weight);
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new Error(
        `CELL_ROUTING_TABLE.cells[${index}].weight must be a positive number`,
      );
    }

    if (entry.services !== undefined && !isRecord(entry.services)) {
      throw new Error(
        `CELL_ROUTING_TABLE.cells[${index}].services must be an object`,
      );
    }
    const services: Record<string, string> = {};
    if (isRecord(entry.services)) {
      for (const [service, url] of Object.entries(entry.services)) {
        if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
          throw new Error(
            `CELL_ROUTING_TABLE.cells[${index}].services.${service} must be an http(s) URL`,
          );
        }
        services[service] = url.replace(/\/+$/, "");
      }
    }

    const cell: CellDefinition = {
      id,
      status,
      weight,
      services,
    };
    if (entry.servicePorts !== undefined) {
      if (!isRecord(entry.servicePorts)) {
        throw new Error(
          `CELL_ROUTING_TABLE.cells[${index}].servicePorts must be an object`,
        );
      }
      const servicePorts: Record<string, string> = {};
      for (const [service, port] of Object.entries(entry.servicePorts)) {
        const numeric = Number(port);
        if (!Number.isInteger(numeric) || numeric < 1 || numeric > 65535) {
          throw new Error(
            `CELL_ROUTING_TABLE.cells[${index}].servicePorts.${service} must be a valid port`,
          );
        }
        servicePorts[service] = String(numeric);
      }
      cell.servicePorts = servicePorts;
    }
    if (entry.defaultServicePort !== undefined) {
      const numeric = Number(entry.defaultServicePort);
      if (!Number.isInteger(numeric) || numeric < 1 || numeric > 65535) {
        throw new Error(
          `CELL_ROUTING_TABLE.cells[${index}].defaultServicePort must be a valid port`,
        );
      }
      cell.defaultServicePort = String(numeric);
    }
    if (typeof entry.region === "string" && entry.region.trim() !== "") {
      cell.region = entry.region;
    }
    if (
      typeof entry.gatewayUrl === "string" &&
      entry.gatewayUrl.trim() !== ""
    ) {
      cell.gatewayUrl = entry.gatewayUrl.replace(/\/+$/, "");
    }
    if (
      typeof entry.serviceUrlTemplate === "string" &&
      entry.serviceUrlTemplate.trim() !== ""
    ) {
      cell.serviceUrlTemplate = entry.serviceUrlTemplate;
    }
    cells.push(cell);
  }

  const table: CellRoutingTable = { version: 1, cells };

  if (raw.version !== undefined) {
    const version = Number(raw.version);
    if (!Number.isInteger(version) || version < 1) {
      throw new Error("CELL_ROUTING_TABLE.version must be a positive integer");
    }
    table.version = version;
  }

  if (raw.defaultCell !== undefined) {
    if (typeof raw.defaultCell !== "string" || !seen.has(raw.defaultCell)) {
      throw new Error(
        `CELL_ROUTING_TABLE.defaultCell must reference a known cell`,
      );
    }
    table.defaultCell = raw.defaultCell;
  }

  if (raw.assignments !== undefined) {
    if (!isRecord(raw.assignments)) {
      throw new Error("CELL_ROUTING_TABLE.assignments must be an object");
    }
    const assignments: CellAssignments = {};
    for (const key of ASSIGNMENT_KEYS) {
      const parsed = parseAssignmentMap(raw.assignments[key], key, seen);
      if (parsed) assignments[key] = parsed;
    }
    table.assignments = assignments;
  }

  return table;
}

export function parseCellRoutingTableJson(json: string): CellRoutingTable {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new Error(
      `CELL_ROUTING_TABLE is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return parseCellRoutingTable(raw);
}

export function loadCellRoutingTable(options: {
  routingTableJson?: string;
  routingTablePath?: string;
  cellId?: string;
  region?: string;
}): CellRoutingTable {
  if (options.routingTableJson && options.routingTableJson.trim() !== "") {
    return parseCellRoutingTableJson(options.routingTableJson);
  }
  if (options.routingTablePath && options.routingTablePath.trim() !== "") {
    if (!existsSync(options.routingTablePath)) {
      throw new Error(
        `CELL_ROUTING_TABLE_PATH does not exist: ${options.routingTablePath}`,
      );
    }
    return parseCellRoutingTableJson(
      readFileSync(options.routingTablePath, "utf8"),
    );
  }
  // Single-cell deployment fallback: all traffic resolves to the local cell.
  const cellId = options.cellId?.trim() || "cell-a";
  return {
    version: 1,
    defaultCell: cellId,
    cells: [
      {
        id: cellId,
        status: "active",
        weight: 1,
        ...(options.region ? { region: options.region } : {}),
      },
    ],
  };
}

export function isCellsEnabled(raw: string | undefined): boolean {
  return raw === "true" || raw === "1";
}
