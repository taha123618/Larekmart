# Client Error Telemetry Runbook

Covers the synthetic frontend error-tracking alert:

- `ClientErrorRateHigh`

## How client error tracking works

1. **Browser capture**: Next.js error boundaries in the Customer Storefront (`apps/client/src/app/error.tsx`, `global-error.tsx`) and Admin Dashboard (`apps/admin/src/app/error.tsx`, `global-error.tsx`, `(dashboard)/error.tsx`) call `reportClientError` / `reportAdminError`.
2. **Deduplicated transport**: `report-client-error.ts` dedupes by error name + message, caps at 20 reports per browser session, truncates oversized fields, and POSTs JSON (`keepalive`, no credentials) to `/api/v1/telemetry/client-errors`.
3. **Gateway ingest**: `apps/api-gateway/src/routing/client-errors.routes.ts` strictly validates the payload (32 KB body limit), strips bearer tokens/JWTs from message, stack, and component stack, increments `gateway_client_errors_total{app,kind}`, and logs a structured error (`Client runtime error reported`) with request correlation ID.
4. **Rate limit**: `/telemetry` routes use the `TELEMETRY` policy (30 requests / minute / client IP).

## Alert

`ClientErrorRateHigh` fires when `sum by (app) (rate(gateway_client_errors_total[5m])) > 5` for 10 minutes.

## Diagnosis

1. Group errors by application and kind in Prometheus:
   ```promql
   sum by (app, kind) (rate(gateway_client_errors_total[10m]))
   ```
2. Find the underlying stack traces in Loki / gateway logs:
   ```logql
   {service="api-gateway"} |= "Client runtime error reported" | json
   ```
   Filter by `app`, `kind`, `release`, and `path` to isolate the failing route.
3. Compare the `release` field and the first occurrence timestamp against recent deployments:
   ```bash
   kubectl rollout history deployment/client -n larekmart
   kubectl rollout history deployment/admin -n larekmart
   ```
4. Check whether the error correlates with a gateway upstream outage (look for 5xx spikes in `gateway_requests_total`) or a bad API contract change.

## Remediation

| Signal                                              | Action                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Spike starts right after a frontend deploy          | Roll back the client/admin image tag (`kubectl rollout undo deployment/<app> -n larekmart`) or hotfix.  |
| Errors concentrated on one path/component           | Fix the null check or data handling in the component and ship a patch release.                          |
| Errors follow upstream 5xx or malformed payloads    | Follow `high-error-rate.md` for the failing backend service and verify the response contract.           |
| Single noisy browser/extension causing the spike    | Confirm the `userAgent`/`path` distribution; the gateway rate limit caps abusive clients automatically. |
| Errors from an unsupported old release still cached | Verify the error boundary reset flow and confirm users receive the new build on next navigation.        |

## Verify

- `sum by (app) (rate(gateway_client_errors_total[5m]))` returns below threshold after remediation.
- Gateway logs for the new release show no repeating `Client runtime error reported` entries for the affected path.
- Storefront pages load without hitting the error boundary in a smoke test.
