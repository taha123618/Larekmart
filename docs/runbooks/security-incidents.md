# Runbook: Security Alerts

**Alerts:** `BruteForceAuthenticationDetected`, `AuthorizationBypassSpike`,
`RateLimitThresholdBreached`, `FalcoCriticalSecurityEvent`,
`PaymentWebhookSignatureFailureSpike`, `SSRFMetadataAccessAttempt`, `SecretStoreSyncFailure`

## Triage

- Treat `FalcoCriticalSecurityEvent`, `AuthorizationBypassSpike`, `SSRFMetadataAccessAttempt`,
  and `PaymentWebhookSignatureFailureSpike` as potential active incidents: page security on-call
  and preserve logs (Loki/Falco) before any remediation reset.
- Identify source IP/user/route from gateway auth/rate-limit metrics and structured logs
  (`gateway_auth_failures_total`, `gateway_rate_limit_hits_total`).
- Never log or paste tokens, secrets, or PII into incident channels.

## Mitigation

- **Brute force / rate limit**: verify tiered Redis rate limiting is active and keys derive from
  verified identity/trusted IP; block offending identity/IP at edge; confirm Clerk auth health.
- **Authorization bypass**: verify gateway strips client-supplied `x-user-id`/`x-user-role`/
  `x-internal-secret`/`x-session-claims`; confirm a recent deploy didn't weaken header rewriting
  or internal-secret role elevation. Roll back immediately if correlated (`scripts/rollback-deployment.sh`).
- **Webhook signature failures**: confirm Stripe signing secret rotation/status; reject forged
  webhooks (constant-time verification must stay enabled).
- **SSRF metadata attempts**: ensure IMDSv2 required (Karpenter EC2NodeClass sets
  `httpTokens: required`), block egress to 169.254.169.254, inspect media-service fetch flows.
- **SecretStoreSyncFailure**: check External Secrets Operator and secret store connectivity;
  pods may fail to start or run with stale config — restore sync, restart affected deployments.
- **Falco event**: isolate the pod/container per Falco finding, capture forensic data, rotate
  any potentially exposed credentials.

## Verify & follow-up

Attack indicators cease, no unauthorized changes, rotate affected credentials, document findings
in `docs/SECURITY-AUDIT-REPORT.md` follow-ups.

For evidence capture during an active incident follow
[digital-forensics.md](./digital-forensics.md). If ransomware or destructive malware is
suspected, switch to [ransomware-recovery.md](./ransomware-recovery.md) immediately.
