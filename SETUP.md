# Larekmart — Local Setup

The only supported way to run the full stack locally is the root compose
project. Everything below assumes a Docker host (Docker Desktop or a Linux
daemon); the repo itself contains no runnable daemon.

## 1. Environment files (required, none are committed)

Every service loads its configuration with `env_file: ./apps/<name>/.env`
in `docker-compose.yml`. None of these `.env` files are in git — a fresh
clone will fail to start until they exist. 22 workspaces need one
(19 backend services + api-gateway + client + admin), plus the root `.env`:

```bash
pnpm run env:setup   # runs scripts/setup-env.js
```

The script copies every `.env.example` (root, `apps/*`, `packages/*`) to a
sibling `.env` if missing. It never merges: if a workspace gains a new
variable later, delete that workspace's `.env` and re-run, or diff it
against its `.env.example` by hand.

Note: `media-worker` and `media-cleanup` reuse `apps/media-service/.env`,
so 24 `env_file:` references resolve to 22 files.

## 2. Start the stack (single supported command)

```bash
docker compose up -d --build
```

## 2a. Development & Staging Overlays

- Hot-reload dev mode (bind-mounted source dirs):
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d
  ```
- Immutable staging mode (pinned images, no source mount):
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d --no-build
  ```

The root `docker-compose.yml` `include:`s the observability, security,
rootprint, traefik, dozzle, caddy, cdc, schema-registry, tier1-db, and mlops
files, so this one command starts databases, Kafka, all services, all
frontends, MLflow, and Prometheus/Grafana/Loki/Promtail under the single
project `larekmart` on `larekmart-network`.

Do NOT also run `pnpm monitoring:up`
(`docker compose -f docker-compose.observability.yml up -d`). It creates a
second compose project with duplicate `container_name`s
(`larekmart-grafana`, `larekmart-loki`, `larekmart-promtail`), one of the
two copies fails to start, and Grafana shows "No data".

## 3. MinIO bucket initializer & key local ports

`docker-compose.rootprint.yml` uses `cgr.dev/chainguard/minio-client:latest`
for `minio-init-buckets` (a maintained, non-deprecated MinIO client image), so
`docker compose up -d --build` pulls and provisions the `quickwit-indexes`,
`quickwit-metastore`, and `media` buckets automatically.

Key loopback ports bound to `127.0.0.1` by default:

- Customer Storefront (`client`): `http://localhost:3002`
- Admin Dashboard (`admin`): `http://localhost:3003`
- Seller Portal (`seller`): `http://localhost:3004`
- API Gateway (`api-gateway`): `http://localhost:8090`
- Kafka UI (`kafka-ui`): `http://localhost:8080`
- Grafana (`grafana`): `http://localhost:3001`
- MLflow Tracking UI (`mlflow-server`): `http://localhost:5001` (MinIO S3 `9002`, Console `9003`)
- Rootprint Log UI (`rootprint`): `http://localhost:8282` (MinIO API `9010`, Console `9001`)

## 4. Verify logs are flowing

Run these on the Docker host after startup:

```bash
# 1. Everything should be on the one shared network
docker network inspect larekmart-network \
  --format '{{range .Containers}}{{.Name}} {{end}}'

# 2. Promtail should show the docker_sd job tailing containers, no errors
docker logs larekmart-promtail 2>&1 | tail -50

# 3. Loki should expose the labels set by promtail.yml
#    (expected: container, service, project, stream, job)
curl -s http://localhost:3100/loki/api/v1/labels

# 4. Every application container should appear as a label value
curl -s 'http://localhost:3100/loki/api/v1/label/container/values'
```

Expected noise on first start: Promtail replays any pre-existing container
log backlog, and Loki rejects entries older than 7 days
(`reject_old_samples_max_age: 168h` in `loki.yml`) with HTTP 400
"timestamp too old". A burst of 400s right after the first start is
expected backlog rejection, not a failure — new log lines flow normally.
The `larekmart_promtail_positions` volume keeps Promtail's read positions
across container recreation, so the replay only happens when that volume
is new or has been removed.

In Grafana (http://localhost:3001), the "Larekmart — Service Health"
dashboard has an "Application Logs (Loki)" panel backed by
`{job="larekmart"}`, and the same query works in Explore.

## Environment Variables & Hyperscale Verification

- `pnpm setup:env` (`scripts/setup-env.js`) creates missing `.env` files from each workspace's `.env.example`. It does not merge keys into `.env` files that already exist. After pulling changes that add variables, add the new keys to your existing `.env` files append-only without overwriting or printing existing values; see `docs/DEVELOPMENT.md`.
- Hyperscale variables live in the same files: Redis stock shards (`REDIS_STOCK_SHARD_URLS`, `REDIS_STOCK_SHARD_WEIGHTS`), Redis Sentinel state plane (`REDIS_STATE_SENTINELS`, `REDIS_STATE_SENTINEL_NAME`, `REDIS_STATE_SENTINEL_PASSWORD`), Prisma pool limits (`PRISMA_CONNECTION_LIMIT`, `PRISMA_POOL_TIMEOUT` on `*-db` packages), Kafka tiered retention (`KAFKA_*_RETENTION_MS`), and gateway topology flags (`CELLS_ENABLED`, `REGIONS_ENABLED` and routing tables).
- To validate the M1–M6 infrastructure and docs locally without a cluster, run the static gates listed in `README.md` ("Hyperscale static verification gates") or `AGENTS.md § 4.7`. Runtime-only drills remain `runtime-validation-required` unless executed on a live cluster.
