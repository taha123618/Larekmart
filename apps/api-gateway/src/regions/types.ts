export type RegionRole = "active" | "passive";
export type RegionMode = "active-passive" | "active-active";

export interface DataOwnership {
  /** Region that is the single writer for this domain under normal operation. */
  owner: string;
  /** Region allowed to take writes after a declared failover promotion. */
  failoverOwner?: string;
  consistencyModel:
    | "single-writer"
    | "read-your-writes-replica"
    | "eventual-crdt"
    | "saga-compensation";
  activeActive: boolean;
  rpoSeconds: number;
  rtoSeconds: number;
  replication: string;
}

export interface RegionDefinition {
  id: string;
  role: RegionRole;
  gatewayUrl?: string;
  cells?: string[];
  services?: Record<string, string>;
  serviceUrlTemplate?: string;
  failureDomains?: string[];
}

export interface RegionFailoverState {
  enabled: boolean;
  /** When set, traffic is routed to this promoted passive region. */
  promotedRegion?: string;
  reason?: string;
  promotedAt?: string;
}

export interface RegionRoutingTable {
  version: number;
  mode: RegionMode;
  activeRegion: string;
  failover: RegionFailoverState;
  regions: RegionDefinition[];
  dataOwnership: Record<string, DataOwnership>;
  serviceDomains?: Record<string, string>;
  regionAssignments?: Record<string, string>;
  consistencyModel?: string;
}

export interface RegionResolution {
  regionId: string;
  role: RegionRole;
  failover: boolean;
  domain?: string;
  consistencyModel?: string;
}

export interface RegionUpstreamResolution extends RegionResolution {
  url: string;
}
