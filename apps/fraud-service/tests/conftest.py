import os
import pytest
from httpx import ASGITransport, AsyncClient
from app.kafka.producer import stop_kafka_producer
from app.main import app
from app.redis.velocity import velocity_tracker

# Ensure test environment
os.environ["APP_ENV"] = "test"
os.environ["KAFKA_ENABLED"] = "false"
os.environ["INTERNAL_SERVICE_SECRET"] = "test-internal-secret-12345"


@pytest.fixture(autouse=True)
async def reset_resources():
    """Resets velocity counters, replay guard, Redis clients, and Kafka producer before and after each test."""
    import app.redis.replay as replay_mod
    import app.redis.velocity as vel
    from app.services.fraud_service import _replay_guard

    await velocity_tracker.reset()
    await _replay_guard.reset()
    await stop_kafka_producer()
    yield
    await velocity_tracker.reset()
    await _replay_guard.reset()
    await stop_kafka_producer()
    if vel._redis_client:
        try:
            await vel._redis_client.aclose()
        except Exception:
            pass
        vel._redis_client = None
    if replay_mod._state_redis_client:
        try:
            await replay_mod._state_redis_client.aclose()
        except Exception:
            pass
        replay_mod._state_redis_client = None


@pytest.fixture
async def async_client():
    """Async test client using ASGITransport."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client
