const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

/**
 * Drop-in wrapper around `fetch` that guarantees every upstream request has an
 * explicit timeout via `AbortSignal.timeout`, preventing hung browser/SSR calls
 * during backend or gateway degradation.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;

  return fetch(input, {
    ...init,
    signal,
  });
}
