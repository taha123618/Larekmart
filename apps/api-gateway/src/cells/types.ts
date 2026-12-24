export type CellStatus = "active" | "draining" | "disabled";

export interface CellDefinition {
  id: string;
  region?: string;
  status: CellStatus;
  weight: number;
  gatewayUrl?: string;
  /** Explicit per-service upstream base URLs for services hosted in this cell. */
  services?: Record<string, string>;
  /** Optional URL template supporting `{service}`, `{cell}` and `{port}` placeholders. */
  serviceUrlTemplate?: string;
  /** Per-service ports used to replace `{port}` in serviceUrlTemplate. */
  servicePorts?: Record<string, string>;
  defaultServicePort?: string;
}

export interface CellAssignments {
  warehouses?: Record<string, string>;
  sellers?: Record<string, string>;
  vendors?: Record<string, string>;
  tenants?: Record<string, string>;
  users?: Record<string, string>;
  guests?: Record<string, string>;
  sessions?: Record<string, string>;
}

export interface CellRoutingTable {
  version: number;
  defaultCell?: string;
  cells: CellDefinition[];
  assignments?: CellAssignments;
}

export type CellResolutionReason =
  | "warehouse"
  | "seller"
  | "vendor"
  | "tenant"
  | "user"
  | "guest"
  | "session"
  | "hash"
  | "default";

export interface CellResolution {
  cellId: string;
  reason: CellResolutionReason;
  assignmentKey?: string;
  region?: string;
}

export interface CellRoutingInput {
  authUserId?: string;
  warehouseId?: string;
  sellerId?: string;
  vendorId?: string;
  tenantId?: string;
  guestToken?: string;
  sessionId?: string;
  clientIp?: string;
  path?: string;
  query?: Record<string, unknown>;
}

export interface UpstreamResolution {
  url: string;
  cellId: string;
  reason: CellResolutionReason;
}

export type PlacementEntityKind =
  | "warehouse"
  | "seller"
  | "vendor"
  | "tenant"
  | "user";

export interface PlacementEntity {
  kind: PlacementEntityKind;
  key: string;
  pinnedCell?: string;
}

export type PlacementAssignments = Record<
  PlacementEntityKind,
  Record<string, string>
>;

export interface PlacementMove {
  kind: PlacementEntityKind;
  key: string;
  from?: string;
  to: string;
}

export interface PlacementResult {
  assignments: PlacementAssignments;
  counts: Record<string, number>;
  moves: PlacementMove[];
}
