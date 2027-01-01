# ==============================================================================
# Larekmart - Fraud Detection Service (Python + uv) Dockerfile
# Hardened multi-stage container adhering to Docker Hardened Images standards.
# ==============================================================================

ARG BASE_IMAGE=ghcr.io/astral-sh/uv:python3.12-bookworm-slim

# Stage 1: Development environment (hot-reload, dev dependencies; never used in production)
FROM ${BASE_IMAGE} AS development

WORKDIR /app

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PYTHONUNBUFFERED=1 \
    UV_HTTP_TIMEOUT=120 \
    PORT=8024

RUN apt-get update && \
    apt-get install -y --no-install-recommends curl wget && \
    rm -rf /var/lib/apt/lists/*

# Security: Run as unprivileged application user
RUN groupadd -g 1001 pygroup && \
    useradd -u 1001 -g pygroup -m -s /bin/bash appuser

COPY pyproject.toml uv.lock* ./

RUN --mount=type=cache,target=/root/.cache/uv \
    if [ -f uv.lock ]; then \
      uv sync --frozen --no-install-project; \
    else \
      uv sync --no-install-project; \
    fi

COPY --chown=appuser:pygroup . .

# Development install keeps dev dependencies (pytest, ruff, etc.)
RUN --mount=type=cache,target=/root/.cache/uv \
    if [ -f uv.lock ]; then \
      uv sync --frozen; \
    else \
      uv sync; \
    fi

USER appuser

EXPOSE 8024

# app/ is bind-mounted by docker-compose.dev.yml; --reload restarts on change
CMD ["/app/.venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8024", "--reload"]

# Stage 2: Minimal hardened production runner
FROM ${BASE_IMAGE} AS runner

WORKDIR /app

ENV UV_COMPILE_BYTECODE=1
ENV UV_LINK_MODE=copy
ENV PYTHONUNBUFFERED=1
ENV UV_HTTP_TIMEOUT=120
ENV PORT=8024
ENV PATH="/app/.venv/bin:$PATH"

# Security: apply latest Debian security patches before installing runtime tools
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get upgrade -y -o Dpkg::Options::="--force-confold" -o Dpkg::Options::="--force-confdef" && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends curl wget && \
    rm -rf /var/lib/apt/lists/*

RUN groupadd -g 1001 pygroup && \
    useradd -u 1001 -g pygroup -m -s /bin/bash appuser

COPY pyproject.toml uv.lock* ./

RUN --mount=type=cache,target=/root/.cache/uv \
    if [ -f uv.lock ]; then \
      uv sync --frozen --no-dev --no-install-project; \
    else \
      uv sync --no-dev --no-install-project; \
    fi

COPY --chown=appuser:pygroup . .

RUN --mount=type=cache,target=/root/.cache/uv \
    if [ -f uv.lock ]; then \
      uv sync --frozen --no-dev; \
    else \
      uv sync --no-dev; \
    fi

USER appuser

EXPOSE 8024

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:8024/health || exit 1
CMD ["/app/.venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8024"]

