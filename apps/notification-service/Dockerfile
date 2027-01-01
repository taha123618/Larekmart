# ==============================================================================
# Larekmart - Notification Service (Go) Dockerfile
# Hardened multi-stage build adhering to Docker Hardened Images (DHI) standards.
# ==============================================================================

ARG BUILDER_IMAGE=golang:1.26-alpine
ARG RUNNER_IMAGE=alpine:3.25
# For enterprise DHI environments:
#   docker build --build-arg BUILDER_IMAGE=dhi.io/golang:1.26 --build-arg RUNNER_IMAGE=dhi.io/alpine:3.25 .

# Stage 1: Build static binary
FROM ${BUILDER_IMAGE} AS builder

ENV GOTOOLCHAIN=auto

WORKDIR /src

# Install CA certs and build tools
RUN apk add --no-cache ca-certificates git

# Cache go modules
COPY go.mod go.sum* ./
RUN go mod download

# Copy source
COPY . .

# Build static binary
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /bin/notification ./cmd/notification/main.go

# Stage 2: Development environment (hot-reload; never used in production)
FROM ${BUILDER_IMAGE} AS development

ENV GOTOOLCHAIN=auto \
    GOPATH=/go \
    GOCACHE=/tmp/go-build \
    CGO_ENABLED=0

WORKDIR /src

RUN apk add --no-cache ca-certificates git

COPY go.mod go.sum* ./
RUN go mod download

COPY . .

# Security: Run as unprivileged system user with a writable Go build cache
RUN addgroup -S appgroup && adduser -S appuser -G appgroup && \
    chown -R appuser:appgroup /src && \
    mkdir -p /tmp/go-build && chown appuser:appgroup /tmp/go-build

USER appuser

EXPOSE 8005

# The service directory is bind-mounted at /src by docker-compose.dev.yml
CMD ["go", "run", "./cmd/notification/main.go"]

# Stage 3: Minimal hardened runtime
FROM ${RUNNER_IMAGE} AS runner

RUN apk upgrade --no-cache && \
    apk add --no-cache ca-certificates tzdata

# Security: Run as unprivileged system user
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

WORKDIR /app

COPY --from=builder --chown=appuser:appgroup /bin/notification /app/notification
COPY --from=builder --chown=appuser:appgroup /src/migrations /app/migrations

USER appuser

EXPOSE 8005

ENV APP_ENV=production \
    HTTP_PORT=8005

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:8005/health || exit 1
ENTRYPOINT ["/app/notification"]
