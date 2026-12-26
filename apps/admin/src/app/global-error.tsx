"use client";

import { useEffect } from "react";
import { reportAdminError } from "@/lib/report-client-error";

/**
 * Last-resort boundary for failures in the admin root layout itself.
 * Must render its own <html> and <body>, so styles are kept inline.
 */
export default function AdminGlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportAdminError(error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0b1120",
          color: "#e2e8f0",
          fontFamily:
            "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
          padding: "24px",
        }}
      >
        <main
          role="alert"
          aria-live="assertive"
          style={{
            maxWidth: "480px",
            width: "100%",
            textAlign: "center",
            background: "#111827",
            border: "1px solid #1f2937",
            borderRadius: "24px",
            padding: "32px",
          }}
        >
          <h1 style={{ fontSize: "22px", margin: "0 0 12px" }}>
            Admin console is temporarily unavailable
          </h1>
          <p style={{ fontSize: "14px", color: "#94a3b8", margin: "0 0 24px" }}>
            A critical error prevented the admin console from rendering. The
            incident has been reported to telemetry.
          </p>
          <button
            type="button"
            onClick={() => reset()}
            style={{
              padding: "10px 20px",
              borderRadius: "12px",
              border: "none",
              background: "#6366f1",
              color: "#ffffff",
              fontSize: "14px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Reload
          </button>
        </main>
      </body>
    </html>
  );
}
