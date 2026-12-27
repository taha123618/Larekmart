import type { FastifyInstance } from "fastify";
import { checkDatabaseHealth } from "../db/connection.js";
import { metrics, refreshProcessMetrics } from "../observability/metrics.js";

export async function healthRoutes(fastify: FastifyInstance) {
  fastify.get("/health", async (_request, reply) => {
    const dbHealth = await checkDatabaseHealth();
    const isHealthy = dbHealth.status === "up";

    return reply.status(isHealthy ? 200 : 503).send({
      status: isHealthy ? "healthy" : "degraded",
      service: "commission-service",
      timestamp: new Date().toISOString(),
      dependencies: {
        database: dbHealth,
      },
    });
  });

  fastify.get("/ready", async (_request, reply) => {
    const dbHealth = await checkDatabaseHealth();
    if (dbHealth.status !== "up") {
      return reply
        .status(503)
        .send({ status: "not_ready", error: dbHealth.error });
    }
    return reply.status(200).send({ status: "ready" });
  });

  fastify.get("/metrics", async (_request, reply) => {
    refreshProcessMetrics();
    return reply
      .status(200)
      .header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
      .send(metrics.toPrometheus());
  });
}
