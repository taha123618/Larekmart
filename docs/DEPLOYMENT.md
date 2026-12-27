# Larekmart Production & Staging Deployment Runbook

This runbook outlines standard operating procedures (SOP) for deploying, managing, validating, and rolling back the **Larekmart** microservices platform across Staging and Production environments.

---

## 1. Hosting Architecture & Prerequisites

### 1.1 Compute & Orchestration

- **Kubernetes**: 1.28+ (managed EKS, GKE, AKS, or bare-metal K3s/Rancher).
  - Staging Namespace: `larekmart-staging`
  - Production Namespace: `larekmart`
- **Ingress Controller**: Ingress-NGINX or Traefik with TLS termination via Cert-Manager (`letsencrypt-prod`).
- **Container Registry**: GitHub Container Registry (`ghcr.io/taha123618/larekmart/*`).
  - Pull secret `ghcr-pull-secret` must exist in both target namespaces.

### 1.2 Backing Infrastructure Services

Before deploying application workloads, ensure stateful backing services are provisioned and accessible:

- **PostgreSQL + PgBouncer**: PostgreSQL 16+ fronted by in-cluster PgBouncer (`pgbouncer.larekmart.svc.cluster.local:6432`, transaction pooling) for `product_db`, `inventory_db`, `catalog_db`, `shipping_db`, `user_db`, `media_db`, `payment_db`, `vendor_db`, `seller_db`, `commission_db`, `payout_db`, `support_db`, `chat_db`, `pricing_db`, `promotion_db`, `fraud_db`, `notification_db`, `review_db`, `wishlist_db`.
- **MongoDB**: 7.0+ ReplicaSet (`order_db` with unsharded `OrderIdempotency` + `SagaEarlyAck`, `cart_db` with `expiresAt` TTL).
- **Apache Kafka (KRaft / Strimzi)**: 3.8.0 in dedicated `kafka` namespace (`kafka-cluster-kafka-bootstrap.kafka.svc.cluster.local:9092`, RF=3, `min.insync.replicas=2`).
- **Redis Dual-Plane**: Cache plane (`redis-master:6379`) + isolated `noeviction` + AOF state plane (`redis-state:6380`).
- **OpenSearch**: 2.11+ for product search, autocomplete, and DLQ audit indexing.
- **MinIO / AWS S3**: Object storage (`:9000`) for media uploads and image variants.
- **Resilience & Zero-Trust**: All external `api.larekmart.com` & `/ws` traffic routes exclusively through `larekmart-api-gateway:8080`; 32 PodDisruptionBudgets (`minAvailable: 1–2`) and 29 HorizontalPodAutoscalers (`scaleDown.stabilizationWindowSeconds: 300`) plus KEDA ScaledObjects for Kafka workers.

---

## 2. Environment Variables & Secret Configuration

### 2.1 GitHub Environment Secrets Matrix

Configure the following secrets in GitHub Repository Settings (`Settings -> Environments`):

| Secret Name                         | Scope      | Description                                                  |
| :---------------------------------- | :--------- | :----------------------------------------------------------- |
| `KUBECONFIG_STAGING`                | Staging    | Base64-encoded Kubeconfig credentials for staging cluster    |
| `KUBECONFIG_PRODUCTION`             | Production | Base64-encoded Kubeconfig credentials for production cluster |
| `STAGING_INGRESS_URL`               | Staging    | Base ingress URL (e.g. `https://staging.larekmart.com`)      |
| `PROD_STORE_URL`                    | Production | Storefront URL (e.g. `https://larekmart.com`)                |
| `PROD_API_URL`                      | Production | API Gateway URL (e.g. `https://api.larekmart.com`)           |
| `STAGING_*_DATABASE_URL`            | Staging    | Connection strings for the 6 staging PostgreSQL databases    |
| `PROD_*_DATABASE_URL`               | Production | Connection strings for the 6 production PostgreSQL databases |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Both       | Clerk frontend authentication publishable key                |
| `CLERK_SECRET_KEY`                  | Both       | Clerk backend authentication secret key                      |
| `STRIPE_SECRET_KEY`                 | Both       | Stripe API secret key for payment sessions                   |
| `STRIPE_WEBHOOK_SECRET`             | Both       | Stripe webhook signing secret                                |

### 2.2 Kubernetes Secret Injection

In staging and production namespaces, create the shared secret `larekmart-secrets`:

```bash
kubectl create secret generic larekmart-secrets \
  --namespace larekmart \
  --from-literal=NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY="pk_live_..." \
  --from-literal=CLERK_SECRET_KEY="sk_live_..." \
  --from-literal=STRIPE_SECRET_KEY="sk_live_..." \
  --from-literal=STRIPE_WEBHOOK_SECRET="whsec_..." \
  --from-literal=JWT_SECRET="super-secure-jwt-key" \
  --from-literal=MONGO_URI="mongodb+srv://..." \
  --from-literal=KAFKA_BROKERS="kafka-cluster-kafka-bootstrap.kafka.svc.cluster.local:9092" \
  --from-literal=REDIS_URL="redis://:password@redis-master:6379" \
  --from-literal=REDIS_STATE_URL="redis://redis-state:6380" \
  --from-literal=OPENSEARCH_NODE="http://opensearch-cluster:9200"
```

---

## 3. Database Migration Procedures

Database schemas must always follow the **Expand / Contract** pattern. Zero-downtime rolling updates require backward compatibility:

1. **Expand**: Add new nullable columns, tables, or indexes. Never drop active columns or change types in a forward migration.
2. **Deploy Code**: Deploy application containers that write to both new and old columns or read new schemas.
3. **Contract**: In a subsequent release, remove legacy columns or constraints after all old containers are replaced.

### 3.1 Automated Migrations via CI/CD

Both `.github/workflows/staging.yml` and `.github/workflows/production.yml` run safe database deployments before application containers are rolled out:

```bash
# Prisma deployments (Non-interactive, checks schema engine, rejects drift)
pnpm --filter @repo/product-db db:deploy
pnpm --filter @repo/inventory-db db:deploy
pnpm --filter @repo/catalog-db db:deploy
pnpm --filter @repo/shipping-db db:deploy
pnpm --filter @repo/user-db db:deploy
pnpm --filter @repo/vendor-db db:deploy
pnpm --filter @repo/support-db db:deploy

# Drizzle deployments for microservices
pnpm --filter media-service db:migrate
pnpm --filter commission-service db:deploy
pnpm --filter payout-service db:deploy
```

### 3.2 Manual / Emergency Migration Execution

Use the GitHub Actions manual workflow `.github/workflows/migrate.yml`:

1. Navigate to **Actions** -> **Database Migration Utility**.
2. Select target database (or `all`).
3. Select target environment (`staging` or `production`).
4. Select action (`status` to inspect pending migrations, or `deploy` to execute).
5. Click **Run workflow**.

---

## 4. Staging Deployment Procedure

Staging deployments occur automatically upon push to the `staging` branch:

1. **Code Validation**: Fast-fail gates run lint, format, typecheck, unit tests, Go race checks, Python pytest, and build validation.
2. **Container Build**: Multi-architecture container builds for `base-node`, `api-gateway`, frontends, and all backend microservices, pushed to GHCR with immutable `:${SHA_SHORT}` tags.
3. **Trivy Vulnerability Scan**: All images scanned for CRITICAL and HIGH CVEs.
4. **Database Migration**: Safe Prisma and Drizzle deployments applied to staging database instances.
5. **Kubernetes Rollout**: Kustomize overlay `infrastructure/kubernetes/overlays/staging` applied to namespace `larekmart-staging`.
6. **Synthetic Traffic Verification**: Executes `scripts/verify-staging-traffic.sh https://staging.larekmart.com`. Tests:
   - Frontends (client, admin)
   - API Gateway routing to all 26 backend domain services
   - WebSocket upgrade endpoints
   - CORS and security headers
7. **Rollback**: If any deployment or synthetic health check fails, GitHub Actions triggers `kubectl rollout undo` on all staging deployments automatically.

---

## 5. Production Deployment Procedure

Production deployments follow a gated release process:

### 5.1 Pre-Deployment Steps

1. Ensure all changes have completed verification in `staging`.
2. Create and merge a Pull Request from `staging` into `main`.
3. The merge push triggers `.github/workflows/production.yml`.

### 5.2 Release Stages & Approval Gate

1. **Quality Gates**: Reusable workflow verifies complete monorepo test and build integrity.
2. **Container Image Promotion**: Container images with the immutable commit SHA `${SHA_SHORT}` are tagged with `latest` and `production-${SHA_SHORT}`.
3. **Production Approval Gate**: The pipeline pauses at GitHub Environment `production`. Designated release engineers must review the release diff and approve the execution.
4. **Production DB Migrations**: `migrate-production` applies safe database migrations with `db:deploy`.
5. **Zero-Downtime Rolling Update**:
   - `deploy-production` applies `infrastructure/kubernetes/overlays/production`.
   - Kubernetes runs rolling updates (`maxSurge: 25%`, `maxUnavailable: 0`).
   - Watches rollout status on all 28 deployments for up to 300 seconds.
6. **Live Production Health Verification**:
   - Probes storefront, admin, and core API health routes (`/api/v1/products/health`, `/api/v1/catalog/health`, etc.).

### 5.3 Production Data Plane (Hybrid: In-Cluster ClickHouse + Managed AWS)

The production overlay runs a hybrid data plane defined in `infrastructure/kubernetes/overlays/production/data-external-services.yaml`:

- **Managed AWS via `ExternalName` Services**: `postgres-cluster`, `postgres-replica`, `redis-master`, `opensearch`, and `minio` are replaced with `ExternalName` Services pointing at RDS, ElastiCache, managed OpenSearch, and S3, and their in-cluster StatefulSets are scaled to `replicas: 0`.
- **In-cluster**: ClickHouse and Kafka remain Deployments/StatefulSets inside EKS.
- **Database credentials**: `POSTGRES_USER` is patched to `larekmart_admin` (the RDS master username from `module.database` / `terraform output postgres_admin_username`), and every service `DATABASE_URL` expands `$(POSTGRES_USER)` instead of a hardcoded `postgres` user.
- **Redis TLS**: ElastiCache runs with `transit_encryption_enabled = true`; `REDIS_HOST`, `REDIS_URL`, and `REDIS_CACHE_URL` point directly at the ElastiCache endpoint with `rediss://` (the certificate matches the AWS hostname, not the `redis-master` Service alias). `fraud-service` derives its `/4` URL from `$(REDIS_URL)`.
- **DB bootstrap Job**: `postgres-bootstrap-job.yaml` is an idempotent Job that creates the 20 per-service databases in RDS (which only provisions `larekmart_main`) and best-effort enables pgvector on `recommendation_db`.
- **Managed data-plane metrics**: `redis-metrics-exporter.yaml` deploys a TLS `redis-exporter` Service labeled `app.kubernetes.io/name: redis` so the `redis-master` ServiceMonitor keeps scraping `job="redis"`. Base `data/metrics-exporters.yaml` provides `postgres-exporter`, `pgbouncer-exporter`, `mongodb-exporter`, and `kafka-exporter`.
- **Egress**: `network-policies-external.yaml` allows pod egress to the production VPC CIDR (`10.20.0.0/16`, matching `environments/prod/terraform.tfvars`) on `5432`, `6379`, and `443` for RDS, ElastiCache, OpenSearch, and S3/VPC endpoints.
- **Placeholders**: the hostnames `*.replace-me.*` in `data-external-services.yaml` and `redis-metrics-exporter.yaml` must be replaced with the Terraform outputs `postgres_endpoint`, `postgres_reader_endpoint`, and `redis_primary_endpoint` before the first production sync (mapping table in `infrastructure/terraform/README.md`).
- **Dev/Staging**: both overlays keep the in-cluster data plane (`infrastructure/kubernetes/base/data/`, `:5432`/`:6379`/`:9200`/`:9000`/`:8123`) so preview environments stay self-contained.

```bash
# Confirm the production render resolves ExternalName services and 0-replica StatefulSets
kubectl kustomize infrastructure/kubernetes/overlays/production | grep -E "kind: ExternalName|externalName:|replicas: 0" | head -20
```

---

## 6. Rollback Procedures

### 6.1 Automated Rollback

If a deployment fails readiness probes or health verification during CI/CD execution, the pipeline immediately runs a best-effort rollback across the full workload list and then fails the job if any rollback failed:

```bash
DEPLOYMENTS=(
  larekmart-api-gateway
  client admin seller product-service order-service payment-service auth-service
  analytic-service notification-service search-service inventory-service
  recommendation-service cart-service catalog-service shipping-service
  user-service media-service review-service wishlist-service promotion-service
  tax-service return-service pricing-service vendor-service seller-service
  commission-service payout-service fraud-service support-service chat-service email-service
)
FAILED=0
for dep in "${DEPLOYMENTS[@]}"; do
  if ! kubectl rollout undo deployment/"${dep}" -n larekmart; then
    echo "::error::Rollback failed for deployment/${dep}"
    FAILED=1
  fi
done
[ "${FAILED}" -eq 0 ] || exit 1
```

### 6.2 Manual Immediate Rollback

If an issue is detected after a release has completed successfully:

```bash
# 1. Check revision history
kubectl rollout history deployment/product-service -n larekmart

# 2. Roll back a specific service to the previous revision
kubectl rollout undo deployment/product-service -n larekmart

# 3. Or roll back to a specific known revision number
kubectl rollout undo deployment/product-service -n larekmart --to-revision=2

# 4. Monitor rollout status
kubectl rollout status deployment/product-service -n larekmart
```

### 6.3 Database Rollback Runbook

Prisma does not support automatic down migrations in `db:deploy` to protect data safety. If a migration needs to be rolled back:

1. Write a corrective forward migration (e.g., `pnpm --filter @repo/product-db prisma migrate dev --name rollback_feature`).
2. Deploy the forward migration via `.github/workflows/migrate.yml` or manual CI/CD deployment.
3. In extreme data corruption incidents, restore the pre-migration snapshot from database backups:
   - AWS RDS: Restore Point-in-Time Snapshot.
   - MongoDB Atlas: Restore Continuous Backup Snapshot.

---

## 7. Verification Checklist

Before signing off on any production release:

- [ ] `pnpm format:check` and `pnpm lint` pass cleanly.
- [ ] `pnpm check-types` completes without errors across all 42 monorepo packages.
- [ ] All 27 workspace test suites pass (`pnpm test`).
- [ ] Go analytic + notification tests pass (`go test ./...`, notification also with `-race`).
- [ ] Python recommendation service passes `uv run pytest tests/ -q` (34/34 passing).
- [ ] All container images successfully built and scanned by Trivy without CRITICAL CVEs.
- [ ] Kubernetes manifests validate with `kubectl kustomize infrastructure/kubernetes/overlays/production`.
- [ ] `kubectl kustomize` also succeeds for `base`, `overlays/development`, `overlays/staging`, `cells/overlays/cell-a`, `cells/overlays/cell-b` (with `--load-restrictor=LoadRestrictionsNone`), and `observability/monitoring`.
- [ ] Production `data-external-services.yaml` hostnames are real Terraform outputs (no `*.replace-me.*` placeholders remain, including the `redis-exporter` `REDIS_ADDR`) and `ExternalName` Services resolve to RDS, ElastiCache, OpenSearch and S3.
- [ ] Production `postgres-bootstrap` Job completed and every per-service database exists in RDS (`pgvector` enabled on `recommendation_db`).
- [ ] Observability assets are in sync: `node scripts/verify-slo-and-chaos.mjs` passes (alerts.yml ↔ `prometheusrule-platform.yaml` parity, exporter/ServiceMonitor/NetworkPolicy parity, runbook coverage).
- [ ] Data-plane exporters are scraped: `pg_up`, `pgbouncer_pools_client_waiting_connections`, `mongodb_up`, `redis_up`, and `kafka_consumers` targets are `up` in Prometheus and the matching alerts resolve.
- [ ] Declarative Chaos Mesh manifests validate with `kubectl kustomize infrastructure/chaos/`, and the mixed-traffic drill has a scheduled/recorded run.
- [ ] Production env sets `NODE_ENV=production` and `APP_ENV=production`; `INTERNAL_SERVICE_SECRET` is a real random value (no placeholder); `CLERK_SECRET_KEY` is a real key; `CLERK_JWT_KEY` is configured where direct Bearer tokens are accepted.
- [ ] `TRUST_PROXY` matches the deployment topology (`1` behind the ingress, `false` when directly exposed).
- [ ] All `*_DEV_AUTH_BYPASS` flags are absent or `false`.
- [ ] Horizontal Pod Autoscalers (HPA v2) active for `api-gateway` (3-30 pods), `order-service` (3-25 pods), and `inventory-service` (3-30 pods).
- [ ] Pod Disruption Budgets (PDBs) verified across core services (`minAvailable: 1-2`).
- [ ] Production environment approval granted by authorized reviewer.
- [ ] Zero-downtime rolling update completed across all 26 Kubernetes workloads.
- [ ] Production health check endpoints return HTTP 200.

---

## 8. Hyperscale Delivery, Cells & Multi-Region DR

Production delivery extends the rolling-update runbook above with gated canary, cell isolation, and active-passive regional failover. Confirm these before and after a production release:

### 8.1 Progressive delivery (canary & rollback)

- Argo Rollouts canary manifests live under `infrastructure/kubernetes/delivery`.
- Canary promotion is gated by analysis metrics; failed analysis triggers automated rollback via `scripts/rollback-deployment.sh`.
- Rollback is also available manually for any workload using the immutable image tag (`sha-<commit>`) referenced in the release.
- Full procedure: [PROGRESSIVE-DELIVERY.md](PROGRESSIVE-DELIVERY.md). Validate with `node scripts/verify-progressive-delivery.mjs`.

### 8.2 Cells (M4)

- Cells isolate failure domains per regional deployment; gateway routes requests using `CELLS_ENABLED`, `CELL_ID`, and `CELL_ROUTING_TABLE_PATH`/`CELL_ROUTING_TABLE`.
- The `x-cell-id` header is stripped at ingress and injected from trusted routing state, never accepted from clients.
- Cells reconcile cross-cell state through reconciliation workers and backups before cutover.
- Each cell runs isolated storage (`cell-minio`, `cell-clickhouse` in `infrastructure/kubernetes/cells/base/cell-storage.yaml`) and its own `larekmart-secrets` ExternalSecret from per-cell Vault paths (`overlays/cell-{a,b}/external-secret.yaml`).
- Full architecture: [CELL-ARCHITECTURE.md](CELL-ARCHITECTURE.md). Validate with `node scripts/verify-cells.mjs`.

### 8.3 Multi-region disaster recovery (M5)

- Active-passive topology across `us-east-1` and `eu-west-1`, configured via `REGIONS_ENABLED`, `REGION_ID`, and `REGION_ROUTING_TABLE_PATH`/`REGION_ROUTING_TABLE`.
- The `x-region` header is stripped at ingress and injected by the gateway from trusted regional routing.
- Regional failover uses `scripts/region-failover.sh`; restore validation uses `scripts/backup-restore-drill.sh`.
- Full runbook: [MULTI-REGION-DR.md](MULTI-REGION-DR.md). Validate with `node scripts/verify-multi-region.mjs`.

### 8.4 Evidence honesty

Live-cluster actions (canary runs, failover drills, benchmark measurements, Karpenter provisioning) are not provable statically. Record them under `infrastructure/evidence/` and report unexecuted checks as `runtime-validation-required` per [HYPERSCALE-VALIDATION-EVIDENCE.md](HYPERSCALE-VALIDATION-EVIDENCE.md).
