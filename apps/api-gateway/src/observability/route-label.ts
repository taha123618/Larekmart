/**
 * Low-cardinality Prometheus route normalization and Read-Your-Writes scoping
 * for API Gateway hot paths.
 *
 * Prevents unbounded Prometheus time-series explosion (Node.js OOM & TSDB
 * cardinality bomb) when clients send raw UUIDs, numeric IDs, Mongo ObjectIds,
 * or arbitrary query strings in request URLs.
 */

const UUID_SEGMENT_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_ID_SEGMENT_RE = /^[0-9a-f]{24}$/i;
const NUMERIC_SEGMENT_RE = /^\d+$/;
const PREFIXED_ID_SEGMENT_RE =
  /^(usr|ord|pay|prod|cat|vnd|sel|inv|res|tkt|conv|msg|ret|shp|cs|pi|evt)_[a-zA-Z0-9_-]{4,}$/;

/**
 * Only services with PostgreSQL read-replica planes require Read-Your-Writes
 * lease checks on GET/HEAD traffic. Skipping non-replica services and mutations
 * avoids an unnecessary Redis network round-trip on every gateway request.
 */
export const REPLICA_BACKED_SERVICES = new Set<string>([
  "catalog-service",
  "product-service",
]);

/**
 * Normalizes a raw HTTP URL into a bounded Prometheus `route` label:
 * 1. Strips query string & hash fragments.
 * 2. Prefers a concrete Fastify route template when not a catch-all wildcard.
 * 3. Replaces dynamic ID segments (UUIDs, ObjectIds, integers, prefixed entity IDs) with `:id`.
 * 4. Caps segment depth to bound total cardinality even against malformed crawler paths.
 */
export function normalizeGatewayRoute(
  rawUrl: string,
  matchedRoute?: string,
): string {
  if (
    matchedRoute &&
    matchedRoute.startsWith("/") &&
    !matchedRoute.includes("*")
  ) {
    return matchedRoute;
  }

  const pathOnly = (rawUrl || "/").split("?")[0]?.split("#")[0] || "/";
  const segments = pathOnly.split("/").filter(Boolean);

  if (segments.length === 0) {
    return "/";
  }

  const MAX_SEGMENTS = 5;
  const bounded = segments.slice(0, MAX_SEGMENTS).map((segment) => {
    if (
      UUID_SEGMENT_RE.test(segment) ||
      OBJECT_ID_SEGMENT_RE.test(segment) ||
      NUMERIC_SEGMENT_RE.test(segment) ||
      PREFIXED_ID_SEGMENT_RE.test(segment)
    ) {
      return ":id";
    }
    return segment;
  });

  const suffix = segments.length > MAX_SEGMENTS ? "/*" : "";
  return `/${bounded.join("/")}${suffix}`;
}

/**
 * Determines whether the gateway should perform a Redis Read-Your-Writes lookup
 * for a proxied request, returning the explicit caller identifier or `null` to skip.
 *
 * Skips:
 * - Mutating methods (POST/PUT/PATCH/DELETE already execute on primary)
 * - Services without a read-replica plane
 * - Anonymous requests without an explicit user/session/guest token (avoids NAT IP collisions)
 */
export function resolveScopedRywClientId(params: {
  method: string;
  serviceName: string;
  authUserId?: string;
  clientSessionId?: string;
  guestToken?: string;
}): string | null {
  const upperMethod = params.method.toUpperCase();
  if (upperMethod !== "GET" && upperMethod !== "HEAD") {
    return null;
  }

  if (!REPLICA_BACKED_SERVICES.has(params.serviceName)) {
    return null;
  }

  return (
    params.authUserId || params.clientSessionId || params.guestToken || null
  );
}
