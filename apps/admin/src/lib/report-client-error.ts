/**
 * First-party admin console error reporter.
 * Sends runtime errors caught by Next.js error boundaries to the API Gateway
 * telemetry ingest endpoint (`POST /api/v1/telemetry/client-errors`).
 */

export type AdminErrorReportOptions = {
  componentStack?: string | null;
  release?: string;
};

const MAX_REPORTS_PER_SESSION = 20;
const reportedKeys = new Set<string>();
let reportCount = 0;
let reportingDisabled = false;

export function reportAdminError(
  error: Error & { digest?: string },
  options: AdminErrorReportOptions = {},
): void {
  if (typeof window === "undefined" || reportingDisabled) return;

  const message = (error?.message || "Unknown admin error").slice(0, 1000);
  const name = (error?.name || "Error").slice(0, 200);
  const dedupeKey = `${name}:${message}`.slice(0, 240);

  if (reportedKeys.has(dedupeKey)) return;
  if (reportCount >= MAX_REPORTS_PER_SESSION) return;

  reportedKeys.add(dedupeKey);
  reportCount += 1;

  const payload = {
    app: "admin",
    message,
    name,
    stack: error?.stack ? error.stack.slice(0, 8000) : undefined,
    componentStack: options.componentStack
      ? options.componentStack.slice(0, 8000)
      : undefined,
    digest: error?.digest ? String(error.digest).slice(0, 200) : undefined,
    path: window.location.pathname.slice(0, 500),
    release: options.release?.slice(0, 100),
    occurredAt: new Date().toISOString(),
  };

  try {
    void fetch("/api/v1/telemetry/client-errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
      credentials: "omit",
    }).catch(() => {
      reportingDisabled = true;
    });
  } catch {
    reportingDisabled = true;
  }
}
