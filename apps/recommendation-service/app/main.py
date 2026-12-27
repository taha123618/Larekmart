import sys
from pathlib import Path

# Ensure root directory is on sys.path when invoked via `fastapi dev app/main.py`
_project_root = str(Path(__file__).resolve().parent.parent)
if _project_root not in sys.path:
    sys.path.insert(0, _project_root)

import time
from typing import Any
import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware

from app.api.routes import analytics, experiments, health, interactions, mlops, products, recommendations, users
from app.cache.redis import get_redis_cache
from app.core.config import get_settings
from app.core.errors import register_exception_handlers
from app.core.logging import configure_logging, get_logger
from app.core.security import add_security_headers
from app.core.telemetry import setup_telemetry
from app.db.session import engine
from app.messaging.consumers.event_consumer import register_all_consumers
from app.messaging.kafka import kafka_manager
from app.messaging.publishers.event_publisher import kafka_producer, start_recommendation_outbox_relay
from app.mlops.runtime import runtime_state
from app.observability.metrics import (
    ML_INFERENCE_LATENCY_SECONDS,
    ML_INFERENCE_TOTAL,
    RECOMMENDATION_REQUEST_DURATION_SECONDS,
    RECOMMENDATION_REQUESTS_TOTAL,
)

logger = get_logger("main")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    settings = get_settings()
    configure_logging()
    logger.info("service_starting", service=settings.app_name, env=settings.app_env)

    # Initialize OpenTelemetry instrumentation
    setup_telemetry(app)

    # Pre-ping Redis cache
    cache = get_redis_cache()
    try:
        await cache.ping()
        logger.info("redis_connected")
    except Exception as exc:
        logger.warning("redis_connection_warning", error=str(exc))

    # Register and start Kafka consumer and producer
    register_all_consumers()
    try:
        await kafka_manager.start()
        await kafka_producer.start()
    except Exception as exc:
        logger.warning("kafka_start_warning", error=str(exc))

    try:
        await start_recommendation_outbox_relay()
    except Exception as exc:
        logger.warning("outbox_relay_start_warning", error=str(exc))

    yield

    # Teardown
    logger.info("service_shutting_down")
    await kafka_manager.stop()
    await kafka_producer.stop()
    await cache.close()
    await engine.dispose()
    logger.info("service_shutdown_complete")


def create_app() -> FastAPI:
    settings = get_settings()

    app = FastAPI(
        title="Larekmart Recommendation Service",
        description="Personalized, collaborative, content-based, and vector similarity recommendation platform",
        version="1.0.0",
        docs_url="/docs" if settings.app_env != "production" else None,
        redoc_url="/redoc" if settings.app_env != "production" else None,
        lifespan=lifespan,
    )

    # Request ID and Metrics Middleware
    class ObservabilityMiddleware(BaseHTTPMiddleware):
        async def dispatch(self, request: Request, call_next: Any) -> Response:  # type: ignore[name-defined]
            request_id = request.headers.get("x-request-id", str(uuid.uuid4()))
            start_time = time.perf_counter()

            # Process request
            response: Response = await call_next(request)

            duration = time.perf_counter() - start_time
            path = request.url.path
            status_code = str(response.status_code)

            # Record Prometheus metrics for HTTP requests
            if path.startswith("/api/v1/recommendations"):
                endpoint_label = path.split("/")[-1] or "recommendations"
                rec_type = endpoint_label
                RECOMMENDATION_REQUESTS_TOTAL.labels(
                    endpoint=endpoint_label,
                    recommendation_type=rec_type,
                    status=status_code,
                ).inc()
                RECOMMENDATION_REQUEST_DURATION_SECONDS.labels(
                    endpoint=endpoint_label,
                    recommendation_type=rec_type,
                ).observe(duration)

                # ML inference telemetry (exclude MLOps control-plane endpoints)
                if "/mlops/" not in path:
                    runtime_state.record_inference(duration)
                    ML_INFERENCE_LATENCY_SECONDS.labels(
                        service="recommendation-service", endpoint=endpoint_label
                    ).observe(duration)
                    ML_INFERENCE_TOTAL.labels(
                        service="recommendation-service",
                        endpoint=endpoint_label,
                        status=status_code,
                    ).inc()

            response.headers["x-request-id"] = request_id
            add_security_headers(response)
            return response

    app.add_middleware(ObservabilityMiddleware)

    # CORS configuration - added last so it becomes outermost middleware in ASGI stack
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Exception Handlers
    register_exception_handlers(app)

    # Register Routers
    app.include_router(health.router)
    app.include_router(recommendations.router)
    app.include_router(products.router)
    app.include_router(users.router)
    app.include_router(interactions.router)
    app.include_router(analytics.router)
    app.include_router(mlops.router)
    app.include_router(experiments.router)

    return app


app = create_app()
