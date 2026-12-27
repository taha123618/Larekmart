import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import httpProxy, { type FastifyHttpProxyOptions } from "@fastify/http-proxy";
import { allGatewayRoutes } from "./route-registry.js";
import { env } from "../config/env.js";
import { logger } from "../observability/logger.js";
import {
  requireAdmin,
  requireAuth,
  requireSeller,
} from "../auth/authorization.js";
import { GATEWAY_HEADERS } from "@repo/types";
import {
  gatewayProxyRequestsTotal,
  gatewayCellRoutedRequestsTotal,
  gatewayCellRoutingFallbackTotal,
  gatewayRegionRoutedRequestsTotal,
} from "../observability/metrics.js";
import { resolveScopedRywClientId } from "../observability/route-label.js";
import { circuitBreaker } from "../resilience/circuit-breaker.js";
import {
  isReadYourWritesActive,
  markReadYourWrites,
  markReadYourWritesWithLSN,
  DEFAULT_RYW_TTL_MS,
} from "@repo/redis";
import { redis } from "../utils/redis.js";
import {
  cellsRoutingEnabled,
  extractCellRoutingInput,
  getCellRouter,
} from "../cells/index.js";
import { getRegionRouter, regionsRoutingEnabled } from "../regions/index.js";

export const NON_CRITICAL_SERVICES = new Set<string>([
  "review-service",
  "wishlist-service",
  "recommendation-service",
]);

interface GatewayRoutingDecision {
  url: string;
  cellId?: string;
  regionId?: string;
  regionRole?: string;
  failover?: boolean;
}

interface RoutedRequest extends FastifyRequest {
  _gatewayRouting?: GatewayRoutingDecision;
}

/**
 * Resolve the final upstream URL for a request through the regional routing
 * layer (M5) and then the cell routing layer (M4). Resolution is cached on the
 * request so preHandler, header rewriting and getUpstream agree and metrics are
 * counted once.
 */
function resolveUpstreamForRequest(
  request: FastifyRequest,
  serviceName: string,
  fallbackBase: string,
): GatewayRoutingDecision {
  const routed = request as RoutedRequest;
  if (routed._gatewayRouting) return routed._gatewayRouting;
  const decision: GatewayRoutingDecision = { url: fallbackBase };
  const routingEnabled = cellsRoutingEnabled() || regionsRoutingEnabled();
  if (!routingEnabled) {
    routed._gatewayRouting = decision;
    return decision;
  }

  const input = extractCellRoutingInput(request as any);
  let baseUrl = fallbackBase;
  const regionRouter = getRegionRouter();
  if (regionRouter) {
    try {
      const region = regionRouter.resolveUpstream(input, serviceName, baseUrl);
      baseUrl = region.url;
      decision.url = baseUrl;
      decision.regionId = region.regionId;
      decision.regionRole = region.role;
      decision.failover = region.failover;
      gatewayRegionRoutedRequestsTotal.inc({
        region: region.regionId,
        service: String(serviceName),
        role: region.role,
        failover: region.failover ? "true" : "false",
      });
    } catch (err) {
      logger.warn(
        `Regional routing ownership error for ${serviceName}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const cellRouter = getCellRouter();
  if (cellRouter) {
    const regionFilter = decision.regionId;
    const cell = cellRouter.resolveUpstream(
      input,
      serviceName,
      baseUrl,
      regionFilter,
    );
    if (cell.cellId) {
      baseUrl = cell.url;
      decision.url = baseUrl;
      decision.cellId = cell.cellId;
      gatewayCellRoutedRequestsTotal.inc({
        cell: cell.cellId,
        service: String(serviceName),
        reason: cell.reason,
      });
    } else {
      gatewayCellRoutingFallbackTotal.inc({ service: String(serviceName) });
    }
  }

  routed._gatewayRouting = decision;
  return decision;
}

export async function registerProxyRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  for (const route of allGatewayRoutes) {
    logger.info(`Registering gateway proxy route`, {
      prefix: route.prefix,
      target: route.target,
      service: route.serviceName,
      timeoutMs: route.timeoutMs,
      rewritePrefix: route.rewritePrefix,
      websocket: route.websocket,
    });

    const preHandler = (
      req: FastifyRequest,
      reply: FastifyReply,
      done: (err?: Error) => void,
    ) => {
      const run = async () => {
        // Fast-fail or degrade if downstream circuit breaker is open
        if (!circuitBreaker.isAvailable(route.serviceName)) {
          if (
            NON_CRITICAL_SERVICES.has(route.serviceName) &&
            req.method === "GET"
          ) {
            reply.status(200).send({
              data: [],
              degraded: true,
              message: `${route.serviceName} is temporarily degraded. Serving fallback content.`,
            });
            return;
          }
          reply
            .header("Retry-After", "5")
            .status(503)
            .send({
              statusCode: 503,
              error: "Service Unavailable",
              message: `${route.serviceName} is temporarily unavailable, please retry.`,
              degraded: false,
              retryAfter: 5,
            });
          return;
        }

        if (route.requireAdmin) {
          await requireAdmin(req, reply);
        } else if (route.requireSeller) {
          await requireSeller(req, reply);
        } else if (route.requireAuth) {
          await requireAuth(req, reply);
        }

        // Resolve regional + cell upstream after identity verification so
        // routing metrics and downstream headers reflect verified identity.
        if (cellsRoutingEnabled() || regionsRoutingEnabled()) {
          resolveUpstreamForRequest(req, route.serviceName, route.target);
        }

        // Scoped Read-Your-Writes check: only for GET/HEAD reads on replica-backed services
        // with an explicit user/session/guest identity (avoids Redis round-trips on mutations,
        // non-replica services, and NAT IP collisions for anonymous traffic).
        const rywClientId = resolveScopedRywClientId({
          method: req.method,
          serviceName: route.serviceName,
          authUserId: req.authUserId,
          clientSessionId: req.headers[GATEWAY_HEADERS.CLIENT_SESSION_ID] as
            | string
            | undefined,
          guestToken: req.headers[GATEWAY_HEADERS.GUEST_TOKEN] as
            | string
            | undefined,
        });
        if (rywClientId) {
          try {
            const isRyw = await isReadYourWritesActive(
              redis.client,
              rywClientId,
            );
            if (isRyw) {
              (
                req as FastifyRequest & { _readYourWritesActive?: boolean }
              )._readYourWritesActive = true;
            }
          } catch {
            // Non-blocking degradation
          }
        }
      };

      run()
        .then(() => {
          if (!reply.sent) {
            done();
          }
        })
        .catch((err) =>
          done(err instanceof Error ? err : new Error(String(err))),
        );
    };

    const rewriteUpstreamHeaders = (
      originalReq: FastifyRequest<any, any, any>,
      headers: Record<string, string | string[] | undefined>,
    ): Record<string, string | string[] | undefined> => {
      // Stamp the wall-clock start time so onError/onResponse can compute latency
      (
        originalReq as FastifyRequest & { _proxyStartMs?: number }
      )._proxyStartMs = Date.now();

      const routing =
        cellsRoutingEnabled() || regionsRoutingEnabled()
          ? resolveUpstreamForRequest(
              originalReq,
              route.serviceName,
              route.target,
            )
          : undefined;

      gatewayProxyRequestsTotal.inc({
        service: String(route.serviceName),
        method: originalReq.method,
      });

      const rewritten: Record<string, string | string[] | undefined> = {
        ...headers,
        [GATEWAY_HEADERS.REQUEST_ID]:
          (originalReq.headers[GATEWAY_HEADERS.REQUEST_ID] as string) ||
          String(originalReq.id),
      };

      // Explicitly strip untrusted client-supplied identity & internal headers
      delete rewritten[GATEWAY_HEADERS.USER_ID];
      delete rewritten[GATEWAY_HEADERS.USER_ROLE];
      delete rewritten[GATEWAY_HEADERS.IS_SUPER_ADMIN];
      delete rewritten[GATEWAY_HEADERS.IS_SELLER];
      delete rewritten[GATEWAY_HEADERS.CAN_MANAGE_SELLERS];
      delete rewritten[GATEWAY_HEADERS.FORCE_PRIMARY];
      delete rewritten[GATEWAY_HEADERS.READ_YOUR_WRITES];
      delete rewritten["x-user-id"];
      delete rewritten["x-user-role"];
      delete rewritten["x-user-email"];
      delete rewritten["x-customer-email"];
      delete rewritten["x-user-is-super-admin"];
      delete rewritten["x-user-is-seller"];
      delete rewritten["x-user-can-manage-sellers"];
      delete rewritten["x-internal-secret"];
      delete rewritten["x-user-permissions"];
      delete rewritten["x-seller-id"];
      delete rewritten["x-vendor-id"];
      delete rewritten["x-admin-claim-secret"];
      delete rewritten["x-carrier-signature"];
      delete rewritten["x-impersonate-user-id"];
      delete rewritten["x-impersonate-role"];
      delete rewritten["x-dev-admin-override"];
      delete rewritten["x-dev-role"];
      delete rewritten["x-force-primary"];
      delete rewritten["x-read-your-writes"];
      delete rewritten["x-session-claims"];
      delete rewritten[GATEWAY_HEADERS.CELL_ID];
      delete rewritten[GATEWAY_HEADERS.REGION_ID];
      delete rewritten["x-cell-id"];
      delete rewritten["x-region"];
      // x-db-lsn is an untrusted client header — only upstream service
      // responses (captured in onResponse) may establish an LSN baseline.
      delete rewritten[GATEWAY_HEADERS.DB_LSN];
      delete rewritten["x-synthetic-probe"];

      // Forward x-synthetic-probe only if originating from an authenticated admin or canary daemon
      const isCanaryAuthorized =
        originalReq.userRole === "admin" ||
        originalReq.userRole === "super_admin" ||
        originalReq.isSuperAdmin === true ||
        originalReq.authUserId === "usr_synthetic_canary_daemon";
      if (
        isCanaryAuthorized &&
        originalReq.headers["x-synthetic-probe"] === "true"
      ) {
        rewritten["x-synthetic-probe"] = "true";
      }

      // If client has an active Read-Your-Writes lease, force downstream queries to primary master
      if (
        (
          originalReq as FastifyRequest & {
            _readYourWritesActive?: boolean;
          }
        )._readYourWritesActive
      ) {
        rewritten[GATEWAY_HEADERS.FORCE_PRIMARY] = "true";
        rewritten[GATEWAY_HEADERS.READ_YOUR_WRITES] = "true";
      }

      // Inject verified internal gateway secret for downstream services
      rewritten[GATEWAY_HEADERS.INTERNAL_SECRET] = env.INTERNAL_SERVICE_SECRET;

      // Propagate gateway-resolved cell and region ownership headers.
      if (routing?.cellId) {
        rewritten[GATEWAY_HEADERS.CELL_ID] = routing.cellId;
      }
      if (routing?.regionId) {
        rewritten[GATEWAY_HEADERS.REGION_ID] = routing.regionId;
      }

      // Forward or inject W3C traceparent
      const traceparent =
        (originalReq as FastifyRequest).traceContext?.traceparent ||
        (originalReq.headers["traceparent"] as string | undefined);
      if (traceparent) {
        rewritten["traceparent"] = traceparent;
      }

      // Inject user identity ONLY if authenticated by verified Clerk claims
      if (originalReq.authUserId) {
        rewritten[GATEWAY_HEADERS.USER_ID] = originalReq.authUserId;
        rewritten[GATEWAY_HEADERS.USER_ROLE] = originalReq.userRole || "user";
        if (originalReq.isSuperAdmin) {
          rewritten[GATEWAY_HEADERS.IS_SUPER_ADMIN] = "true";
        }
        if (originalReq.isSeller) {
          rewritten[GATEWAY_HEADERS.IS_SELLER] = "true";
        }
        if (originalReq.canManageSellers) {
          rewritten[GATEWAY_HEADERS.CAN_MANAGE_SELLERS] = "true";
        }
      }

      return rewritten;
    };

    const proxyTimeoutMs = Math.max(1_000, route.timeoutMs || 10_000);

    // @fastify/http-proxy supports `wsClientOptions.rewriteRequestHeaders` at runtime
    // (invoked with `(this.wsClientOptions.headers, request)` during WebSocket upgrades)
    // even though its TypeScript declaration omits the callback property.
    const wsClientOptions = {
      rewriteRequestHeaders: (
        baseHeaders: Record<string, string | string[] | undefined> | undefined,
        originalReq: FastifyRequest<any, any, any>,
      ) => {
        const clientHeaders: Record<string, string | string[] | undefined> = {
          ...(baseHeaders ?? {}),
        };
        if (originalReq.headers.cookie) {
          clientHeaders.cookie = originalReq.headers.cookie;
        }
        if (originalReq.headers.authorization) {
          clientHeaders.authorization = originalReq.headers.authorization;
        }
        if (originalReq.headers.origin) {
          clientHeaders.origin = originalReq.headers.origin;
        }
        if (originalReq.headers["user-agent"]) {
          clientHeaders["user-agent"] = originalReq.headers["user-agent"];
        }
        if (originalReq.headers["x-forwarded-for"]) {
          clientHeaders["x-forwarded-for"] =
            originalReq.headers["x-forwarded-for"];
        }
        return rewriteUpstreamHeaders(originalReq, clientHeaders);
      },
    } as unknown as FastifyHttpProxyOptions["wsClientOptions"];

    const baseProxyOptions: FastifyHttpProxyOptions = {
      upstream: route.target,
      prefix: route.prefix,
      rewritePrefix: route.rewritePrefix,
      http2: false as const,
      undici: {
        headersTimeout: proxyTimeoutMs,
        bodyTimeout: proxyTimeoutMs,
      },
      preHandler: preHandler as any,
      replyOptions: {
        ...(cellsRoutingEnabled() || regionsRoutingEnabled()
          ? {
              getUpstream: (
                request: FastifyRequest<any, any, any>,
                base: string,
              ) =>
                resolveUpstreamForRequest(
                  request,
                  route.serviceName,
                  base || route.target,
                ).url,
            }
          : {}),
        onError: (
          reply: FastifyReply<any, any, any, any>,
          { error }: { error: Error },
        ) => {
          const startMs: number =
            (reply.request as FastifyRequest & { _proxyStartMs?: number })
              ._proxyStartMs ?? Date.now();
          const latencyMs = Date.now() - startMs;
          circuitBreaker.recordFailure(route.serviceName, latencyMs);
          logger.warn(
            `Gateway proxy error for service ${route.serviceName}: ${error.message}`,
          );
          if (!reply.sent) {
            const req = reply.request as FastifyRequest | undefined;
            const degradedFallback =
              NON_CRITICAL_SERVICES.has(route.serviceName) &&
              req?.method === "GET";
            try {
              if (degradedFallback) {
                reply.status(200).send({
                  data: [],
                  degraded: true,
                  message: `${route.serviceName} is temporarily unavailable. Serving fallback content.`,
                });
              } else {
                reply
                  .header("Retry-After", "5")
                  .status(503)
                  .send({
                    statusCode: 503,
                    error: "Service Unavailable",
                    message: `${route.serviceName} is temporarily unavailable, please retry.`,
                    degraded: false,
                    retryAfter: 5,
                  });
              }
            } catch (sendErr) {
              // Fastify may already be running its error pipeline for this
              // reply (for example when the streamed request body errors as the
              // upstream connection fails). Calling send there throws
              // FST_ERR_SEND_INSIDE_ONERR; let the global error handler respond.
              if (
                (sendErr as { code?: string }).code !==
                "FST_ERR_SEND_INSIDE_ONERR"
              ) {
                throw sendErr;
              }
            }
          }
        },
        onResponse: (
          request: FastifyRequest<any, any, any>,
          reply: FastifyReply<any, any, any, any>,
          res: {
            statusCode?: number;
            headers?: Record<string, string | string[] | undefined>;
            stream?: unknown;
          },
        ) => {
          const startMs: number =
            (request as FastifyRequest & { _proxyStartMs?: number })
              ._proxyStartMs ?? Date.now();
          const latencyMs = Date.now() - startMs;
          const status = res.statusCode ?? 200;

          // Parse upstream Retry-After on 429 / 503 for health feedback
          if (status === 429 || status === 503) {
            const retryAfterHeader = (
              res as { headers?: Record<string, string | string[] | undefined> }
            ).headers?.["retry-after"];
            const retryAfterSecs = retryAfterHeader
              ? parseInt(
                  Array.isArray(retryAfterHeader)
                    ? (retryAfterHeader[0] ?? "0")
                    : retryAfterHeader,
                  10,
                )
              : 0;
            if (retryAfterSecs > 0) {
              circuitBreaker.feedUpstreamRetryAfter(
                route.serviceName,
                retryAfterSecs,
              );
            }
          }

          if (status >= 500) {
            circuitBreaker.recordFailure(route.serviceName, latencyMs);
          } else {
            circuitBreaker.recordSuccess(route.serviceName, latencyMs);
          }

          // If this was a successful state-mutating request (POST, PUT, PATCH, DELETE),
          // register a temporary Read-Your-Writes consistency lease in Redis (500ms TTL)
          // so subsequent edge/storefront reads from this client query the primary master pool.
          if (
            (request.method === "POST" ||
              request.method === "PUT" ||
              request.method === "PATCH" ||
              request.method === "DELETE") &&
            status >= 200 &&
            status < 300
          ) {
            const rywClientId =
              request.authUserId ||
              (request.headers[GATEWAY_HEADERS.CLIENT_SESSION_ID] as string) ||
              (request.headers[GATEWAY_HEADERS.GUEST_TOKEN] as string) ||
              request.ip;
            if (rywClientId) {
              markReadYourWrites(redis.client, rywClientId, {
                ttlMs: DEFAULT_RYW_TTL_MS,
              }).catch((err) => {
                logger.warn("Failed to mark Read-Your-Writes lease in Redis", {
                  clientId: rywClientId,
                  error: String(err),
                });
              });

              // Capture the upstream WAL LSN high-water mark (x-db-lsn) emitted
              // by write services and cache it per client session in Redis. This
              // becomes the baseline for LSN-aware replica lag enforcement in
              // read-replica consumers (e.g. catalog-service).
              const lsnHeaderRaw = (
                res as {
                  headers?: Record<string, string | string[] | undefined>;
                }
              ).headers?.[GATEWAY_HEADERS.DB_LSN];
              const lsn = Array.isArray(lsnHeaderRaw)
                ? lsnHeaderRaw[0]
                : lsnHeaderRaw;
              if (lsn && lsn.trim() !== "") {
                markReadYourWritesWithLSN(
                  redis.client,
                  rywClientId,
                  lsn.trim(),
                ).catch((err) => {
                  logger.warn("Failed to mark Read-Your-Writes LSN in Redis", {
                    clientId: rywClientId,
                    error: String(err),
                  });
                });
              }
            }
          }

          // Crucial: reply.send(res.stream) sends the upstream response stream to the client.
          // In @fastify/reply-from, providing a custom onResponse hook overrides the default
          // reply.send(res.stream), so we must explicitly forward the stream here.
          reply.send((res as any).stream);
        },
        rewriteRequestHeaders: (
          originalReq: FastifyRequest<any, any, any>,
          headers: Record<string, string | string[] | undefined>,
        ) => rewriteUpstreamHeaders(originalReq, headers),
      },
    };

    if (route.websocket) {
      await fastify.register(httpProxy, {
        ...baseProxyOptions,
        websocket: true,
        wsClientOptions,
      });
    } else {
      await fastify.register(httpProxy, {
        ...baseProxyOptions,
        websocket: false,
      });
    }
  }
}
