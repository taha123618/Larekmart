import type {
  Environment,
  LogEntry,
  LogLevel,
  LogMetadata,
  LoggerOptions,
} from "@repo/types";
import { getMonitoringConfig } from "./config.js";
import { getTraceContext } from "./tracing/context.js";
import { Tracer } from "./tracing/tracer.js";

const LEVEL_WEIGHTS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  fatal: 50,
};

const ANSI_COLORS = {
  reset: "\x1b[0m",
  dim: "\x1b[2m",
  blue: "\x1b[34m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
};

const LEVEL_COLORS: Record<LogLevel, string> = {
  debug: ANSI_COLORS.cyan,
  info: ANSI_COLORS.green,
  warn: ANSI_COLORS.yellow,
  error: ANSI_COLORS.red,
  fatal: ANSI_COLORS.magenta,
};

const REDACTED_VALUE = "[REDACTED]";

// Key deny-list for log metadata and error extras. Matching is case-insensitive
// substring based so camelCase, snake_case, and header-style keys
// (`Authorization`, `x-internal-secret`, `access_token`, `clientSecret`, ...) are covered.
const SENSITIVE_KEY_PATTERN =
  /(password|passwd|pwd|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential|credit[-_]?card|card[-_]?(?:number|num|holder)|cvv|cvc|ssn|signature)/i;

// Key deny-list for personal data (GDPR Art. 5/32): logs must never carry raw PII.
// Bare `name` is intentionally excluded because Error objects use `name` (e.g. "TypeError"),
// which must remain visible for diagnostics; person-name keys are matched explicitly instead.
const PII_KEY_PATTERN =
  /(e[-_]?mail|phone|mobile|msisdn|address|postal[-_]?code|zip[-_]?code|first[-_]?name|last[-_]?name|full[-_]?name|middle[-_]?name|given[-_]?name|family[-_]?name|surname|date[-_]?of[-_]?birth|\bdob\b|passport|national[-_]?id|ip[-_]?address)/i;

export function isPiiLogKey(key: string): boolean {
  return PII_KEY_PATTERN.test(key);
}

export function isSensitiveLogKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key) || PII_KEY_PATTERN.test(key);
}

/**
 * Recursively copies a value into a log-safe structure: serializes BigInt/functions,
 * breaks circular references, and replaces values stored under sensitive keys with
 * "[REDACTED]" so credentials never reach stdout/stderr or the log pipeline.
 */
function sanitizeForLog(obj: unknown, seen = new WeakSet<object>()): unknown {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === "bigint") return obj.toString();
  if (typeof obj === "function")
    return `[Function: ${obj.name || "anonymous"}]`;
  if (typeof obj !== "object") return obj;

  if (seen.has(obj)) return "[Circular]";
  seen.add(obj);

  if (obj instanceof Error) {
    return sanitizeForLog(
      {
        name: obj.name,
        message: obj.message,
        stack: obj.stack,
        ...(obj as unknown as Record<string, unknown>),
      },
      seen,
    );
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeForLog(item, seen));
  }

  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    output[key] = isSensitiveLogKey(key)
      ? REDACTED_VALUE
      : sanitizeForLog(value, seen);
  }
  return output;
}

/**
 * Applies the Logger redaction rules to an arbitrary value (useful for tests and
 * ad-hoc serialization that must match what Logger emits).
 */
export function redactSensitiveData<T>(value: T): T {
  return sanitizeForLog(value) as T;
}

export class Logger {
  public readonly serviceName: string;
  public readonly environment: Environment;
  private minLevel: LogLevel;
  private defaultMetadata: LogMetadata;
  private prettyPrint: boolean;

  constructor(options: LoggerOptions) {
    const config = getMonitoringConfig(options.serviceName, {
      environment: options.environment,
      logLevel: options.minLevel,
      prettyLogs: options.prettyPrint,
    });

    this.serviceName = options.serviceName;
    this.environment = config.environment;
    this.minLevel = options.minLevel ?? config.logLevel;
    this.defaultMetadata = options.defaultMetadata ?? {};
    this.prettyPrint = options.prettyPrint ?? config.prettyLogs;
  }

  public setLevel(level: LogLevel): void {
    this.minLevel = level;
  }

  public getLevel(): LogLevel {
    return this.minLevel;
  }

  public child(extraMetadata: LogMetadata = {}): Logger {
    return new Logger({
      serviceName: this.serviceName,
      environment: this.environment,
      minLevel: this.minLevel,
      prettyPrint: this.prettyPrint,
      defaultMetadata: {
        ...this.defaultMetadata,
        ...extraMetadata,
      },
    });
  }

  public debug(message: string, metadata?: LogMetadata): void {
    this.write("debug", message, metadata);
  }

  public info(message: string, metadata?: LogMetadata): void {
    this.write("info", message, metadata);
  }

  public warn(message: string, metadata?: LogMetadata, error?: Error): void {
    this.write("warn", message, metadata, error);
  }

  public error(
    message: string,
    errorOrMetadata?: Error | unknown,
    maybeMetadata?: LogMetadata,
  ): void {
    let err: Error | undefined;
    let meta: LogMetadata | undefined = maybeMetadata;

    if (errorOrMetadata instanceof Error) {
      err = errorOrMetadata;
    } else if (
      errorOrMetadata &&
      typeof errorOrMetadata === "object" &&
      !maybeMetadata
    ) {
      const record = errorOrMetadata as Record<string, unknown>;
      if (record.error instanceof Error) {
        err = record.error;
      } else if (typeof record.error === "string") {
        err = new Error(record.error);
      } else if (typeof record.message === "string") {
        err = new Error(record.message);
      }
      meta = errorOrMetadata as LogMetadata;
    } else if (errorOrMetadata !== undefined && errorOrMetadata !== null) {
      err = new Error(String(errorOrMetadata));
    }

    this.write("error", message, meta, err);
  }

  public fatal(
    message: string,
    errorOrMetadata?: Error | unknown,
    maybeMetadata?: LogMetadata,
  ): void {
    let err: Error | undefined;
    let meta: LogMetadata | undefined = maybeMetadata;

    if (errorOrMetadata instanceof Error) {
      err = errorOrMetadata;
    } else if (
      errorOrMetadata &&
      typeof errorOrMetadata === "object" &&
      !maybeMetadata
    ) {
      const record = errorOrMetadata as Record<string, unknown>;
      if (record.error instanceof Error) {
        err = record.error;
      } else if (typeof record.error === "string") {
        err = new Error(record.error);
      } else if (typeof record.message === "string") {
        err = new Error(record.message);
      }
      meta = errorOrMetadata as LogMetadata;
    } else if (errorOrMetadata !== undefined && errorOrMetadata !== null) {
      err = new Error(String(errorOrMetadata));
    }

    this.write("fatal", message, meta, err);
  }

  private write(
    level: LogLevel,
    message: string,
    metadata?: LogMetadata,
    error?: Error,
  ): void {
    if (LEVEL_WEIGHTS[level] < LEVEL_WEIGHTS[this.minLevel]) {
      return;
    }

    const mergedMetadata = {
      ...this.defaultMetadata,
      ...metadata,
    };

    const activeTrace = getTraceContext();
    const traceId =
      (typeof mergedMetadata.traceId === "string"
        ? mergedMetadata.traceId
        : undefined) || activeTrace?.traceId;
    const spanId =
      (typeof mergedMetadata.spanId === "string"
        ? mergedMetadata.spanId
        : undefined) || activeTrace?.spanId;
    const correlationId =
      typeof mergedMetadata.correlationId === "string"
        ? mergedMetadata.correlationId
        : activeTrace?.correlationId;
    const requestId =
      typeof mergedMetadata.requestId === "string"
        ? mergedMetadata.requestId
        : undefined;
    const userId =
      typeof mergedMetadata.userId === "string"
        ? mergedMetadata.userId
        : undefined;

    // Clean extracted top-level identifiers from nested metadata
    if (traceId) delete mergedMetadata.traceId;
    if (spanId) delete mergedMetadata.spanId;
    if (correlationId) delete mergedMetadata.correlationId;
    if (requestId) delete mergedMetadata.requestId;
    if (userId) delete mergedMetadata.userId;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      service: this.serviceName,
      environment: this.environment,
      ...(traceId && { traceId }),
      ...(spanId && { spanId }),
      ...(correlationId && { correlationId }),
      ...(requestId && { requestId }),
      ...(userId && { userId }),
      ...(Object.keys(mergedMetadata).length > 0 && {
        metadata: sanitizeForLog(mergedMetadata) as LogMetadata,
      }),
      ...(error && {
        error: sanitizeForLog({
          name: error.name,
          message: error.message,
          stack: error.stack,
          ...(error as unknown as Record<string, unknown>),
        }) as NonNullable<LogEntry["error"]>,
      }),
    };

    if (this.prettyPrint) {
      this.writePretty(entry);
    } else {
      this.writeJson(entry);
    }
  }

  private writeJson(entry: LogEntry): void {
    const output = JSON.stringify(entry);
    if (entry.level === "error" || entry.level === "fatal") {
      process.stderr.write(`${output}\n`);
    } else {
      process.stdout.write(`${output}\n`);
    }
  }

  private writePretty(entry: LogEntry): void {
    const color = LEVEL_COLORS[entry.level] || ANSI_COLORS.reset;
    const levelStr = `${color}[${entry.level.toUpperCase().padEnd(5)}]${ANSI_COLORS.reset}`;
    const timeStr = `${ANSI_COLORS.dim}${entry.timestamp.split("T")[1]?.replace("Z", "") || entry.timestamp}${ANSI_COLORS.reset}`;
    const serviceStr = `${ANSI_COLORS.dim}[${entry.service}]${ANSI_COLORS.reset}`;

    let reqCtx = "";
    if (entry.traceId) reqCtx += ` [trace:${entry.traceId.slice(0, 8)}]`;
    if (entry.requestId) reqCtx += ` [req:${entry.requestId.slice(0, 8)}]`;
    if (entry.userId) reqCtx += ` [user:${entry.userId}]`;

    const line = `${timeStr} ${levelStr} ${serviceStr}${reqCtx} ${entry.message}`;

    if (entry.level === "error" || entry.level === "fatal") {
      console.error(line);
      if (entry.error?.stack) {
        console.error(
          `${ANSI_COLORS.red}${entry.error.stack}${ANSI_COLORS.reset}`,
        );
      } else if (entry.metadata && Object.keys(entry.metadata).length > 0) {
        console.error(entry.metadata);
      }
    } else if (entry.level === "warn") {
      console.warn(line);
      if (entry.metadata && Object.keys(entry.metadata).length > 0) {
        console.warn(entry.metadata);
      }
    } else {
      console.log(line);
      if (entry.metadata && Object.keys(entry.metadata).length > 0) {
        console.log(entry.metadata);
      }
    }
  }
}

/**
 * Creates a structured logger instance for a given service and auto-bootstraps
 * the OpenTelemetry Tracer with the service identity.
 */
export function createLogger(
  serviceName: string,
  options: Partial<LoggerOptions> = {},
): Logger {
  if (serviceName && serviceName !== "unknown-service") {
    Tracer.getInstance().init({ serviceName });
  }

  return new Logger({
    serviceName,
    ...options,
  });
}
