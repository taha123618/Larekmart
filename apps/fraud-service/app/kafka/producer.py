import asyncio
import json
import os
from typing import Any

from aiokafka import AIOKafkaProducer

from app.core.config import get_settings
from app.core.logging import get_logger
from app.outbox import (
    KafkaOutboxPublisher,
    OutboxRelay,
    PostgresOutboxStore,
    enqueue_outbox_event,
)

logger = get_logger("fraud-service.kafka-producer")

_producer: AIOKafkaProducer | None = None


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except ValueError:
        return default


async def get_kafka_producer() -> AIOKafkaProducer | None:
    global _producer
    settings = get_settings()
    if not settings.KAFKA_ENABLED:
        return None

    try:
        current_loop = asyncio.get_running_loop()
        if _producer is not None:
            producer_loop = getattr(_producer, "_loop", None)
            if producer_loop is not None and producer_loop is not current_loop:
                try:
                    await _producer.stop()
                except Exception:
                    pass
                _producer = None
    except RuntimeError:
        pass

    if _producer is None:
        try:
            _producer = AIOKafkaProducer(
                bootstrap_servers=settings.KAFKA_BOOTSTRAP_SERVERS.split(","),
                client_id=settings.KAFKA_CLIENT_ID,
                value_serializer=lambda v: json.dumps(v).encode("utf-8"),
            )
            await _producer.start()
            logger.info("AIOKafkaProducer started successfully")
        except Exception as e:
            logger.warning("Could not connect to Kafka producer; events will be logged", error=str(e))
            _producer = None

    return _producer


# Durable polling outbox relay for all fraud-service Kafka events.
fraud_outbox_relay = OutboxRelay(
    service_name="fraud-service",
    store=PostgresOutboxStore(),
    publisher=KafkaOutboxPublisher(get_kafka_producer),
    interval_ms=_env_int("FRAUD_OUTBOX_INTERVAL_MS", 2_000),
    batch_size=_env_int("FRAUD_OUTBOX_BATCH_SIZE", 50),
    lease_ms=_env_int("FRAUD_OUTBOX_LEASE_MS", 30_000),
    retry_delay_ms=_env_int("FRAUD_OUTBOX_RETRY_DELAY_MS", 5_000),
)


async def start_fraud_outbox_relay() -> None:
    if get_settings().APP_ENV == "test":
        return
    await fraud_outbox_relay.start()


async def emit_fraud_event(topic: str, payload: dict[str, Any]) -> None:
    """Persist a fraud event in the transactional outbox.

    Production fails loud if the outbox write cannot be durably persisted.
    Non-production falls back to a best-effort direct Kafka publish so local
    runs and offline tests without PostgreSQL keep working.
    """
    settings = get_settings()

    if settings.APP_ENV != "test":
        try:
            await enqueue_outbox_event(topic, payload)
            fraud_outbox_relay.trigger()
            logger.debug("Enqueued fraud event in outbox", topic=topic, entity_id=payload.get("entityId"))
            return
        except Exception as e:
            if settings.APP_ENV == "production":
                logger.error("Failed to enqueue fraud event in outbox", topic=topic, error=str(e))
                raise
            logger.warning(
                "Outbox unavailable for fraud event; falling back to direct publish",
                topic=topic,
                error=str(e),
            )

    producer = await get_kafka_producer()

    if producer:
        try:
            # Monorepo convention: value is the JSON payload
            await producer.send_and_wait(topic, value={"value": payload})
            logger.debug("Emitted Kafka event", topic=topic, entity_id=payload.get("entityId"))
        except Exception as e:
            logger.error("Failed to emit Kafka event", topic=topic, error=str(e))
    elif settings.APP_ENV != "test":
        logger.info("[MOCK KAFKA] Emitted fraud event", topic=topic, payload=payload)


async def stop_kafka_producer() -> None:
    global _producer
    await fraud_outbox_relay.stop()
    if _producer:
        try:
            await _producer.stop()
        except Exception:
            pass
        _producer = None
