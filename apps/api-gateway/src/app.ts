import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyServerOptions,
} from "fastify";
import { env } from "./config/env.js";
import { registerRequestIdMiddleware } from "./middleware/request-id.js";
import { registerTracingMiddleware } from "./middleware/tracing.js";
import { registerSecurityMiddleware } from "./middleware/security.js";
import { registerCorsMiddleware } from "./middleware/cors.js";
import { registerRateLimitMiddleware } from "./middleware/rate-limit.js";
import { registerAuthMiddleware } from "./auth/auth-middleware.js";
import { globalErrorHandler } from "./middleware/error-handler.js";
import { livenessHandler } from "./health/live.js";
import { readinessHandler } from "./health/ready.js";
import { registerProxyRoutes } from "./gateway/proxy.js";
import { homeAggregationRoutes } from "./aggregation/home.js";
import { inventoryEdgeRoutes } from "./aggregation/inventory-edge.js";
import { adminDlqRoutes } from "./routing/admin-dlq.routes.js";
import { adminFeatureFlagsRoutes } from "./routing/admin-feature-flags.routes.js";
import { adminCanaryRoutes } from "./routing/admin-canary.routes.js";
import { clientErrorRoutes } from "./routing/client-errors.routes.js";
import {
  metrics,
  gatewayRequestsTotal,
  gatewayRequestDurationSeconds,
  gatewayInflightRequests,
  gateway4xxTotal,
  gateway5xxTotal,
} from "./observability/metrics.js";
import { normalizeGatewayRoute } from "./observability/route-label.js";

function parseTrustProxy(value: string): FastifyServerOptions["trustProxy"] {
  if (value === "true") return true;
  if (value === "false" || value === "") return false;
  const hops = Number(value);
  if (Number.isInteger(hops) && hops >= 0) {
    return (_address: string, hop: number) => hop < hops;
  }
  if (value.includes(",")) {
    return value.split(",").map((s) => s.trim());
  }
  return value;
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    bodyLimit: 5 * 1024 * 1024, // 5MB body limit
    forceCloseConnections: true,
  });

  // 1. Centralized Error Handler
  app.setErrorHandler(globalErrorHandler);

  // Request telemetry metrics (bounded route label prevents Prometheus cardinality OOM)
  let inflightRequests = 0;
  app.addHook("onRequest", async (request) => {
    inflightRequests += 1;
    gatewayInflightRequests.set(inflightRequests);
    gatewayRequestsTotal.inc({
      method: request.method,
      route: normalizeGatewayRoute(request.url, request.routeOptions?.url),
    });
  });

  app.addHook("onResponse", async (request, reply) => {
    inflightRequests = Math.max(0, inflightRequests - 1);
    gatewayInflightRequests.set(inflightRequests);
    const elapsed = reply.elapsedTime / 1000;
    gatewayRequestDurationSeconds.observe(
      {
        method: request.method,
        status: String(reply.statusCode),
      },
      elapsed,
    );

    if (reply.statusCode >= 400 && reply.statusCode < 500) {
      gateway4xxTotal.inc({
        method: request.method,
        status: String(reply.statusCode),
      });
    } else if (reply.statusCode >= 500) {
      gateway5xxTotal.inc({
        method: request.method,
        status: String(reply.statusCode),
      });
    }
  });

  // 2. Correlation & Header Sanitization
  registerRequestIdMiddleware(app);

  // 3. Distributed Tracing & W3C Trace Context
  registerTracingMiddleware(app);

  // 4. Defensive Security Headers
  await registerSecurityMiddleware(app);

  // 5. Centralized CORS
  await registerCorsMiddleware(app);

  // 6. Clerk Authentication & Session Claim Resolution
  await registerAuthMiddleware(app);

  // 7. Distributed / Local Adaptive Rate Limiting & Concurrency Bulkheads
  await registerRateLimitMiddleware(app);

  // 8. Health & Telemetry Endpoints
  app.get("/health", livenessHandler);
  app.get("/health/live", livenessHandler);
  app.get("/health/ready", readinessHandler);
  app.get("/metrics", async (_request, reply) => {
    return reply
      .header("Content-Type", "text/plain; version=0.0.4")
      .send(metrics.toPrometheus());
  });

  // 9. Aggregation & Edge Cache Routes
  await app.register(homeAggregationRoutes);
  await app.register(inventoryEdgeRoutes);
  await app.register(adminDlqRoutes);
  await app.register(adminFeatureFlagsRoutes);
  await app.register(adminCanaryRoutes);
  await app.register(clientErrorRoutes);

  // 10. Register Microservice Proxy Upstreams
  await registerProxyRoutes(app);

  return app;
}

export const buildGatewayServer = buildApp;
