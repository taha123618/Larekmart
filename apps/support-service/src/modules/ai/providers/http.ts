import { AiProviderError, type AiProviderKind } from "./ai-provider.types.js";

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export function backoffDelay(attempt: number, baseDelayMs = 150): number {
  return Math.min(baseDelayMs * 2 ** attempt, 1_500);
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return "request timed out";
    }
    return error.message;
  }
  return "unknown error";
}

export interface JsonRequestOptions {
  provider: AiProviderKind;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  maxRetries: number;
  baseDelayMs?: number;
}

/**
 * Performs a JSON POST with bounded exponential-backoff retries on retryable
 * HTTP statuses and transient network/timeout failures. Provider error bodies
 * are drained but never logged or surfaced to callers, to avoid leaking
 * provider-side diagnostics or upstream secrets.
 */
export async function postJsonWithRetry<T>(
  options: JsonRequestOptions,
): Promise<T> {
  const attempts = Math.max(0, options.maxRetries) + 1;
  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(options.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...options.headers,
        },
        body: JSON.stringify(options.body),
        signal: AbortSignal.timeout(options.timeoutMs),
      });

      if (!response.ok) {
        await response.text().catch(() => "");
        const retryable = isRetryableStatus(response.status);
        const err = new AiProviderError(
          `Provider ${options.provider} returned HTTP ${response.status}`,
          options.provider,
          response.status,
          retryable,
        );
        if (!retryable || attempt === attempts - 1) throw err;
        lastError = err;
        await sleep(backoffDelay(attempt, options.baseDelayMs));
        continue;
      }

      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof AiProviderError && !error.retryable) throw error;
      if (attempt === attempts - 1) {
        if (error instanceof AiProviderError) throw error;
        throw new AiProviderError(
          `Provider ${options.provider} request failed: ${describeError(error)}`,
          options.provider,
          undefined,
          true,
        );
      }
      lastError = error;
      await sleep(backoffDelay(attempt, options.baseDelayMs));
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Provider ${options.provider} request failed`);
}
