import json
import os
from typing import Any
from aiokafka import AIOKafkaProducer

from app.core.config import get_settings
from app.core.logging import get_logger
from app.outbox.outbox import (
    KafkaOutboxPublisher,
    OutboxRelay,
    PostgresOutboxStore,
    enqueue_outbox_event,
)

logger = get_logger("kafka_producer")


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


class KafkaProducerManager:
    def __init__(self) -> None:
        self.settings = get_settings()
        self.producer: AIOKafkaProducer | None = None
        self._started = False

    async def start(self) -> None:
        if self.settings.app_env == "test":
            return

        try:
            self.producer = AIOKafkaProducer(
                bootstrap_servers=self.settings.kafka_bootstrap_servers,
                value_serializer=lambda v: json.dumps(v).encode("utf-8"),
            )
            await self.producer.start()
            self._started = True
            logger.info("kafka_producer_started")
        except Exception as exc:
            logger.warning("kafka_producer_start_failed", error=str(exc))
            self._started = False

    async def _get_producer(self) -> AIOKafkaProducer | None:
        return self.producer if self._started else None

    async def publish(self, topic: str, payload: dict[str, Any], key: str | None = None) -> bool:
        settings = get_settings()

        # Non-test environments persist to the transactional outbox first;
        # the relay publishes asynchronously with retries.
        if settings.app_env != "test":
            try:
                await enqueue_outbox_event(topic, payload, partition_key=key)
                recommendation_outbox_relay.trigger()
                logger.debug("kafka_event_enqueued_in_outbox", topic=topic)
                return True
            except Exception as exc:
                if settings.app_env == "production":
                    logger.error("outbox_enqueue_failed", topic=topic, error=str(exc))
                    raise
                logger.warning(
                    "outbox_unavailable_falling_back_to_direct_publish",
                    topic=topic,
                    error=str(exc),
                )

        if not self._started or not self.producer:
            logger.debug("kafka_producer_not_ready_skipping_publish", topic=topic)
            return False

        try:
            # Monorepo convention: wrap payload in { "value": payload }
            envelope = {"value": payload}
            serialized_key = key.encode("utf-8") if key else None
            await self.producer.send_and_wait(topic, value=envelope, key=serialized_key)
            logger.debug("kafka_event_published", topic=topic)
            return True
        except Exception as exc:
            logger.error("kafka_publish_failed", topic=topic, error=str(exc))
            return False

    async def stop(self) -> None:
        await recommendation_outbox_relay.stop()
        if self.producer and self._started:
            await self.producer.stop()
            self._started = False
            logger.info("kafka_producer_stopped")


# Global producer instance
kafka_producer = KafkaProducerManager()

recommendation_outbox_relay = OutboxRelay(
    service_name="recommendation-service",
    store=PostgresOutboxStore(),
    publisher=KafkaOutboxPublisher(kafka_producer._get_producer),
    interval_ms=_env_int("RECOMMENDATION_OUTBOX_INTERVAL_MS", 2_000),
    batch_size=_env_int("RECOMMENDATION_OUTBOX_BATCH_SIZE", 50),
    lease_ms=_env_int("RECOMMENDATION_OUTBOX_LEASE_MS", 30_000),
    retry_delay_ms=_env_int("RECOMMENDATION_OUTBOX_RETRY_DELAY_MS", 5_000),
)


async def start_recommendation_outbox_relay() -> None:
    if get_settings().app_env == "test":
        return
    await recommendation_outbox_relay.start()
