import { createHash } from "node:crypto";
import type { CellRoutingInput } from "../cells/types.js";
import type {
  RegionDefinition,
  RegionResolution,
  RegionRoutingTable,
  RegionUpstreamResolution,
} from "./types.js";

export class RegionOwnershipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegionOwnershipError";
  }
}

function hashKey(key: string): number {
  const digest = createHash("sha256").update(key).digest();
  return digest.readUInt32BE(0);
}

export class RegionRouter {
  private readonly table: RegionRoutingTable;
  private readonly byId: Map<string, RegionDefinition>;

  constructor(table: RegionRoutingTable) {
    this.table = table;
    this.byId = new Map(table.regions.map((region) => [region.id, region]));
  }

  getTable(): RegionRoutingTable {
    return this.table;
  }

  isFailoverPromoted(): boolean {
    return Boolean(
      this.table.failover.enabled && this.table.failover.promotedRegion,
    );
  }

  /** Region that currently serves traffic under the active-passive model. */
  getServingRegionId(): string {
    if (this.isFailoverPromoted() && this.table.failover.promotedRegion) {
      return this.table.failover.promotedRegion;
    }
    return this.table.activeRegion;
  }

  /**
   * Resolve the region for a service/domain request.
   *
   * - Active-passive: all traffic goes to the serving region, which owns every
   *   domain. After failover promotion, domains with a matching failoverOwner
   *   move to the promoted region.
   * - Active-active: only domains flagged activeActive can be served by any
   *   active region (sticky by regionAssignments or deterministic hash). Every
   *   other domain keeps single-writer ownership.
   */
  resolveRegion(
    input: CellRoutingInput,
    serviceName?: string,
  ): RegionResolution {
    const domain = serviceName
      ? this.table.serviceDomains?.[serviceName]
      : undefined;
    const ownership = domain ? this.table.dataOwnership[domain] : undefined;

    if (
      ownership &&
      ownership.activeActive &&
      this.table.mode === "active-active"
    ) {
      const candidates = this.table.regions.filter((r) => r.role === "active");
      if (candidates.length > 0) {
        const identityKey =
          input.authUserId ||
          input.tenantId ||
          input.sellerId ||
          input.sessionId ||
          input.clientIp ||
          "anonymous";
        const assigned =
          this.table.regionAssignments?.[`${domain}:${identityKey}`] ??
          this.table.regionAssignments?.[identityKey];
        const chosen =
          (assigned ? candidates.find((r) => r.id === assigned) : undefined) ??
          candidates[hashKey(`${domain}:${identityKey}`) % candidates.length];
        return {
          regionId: chosen!.id,
          role: chosen!.role,
          failover: false,
          domain,
          consistencyModel: ownership.consistencyModel,
        };
      }
    }

    const servingId = this.getServingRegionId();
    const serving = this.byId.get(servingId);
    if (!serving) {
      throw new RegionOwnershipError(
        `Serving region "${servingId}" is not defined in the region table`,
      );
    }
    const failover = this.isFailoverPromoted();
    if (ownership && failover && servingId !== ownership.owner) {
      const allowedFailoverOwner = ownership.failoverOwner;
      if (allowedFailoverOwner && allowedFailoverOwner !== servingId) {
        throw new RegionOwnershipError(
          `Domain "${domain}" is owned by "${ownership.owner}" and cannot be served by "${servingId}"`,
        );
      }
    }
    return {
      regionId: serving.id,
      role: serving.role,
      failover,
      ...(domain ? { domain } : {}),
      ...(ownership ? { consistencyModel: ownership.consistencyModel } : {}),
    };
  }

  resolveServiceUrl(
    regionId: string,
    serviceName: string,
    fallbackBase: string,
  ): string {
    const region = this.byId.get(regionId);
    if (!region) return fallbackBase;
    const explicit = region.services?.[serviceName];
    if (explicit) return explicit;
    if (region.serviceUrlTemplate) {
      const templated = region.serviceUrlTemplate
        .replace(/\{service\}/g, serviceName)
        .replace(/\{region\}/g, region.id);
      if (/^https?:\/\//i.test(templated)) {
        return templated.replace(/\/+$/, "");
      }
    }
    return fallbackBase;
  }

  resolveUpstream(
    input: CellRoutingInput,
    serviceName: string,
    fallbackBase: string,
  ): RegionUpstreamResolution {
    const resolution = this.resolveRegion(input, serviceName);
    return {
      ...resolution,
      url: this.resolveServiceUrl(
        resolution.regionId,
        serviceName,
        fallbackBase,
      ),
    };
  }

  /** True when the given region is declared as the current writer for domain. */
  ownsDomain(regionId: string, domain: string): boolean {
    const ownership = this.table.dataOwnership[domain];
    if (!ownership) return false;
    if (this.isFailoverPromoted()) {
      return (
        this.table.failover.promotedRegion === regionId &&
        ownership.failoverOwner === regionId
      );
    }
    return ownership.owner === regionId;
  }

  /** RPO/RTO objectives advertised for a domain. */
  getObjectives(domain: string):
    | {
        rpoSeconds: number;
        rtoSeconds: number;
      }
    | undefined {
    const ownership = this.table.dataOwnership[domain];
    if (!ownership) return undefined;
    return {
      rpoSeconds: ownership.rpoSeconds,
      rtoSeconds: ownership.rtoSeconds,
    };
  }
}
