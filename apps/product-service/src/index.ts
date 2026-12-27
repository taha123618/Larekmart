import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import { clerkMiddleware } from "@clerk/express";
import { shouldBeUser } from "./middleware/authMiddleware.js";
import productRouter from "./routes/product.route.js";
import categoryRouter from "./routes/category.route.js";
import { consumer, producer } from "./utils/kafka.js";
import { prisma, disconnectPrisma } from "@repo/product-db";
import { GATEWAY_HEADERS, validateInternalServiceSecret } from "@repo/types";
import {
  createHealthRegistry,
  createHttpMonitor,
  createMemoryCheck,
  createDbCheck,
  captureError,
} from "@repo/monitoring";
import { checkOpenSearchConnection } from "./search/client.js";
import { logger, metrics } from "./observability/metrics.js";
import { redis, stateRedis } from "./utils/redis.js";
import { startOutboxRelay } from "./outbox/outbox-relay.js";
import {
  startProductBloomSync,
  stopProductBloomSync,
} from "./cache/catalog-cache.js";

const httpMonitor = createHttpMonitor(logger, metrics);
const health = createHealthRegistry("product-service", "1.0.0");

// Register health checks
health.register("memory", createMemoryCheck(512 * 1024 * 1024), {
  critical: false,
});
health.register(
  "postgres",
  createDbCheck("PostgreSQL", () => prisma.$queryRaw`SELECT 1`),
  { critical: true },
);
health.register(
  "opensearch",
  async () => {
    const started = Date.now();
    const healthy = await checkOpenSearchConnection();
    return {
      status: (healthy ? "healthy" : "unhealthy") as "healthy" | "unhealthy",
      latencyMs: Date.now() - started,
      timestamp: new Date().toISOString(),
      message: healthy ? "OpenSearch reachable" : "OpenSearch unreachable",
    };
  },
  { critical: false },
);
// Redis only backs the catalog cache, so losing it degrades performance but
// must never flip the service to unhealthy.
health.register(
  "redis",
  createDbCheck("Redis", async () => {
    if (!(await redis.ping())) {
      throw new Error("PING did not return PONG");
    }
  }),
  { critical: false },
);

const app = express();

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// WAL LSN emission middleware: wraps res.json on mutating requests so that any
// successful mutation response is stamped with the PostgreSQL WAL high-water
// mark. The API Gateway caches this per client session for LSN-aware
// Read-Your-Writes replica lag detection downstream. WAL is monotonic, so the
// position read here (after the handler committed via res.json) always
// covers the mutation that was executed.
app.use((req: Request, res: Response, next: NextFunction) => {
  if (!MUTATION_METHODS.has(req.method)) {
    next();
    return;
  }
  const originalJson = res.json.bind(res) as (body: unknown) => Response;
  res.json = (body: unknown) => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      prisma.$queryRaw<
        Array<{ lsn: string | null }>
      >`SELECT pg_current_wal_lsn()::text AS lsn`
        .then((rows) => {
          const lsn = rows[0]?.lsn;
          if (lsn) res.setHeader(GATEWAY_HEADERS.DB_LSN, lsn);
        })
        .catch(() => {
          // Graceful degradation: the 500ms time-based RYW lease still applies
        })
        .finally(() => {
          originalJson(body);
        });
      return res;
    }
    return originalJson(body);
  };
  next();
});
const allowedOrigins = [
  process.env.CLIENT_URL || "http://localhost:3002",
  process.env.ADMIN_URL || "http://localhost:3003",
];
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  }),
);
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
app.use(express.json());
app.use(clerkMiddleware());

// HTTP Request Monitoring Middleware
app.use((req: Request, res: Response, next: NextFunction) => {
  if (
    req.path === "/health" ||
    req.path === "/health/ready" ||
    req.path === "/metrics"
  ) {
    return next();
  }
  const hook = httpMonitor.onRequestStart({
    method: req.method,
    url: req.path,
  });
  res.on("finish", () => {
    hook.onRequestEnd(res.statusCode);
  });
  next();
});

// Health & Readiness check endpoints
app.get("/health", async (req: Request, res: Response) => {
  const report = await health.runChecks();
  const statusCode = report.status === "unhealthy" ? 503 : 200;
  return res.status(statusCode).json(report);
});

app.get("/health/ready", async (req: Request, res: Response) => {
  const report = await health.runChecks();
  const ready = report.status !== "unhealthy";
  return res.status(ready ? 200 : 503).json({
    ...report,
    status: ready ? "ready" : "not_ready",
  });
});

// Prometheus Metrics endpoint
app.get("/metrics", (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/plain; version=0.0.4");
  return res.send(metrics.toPrometheus());
});

app.get("/test", shouldBeUser, (req, res) => {
  res.json({ message: "Product service authenticated", userId: req.userId });
});

app.use("/products", productRouter);
app.use("/categories", categoryRouter);

app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  const formatted = captureError(err, {
    serviceName: "product-service",
    logger,
    route: req.url,
  });
  return res
    .status(formatted.statusCode || 500)
    .json({ message: formatted.message || "Internal Server Error!" });
});

const start = async () => {
  try {
    validateInternalServiceSecret(
      process.env.INTERNAL_SERVICE_SECRET,
      process.env.NODE_ENV,
      "product-service",
    );
    await Promise.all([
      producer.connect(),
      consumer.connect(),
      startProductBloomSync(),
    ]);
    const stopOutboxRelay = startOutboxRelay();

    const server = app.listen(8000, () => {
      logger.info("Product service is running on port 8000");
    });

    const shutdown = async (signal: string) => {
      logger.info(
        `Received ${signal}, shutting down product-service gracefully...`,
      );
      stopOutboxRelay();
      server.close(async () => {
        try {
          await Promise.all([
            producer.disconnect(),
            consumer.disconnect(),
            stopProductBloomSync(),
            redis.close(),
            stateRedis.close(),
            disconnectPrisma(),
          ]);
          logger.info("Product service shut down cleanly.");
          process.exit(0);
        } catch (err) {
          logger.error("Error during product-service shutdown", err);
          process.exit(1);
        }
      });
    };

    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
  } catch (error) {
    logger.fatal("Failed to initialize product-service", error);
    process.exit(1);
  }
};

start();
