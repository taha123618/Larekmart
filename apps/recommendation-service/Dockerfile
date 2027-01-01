# ==============================================================================
# Larekmart - Recommendation Service (Python + uv) Dockerfile
# Hardened build adhering to Docker Hardened Images (DHI) standards.
# ==============================================================================

ARG BASE_IMAGE=ghcr.io/astral-sh/uv:python3.12-bookworm-slim
# For enterprise DHI environments: docker build --build-arg BASE_IMAGE=dhi.io/python:3.12 .

# Stage 1: Development environment (hot-reload, dev dependencies; never used in production)
FROM ${BASE_IMAGE} AS development

WORKDIR /app

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PYTHONUNBUFFERED=1 \
    UV_HTTP_TIMEOUT=120 \
    PORT=8008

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

EXPOSE 8008

# app/ is bind-mounted by docker-compose.dev.yml; --reload restarts on change
CMD ["/app/.venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8008", "--reload"]

# Stage 2: Minimal hardened production runner
FROM ${BASE_IMAGE} AS runner

WORKDIR /app

# Security: apply latest Debian security patches
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get upgrade -y -o Dpkg::Options::="--force-confold" -o Dpkg::Options::="--force-confdef" && \
    rm -rf /var/lib/apt/lists/*

# Enable bytecode compilation and unbuffered logging
ENV UV_COMPILE_BYTECODE=1
ENV UV_LINK_MODE=copy
ENV PYTHONUNBUFFERED=1
ENV UV_HTTP_TIMEOUT=120

# Security: Create unprivileged application user
RUN groupadd -g 1001 pygroup && \
    useradd -u 1001 -g pygroup -m -s /bin/bash appuser

# Copy dependency files first for layer caching
COPY pyproject.toml uv.lock ./

# Install dependencies using uv with cache mount
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-project

# Copy application source code with ownership directly
COPY --chown=appuser:pygroup . .

# Sync project with cache mount
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev

USER appuser

EXPOSE 8008

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD uv run --no-sync python -c "import urllib.request; urllib.request.urlopen('http://localhost:8008/health', timeout=4)" || exit 1
CMD ["uv", "run", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8008"]
