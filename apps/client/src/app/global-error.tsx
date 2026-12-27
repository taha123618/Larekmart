"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/report-client-error";

/**
 * Last-resort boundary for failures in the root layout itself.
 * Must render its own <html> and <body>, so styles are kept inline.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportClientError(error);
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
          background: "#090d16",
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
            background: "#0f172a",
            border: "1px solid #1e293b",
            borderRadius: "24px",
            padding: "32px",
          }}
        >
          <h1 style={{ fontSize: "22px", margin: "0 0 12px" }}>
            Larekmart is temporarily unavailable
          </h1>
          <p style={{ fontSize: "14px", color: "#94a3b8", margin: "0 0 24px" }}>
            A critical error prevented the storefront from rendering. Please
            reload the page or try again in a moment.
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
