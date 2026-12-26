"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, Home, RefreshCw } from "lucide-react";
import { reportAdminError } from "@/lib/report-client-error";

export default function AdminRootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Admin root error boundary caught:", error);
    reportAdminError(error);
  }, [error]);

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="min-h-screen flex items-center justify-center bg-background text-foreground px-4 py-12"
    >
      <div className="max-w-lg w-full bg-card text-card-foreground rounded-2xl shadow-xl border border-border/60 p-8 text-center space-y-6">
        <div className="mx-auto w-16 h-16 rounded-full bg-rose-500/10 flex items-center justify-center text-rose-600 dark:text-rose-400 border border-rose-500/20">
          <AlertTriangle className="w-8 h-8" aria-hidden="true" />
        </div>

        <div>
          <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20">
            Runtime Error
          </span>
          <h1 className="text-2xl font-bold tracking-tight text-foreground mt-3">
            Something went wrong
          </h1>
          <p className="text-sm text-muted-foreground mt-2">
            The admin console encountered an unexpected error. The incident has
            been reported to telemetry. Try reloading, or return to the
            dashboard.
          </p>
          {error?.digest && (
            <p className="font-mono text-[11px] text-muted-foreground/70 mt-2 break-all">
              Reference: {error.digest}
            </p>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex w-full sm:w-auto items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            Try Again
          </button>
          <Link
            href="/"
            className="inline-flex w-full sm:w-auto items-center justify-center gap-2 px-5 py-2.5 rounded-xl border border-border/60 text-sm font-semibold cursor-pointer"
          >
            <Home className="w-4 h-4" aria-hidden="true" />
            Return to Dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
