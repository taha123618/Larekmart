import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { clerkMiddleware } from "@hono/clerk-auth";
import sessionRoute from "./routes/session.route.js";
import { cors } from "hono/cors";
import { consumer, producer } from "./utils/kafka.js";
import { redis } from "./utils/redis.js";
import {
  initPaymentLedgerStore,
  pingPaymentLedgerDb,
  closePaymentLedgerStore,
} from "./db/payment-ledger.store.js";
import { startPaymentOutboxSweeper } from "./outbox/payment-redis-outbox.js";
import { runKafkaSubscriptions } from "./utils/subscriptions.js";
import webhookRoute from "./routes/webhooks.route.js";
import operationsRoute from "./routes/operations.route.js";
import { validateInternalServiceSecret } from "@repo/types";
import {
  createDbCheck,
  createHealthRegistry,
  createHttpMonitor,
  createMemoryCheck,
} from "@repo/monitoring";
import { logger, metrics } from "./observability/metrics.js";

const httpMonitor = createHttpMonitor(logger, metrics);
const health = createHealthRegistry("payment-service", "1.0.0");

health.register("memory", createMemoryCheck(512 * 1024 * 1024), {
  critical: false,
});
health.register(
  "state-redis",
  createDbCheck("State Redis", async () => {
    if (!(await redis.ping())) throw new Error("PING did not return PONG");
  }),
  { critical: false },
);
health.register(
  "postgres-ledger",
  createDbCheck("PostgreSQL Payment Ledger", async () => {
    if (!(await pingPaymentLedgerDb())) {
      throw new Error("PostgreSQL ledger health check failed");
    }
  }),
  { critical: process.env.NODE_ENV === "production" },
);

const allowedOrigins = [process.env.CLIENT_URL || "http://localhost:3002"];

const app = new Hono();
app.use(
  "*",
  cors({
    origin: (origin) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return origin || allowedOrigins[0] || "http://localhost:3002";
      }
      return null;
    },
    credentials: true,
  }),
);
app.use("*", async (c, next) => {
  await next();
  c.res.headers.set("X-Content-Type-Options", "nosniff");
  c.res.headers.set("X-Frame-Options", "DENY");
  c.res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
});
app.use("*", clerkMiddleware());

// HTTP Request Monitoring Middleware
app.use("*", async (c, next) => {
  if (c.req.path === "/health" || c.req.path === "/metrics") {
    return await next();
  }
  const hook = httpMonitor.onRequestStart({
    method: c.req.method,
    url: c.req.path,
  });
  await next();
  hook.onRequestEnd(c.res.status);
});

app.get("/health", async (c) => {
  const report = await health.runChecks();
  const statusCode = report.status === "unhealthy" ? 503 : 200;
  return c.json(report, statusCode);
});

app.get("/metrics", (c) => {
  return c.text(metrics.toPrometheus(), 200, {
    "Content-Type": "text/plain; version=0.0.4",
  });
});

app.route("/sessions", sessionRoute);
app.route("/webhooks", webhookRoute);
app.route("/api/v1/payments", operationsRoute);

let stopOutboxSweeper: (() => void) | null = null;

const start = async () => {
  try {
    validateInternalServiceSecret(
      process.env.INTERNAL_SERVICE_SECRET,
      process.env.NODE_ENV,
      "payment-service",
    );
    // Initialize PostgreSQL COD & reconciliation ledger schema
    await initPaymentLedgerStore();
    // Initialize Kafka producer and consumer with resilient timeouts
    await Promise.all([producer.connect(), consumer.connect()]);
    await runKafkaSubscriptions();
    stopOutboxSweeper = startPaymentOutboxSweeper();
    serve(
      {
        fetch: app.fetch,
        port: 8002,
      },
      () => {
        logger.info("Payment service is running on port 8002");
      },
    );
  } catch (error) {
    logger.fatal("Failed to initialize payment-service", error);
    process.exit(1);
  }
};

const shutdown = async (signal: string) => {
  logger.info(
    `Received ${signal}, shutting down payment-service gracefully...`,
  );
  stopOutboxSweeper?.();
  await Promise.allSettled([
    consumer.disconnect(),
    producer.disconnect(),
    redis.close(),
    closePaymentLedgerStore(),
  ]);
  process.exit(0);
};

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

start();
