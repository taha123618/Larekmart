import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { logger } from "../observability/logger.js";
import { gatewayClientErrorsTotal } from "../observability/metrics.js";

const MAX_BODY_BYTES = 32 * 1024;

const clientErrorSchema = z
  .object({
    app: z.enum(["client", "admin", "seller"]),
    message: z.string().min(1).max(1000),
    name: z.string().max(200).optional(),
    stack: z.string().max(8000).optional(),
    componentStack: z.string().max(8000).optional(),
    digest: z.string().max(200).optional(),
    path: z.string().max(500).optional(),
    release: z.string().max(100).optional(),
    occurredAt: z.string().datetime().optional(),
  })
  .strict();

type ClientErrorInput = z.infer<typeof clientErrorSchema>;

const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_PATTERN = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

function truncate(value: string | undefined, max: number): string | undefined {
  if (!value) return undefined;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function redactSensitive(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value
    .replace(BEARER_PATTERN, "Bearer [REDACTED]")
    .replace(JWT_PATTERN, "[REDACTED_JWT]");
}

function normalizeKind(name: string | undefined): string {
  if (!name) return "UnknownError";
  return name.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64) || "UnknownError";
}

export const clientErrorRoutes: FastifyPluginAsync = async (fastify) => {
  /**
   * POST /api/v1/telemetry/client-errors
   * First-party browser error ingest for storefront/admin error boundaries.
   * Public (rate-limited), validates strictly and never logs credentials or PII.
   */
  fastify.post(
    "/api/v1/telemetry/client-errors",
    { bodyLimit: MAX_BODY_BYTES },
    async (request, reply) => {
      const requestId =
        (request.headers["x-request-id"] as string) || String(request.id);

      const parsed = clientErrorSchema.safeParse(request.body ?? null);
      if (!parsed.success) {
        return reply.status(400).send({
          statusCode: 400,
          error: "Bad Request",
          message: "Invalid client error telemetry payload",
          requestId,
        });
      }

      const payload: ClientErrorInput = parsed.data;
      const kind = normalizeKind(payload.name);

      gatewayClientErrorsTotal.inc({
        app: payload.app,
        kind,
      });

      logger.error("Client runtime error reported", {
        requestId,
        app: payload.app,
        kind,
        errorName: payload.name,
        digest: payload.digest,
        path: payload.path,
        release: payload.release,
        occurredAt: payload.occurredAt,
        message: truncate(redactSensitive(payload.message), 300),
        stack: truncate(redactSensitive(payload.stack), 2000),
        componentStack: truncate(redactSensitive(payload.componentStack), 1000),
        userAgent: truncate(
          typeof request.headers["user-agent"] === "string"
            ? request.headers["user-agent"]
            : undefined,
          300,
        ),
      });

      return reply.status(202).send({
        success: true,
        requestId,
      });
    },
  );
};
