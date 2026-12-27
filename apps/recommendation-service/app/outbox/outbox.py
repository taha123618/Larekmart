"""Polling transactional outbox for recommendation-service.

Mirrors the shared contract in packages/kafka/src/outbox.ts and outbox-sql.ts:
the same ``outbox_events`` PostgreSQL schema, the same ``x-event-id`` /
``x-outbox-mechanism: polling`` headers, and the same ``outbox_events_failed_total``
/ ``outbox_pending_backlog`` metrics so the monorepo alert rules cover Python
services without per-language forks.
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import uuid
from collections.abc import Awaitable, Callable
from contextlib import suppress
from typing import Any, Protocol

from sqlalchemy import text

from app.core.logging import get_logger
from app.db.session import get_session_maker
from app.observability.metrics import OUTBOX_EVENTS_FAILED_TOTAL, OUTBOX_PENDING_BACKLOG

logger = get_logger("recommendation-service.outbox")

DEFAULT_MAX_ATTEMPTS = 10
DEFAULT_INTERVAL_MS = 2_000
DEFAULT_BATCH_SIZE = 50
DEFAULT_LEASE_MS = 30_000
DEFAULT_RETRY_DELAY_MS = 5_000
DEFAULT_MAX_BATCHES_PER_SWEEP = 20

# Must match PARTITION_KEY_FIELDS in packages/kafka/src/outbox.ts.
PARTITION_KEY_FIELDS = (
    "orderId",
    "paymentSessionId",
    "sessionId",
    "reservationId",
    "disputeId",
    "returnId",
    "payoutRequestId",
    "calculationId",
    "vendorId",
    "sellerId",
    "productId",
    "userId",
)

POSTGRES_OUTBOX_DDL = """
CREATE TABLE IF NOT EXISTS outbox_events (
  id VARCHAR(64) PRIMARY KEY,
  topic VARCHAR(255) NOT NULL,
  payload JSONB NOT NULL,
  headers JSONB,
  partition_key VARCHAR(255),
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 10,
  locked_by VARCHAR(128),
  locked_until TIMESTAMP WITH TIME ZONE,
  last_error TEXT,
  published_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS outbox_events_status_created_at_idx ON outbox_events (status, created_at);
CREATE INDEX IF NOT EXISTS outbox_events_status_locked_until_idx ON outbox_events (status, locked_until);
""".strip()


def derive_partition_key(payload: dict[str, Any]) -> str | None:
    """Derive a deterministic partition key from the payload."""
    for field in PARTITION_KEY_FIELDS:
        value = payload.get(field)
        if isinstance(value, str) and value:
            return value
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return str(value)
    return None


async def enqueue_outbox_event(
    topic: str,
    payload: dict[str, Any],
    *,
    event_id: str | None = None,
    headers: dict[str, str] | None = None,
    partition_key: str | None = None,
    session: Any | None = None,
) -> str:
    """Persist a PENDING outbox row.

    When ``session`` is provided the INSERT participates in the caller's
    transaction (true transactional outbox); otherwise an independent session is
    opened and committed.
    """
    outbox_id = event_id or f"ob_{uuid.uuid4()}"
    merged_headers: dict[str, str] = dict(headers or {})
    merged_headers["x-event-id"] = outbox_id
    merged_headers["x-outbox-mechanism"] = "polling"

    key = partition_key or derive_partition_key(payload)
    params = {
        "id": outbox_id,
        "topic": topic,
        "payload": json.dumps(payload),
        "headers": json.dumps(merged_headers),
        "partition_key": key,
        "max_attempts": DEFAULT_MAX_ATTEMPTS,
    }
    stmt = text(
        """
        INSERT INTO outbox_events
          (id, topic, payload, headers, partition_key, status, attempts, max_attempts)
        VALUES
          (:id, :topic, CAST(:payload AS jsonb), CAST(:headers AS jsonb), :partition_key, 'PENDING', 0, :max_attempts)
        """
    )

    if session is not None:
        await session.execute(stmt, params)
        return outbox_id

    session_maker = get_session_maker()
    async with session_maker() as own_session:
        await own_session.execute(stmt, params)
        await own_session.commit()
    return outbox_id


class OutboxStore(Protocol):
    async def claim_batch(self, batch_size: int, worker_id: str, lease_ms: int) -> list[dict[str, Any]]: ...
    async def mark_published(self, outbox_id: str, worker_id: str) -> bool: ...
    async def mark_failed(
        self, outbox_id: str, worker_id: str, error: str, retry_delay_ms: int
    ) -> None: ...
    async def count_pending(self) -> int: ...


class PostgresOutboxStore:
    """OutboxStore backed by the shared PostgreSQL outbox_events table."""

    async def claim_batch(self, batch_size: int, worker_id: str, lease_ms: int) -> list[dict[str, Any]]:
        session_maker = get_session_maker()
        async with session_maker() as session:
            result = await session.execute(
                text(
                    """
                    WITH due AS (
                      SELECT id
                      FROM outbox_events
                      WHERE status IN ('PENDING', 'PROCESSING')
                        AND (locked_until IS NULL OR locked_until <= NOW())
                      ORDER BY created_at ASC
                      LIMIT :batch_size
                      FOR UPDATE SKIP LOCKED
                    )
                    UPDATE outbox_events o
                    SET status = 'PROCESSING',
                        locked_by = :worker_id,
                        locked_until = NOW() + (CAST(:lease_ms AS integer) * INTERVAL '1 millisecond'),
                        attempts = o.attempts + 1,
                        updated_at = NOW()
                    FROM due
                    WHERE o.id = due.id
                    RETURNING o.id, o.topic, o.payload, o.headers, o.partition_key,
                              o.attempts, o.max_attempts
                    """
                ),
                {"batch_size": batch_size, "worker_id": worker_id, "lease_ms": lease_ms},
            )
            rows = result.mappings().all()
            await session.commit()

        records: list[dict[str, Any]] = []
        for row in rows:
            payload = row["payload"]
            if isinstance(payload, str):
                payload = json.loads(payload)
            headers = row["headers"]
            if isinstance(headers, str):
                headers = json.loads(headers)
            records.append(
                {
                    "id": row["id"],
                    "topic": row["topic"],
                    "payload": payload or {},
                    "headers": headers or {},
                    "partition_key": row["partition_key"],
                    "attempts": row["attempts"],
                    "max_attempts": row["max_attempts"],
                }
            )
        return records

    async def mark_published(self, outbox_id: str, worker_id: str) -> bool:
        session_maker = get_session_maker()
        async with session_maker() as session:
            result = await session.execute(
                text(
                    """
                    UPDATE outbox_events
                    SET status = 'PUBLISHED',
                        published_at = NOW(),
                        locked_by = NULL,
                        locked_until = NULL,
                        updated_at = NOW()
                    WHERE id = :id AND status = 'PROCESSING' AND locked_by = :worker_id
                    """
                ),
                {"id": outbox_id, "worker_id": worker_id},
            )
            await session.commit()
            return bool(result.rowcount and result.rowcount > 0)

    async def mark_failed(
        self, outbox_id: str, worker_id: str, error: str, retry_delay_ms: int
    ) -> None:
        session_maker = get_session_maker()
        async with session_maker() as session:
            await session.execute(
                text(
                    """
                    UPDATE outbox_events
                    SET status = CASE
                          WHEN attempts >= max_attempts THEN 'FAILED'
                          ELSE 'PENDING'
                        END,
                        last_error = :error,
                        locked_by = NULL,
                        locked_until = CASE
                          WHEN attempts >= max_attempts THEN NULL
                          ELSE NOW() + (CAST(:retry_delay_ms AS integer) * INTERVAL '1 millisecond')
                        END,
                        updated_at = NOW()
                    WHERE id = :id AND status = 'PROCESSING' AND locked_by = :worker_id
                    """
                ),
                {
                    "id": outbox_id,
                    "worker_id": worker_id,
                    "error": error[:2000],
                    "retry_delay_ms": retry_delay_ms,
                },
            )
            await session.commit()

    async def count_pending(self) -> int:
        session_maker = get_session_maker()
        async with session_maker() as session:
            result = await session.execute(
                text(
                    "SELECT COUNT(*) FROM outbox_events WHERE status IN ('PENDING', 'PROCESSING')"
                )
            )
            return int(result.scalar() or 0)


class OutboxPublisher(Protocol):
    async def publish(
        self,
        topic: str,
        key: str | None,
        payload: dict[str, Any],
        headers: dict[str, str],
    ) -> None: ...


ProducerGetter = Callable[[], Awaitable[Any]]


class KafkaOutboxPublisher:
    """Publishes outbox rows to Kafka using the monorepo {"value": payload} envelope."""

    def __init__(self, producer_getter: ProducerGetter) -> None:
        self._get_producer = producer_getter

    async def publish(
        self,
        topic: str,
        key: str | None,
        payload: dict[str, Any],
        headers: dict[str, str],
    ) -> None:
        producer = await self._get_producer()
        if producer is None:
            raise RuntimeError("Kafka producer unavailable")

        header_tuples = [(k, v.encode("utf-8")) for k, v in headers.items()]
        await producer.send_and_wait(
            topic,
            value={"value": payload},
            key=key.encode("utf-8") if key else None,
            headers=header_tuples,
        )


class OutboxRelay:
    """Polls the outbox and publishes due rows with lease-based coordination."""

    def __init__(
        self,
        *,
        service_name: str,
        store: OutboxStore,
        publisher: OutboxPublisher,
        interval_ms: int = DEFAULT_INTERVAL_MS,
        batch_size: int = DEFAULT_BATCH_SIZE,
        lease_ms: int = DEFAULT_LEASE_MS,
        retry_delay_ms: int = DEFAULT_RETRY_DELAY_MS,
        max_batches_per_sweep: int = DEFAULT_MAX_BATCHES_PER_SWEEP,
        worker_id: str | None = None,
    ) -> None:
        self.service_name = service_name
        self.store = store
        self.publisher = publisher
        self.interval_ms = interval_ms
        self.batch_size = batch_size
        self.lease_ms = lease_ms
        self.retry_delay_ms = retry_delay_ms
        self.max_batches_per_sweep = max_batches_per_sweep
        self.worker_id = worker_id or f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"

        self._task: asyncio.Task[None] | None = None
        self._wakeup = asyncio.Event()
        self._sweep_lock = asyncio.Lock()
        self._running = False

    @property
    def running(self) -> bool:
        return self._running and self._task is not None and not self._task.done()

    async def start(self) -> None:
        if self.running:
            return
        self._running = True
        self._wakeup.clear()
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        self._running = False
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    def trigger(self) -> None:
        try:
            self._wakeup.set()
        except RuntimeError:
            # No running event loop (e.g. unit tests); nothing to nudge.
            pass

    async def _run(self) -> None:
        try:
            await self._safe_sweep()
            while True:
                try:
                    await asyncio.wait_for(self._wakeup.wait(), timeout=self.interval_ms / 1000.0)
                    self._wakeup.clear()
                except asyncio.TimeoutError:
                    pass
                await self._safe_sweep()
        except asyncio.CancelledError:
            raise

    async def _safe_sweep(self) -> None:
        try:
            await self.sweep_once()
        except Exception as exc:  # pragma: no cover - defensive logging
            logger.warning("outbox_sweep_failed", service=self.service_name, error=str(exc))

    async def sweep_once(self) -> int:
        if self._sweep_lock.locked():
            return 0
        async with self._sweep_lock:
            published = 0
            for _ in range(self.max_batches_per_sweep):
                records = await self.store.claim_batch(self.batch_size, self.worker_id, self.lease_ms)
                if not records:
                    break
                for record in records:
                    if await self._publish_record(record):
                        published += 1

            try:
                pending = await self.store.count_pending()
                OUTBOX_PENDING_BACKLOG.labels(service=self.service_name).set(pending)
            except Exception:
                pass
            return published

    async def _publish_record(self, record: dict[str, Any]) -> bool:
        headers: dict[str, str] = dict(record.get("headers") or {})
        headers["x-event-id"] = headers.get("x-event-id") or record["id"]
        headers["x-outbox-service"] = self.service_name
        headers["x-outbox-mechanism"] = "polling"

        try:
            await self.publisher.publish(
                record["topic"],
                record.get("partition_key"),
                record["payload"],
                headers,
            )
        except Exception as exc:
            OUTBOX_EVENTS_FAILED_TOTAL.labels(service=self.service_name).inc()
            logger.warning(
                "outbox_publish_failed",
                service=self.service_name,
                id=record["id"],
                topic=record["topic"],
                attempts=record.get("attempts"),
                max_attempts=record.get("max_attempts"),
                error=str(exc),
            )
            await self.store.mark_failed(
                record["id"], self.worker_id, str(exc), self.retry_delay_ms
            )
            return False

        try:
            marked = await self.store.mark_published(record["id"], self.worker_id)
            if not marked:
                logger.warning(
                    "outbox_lease_superseded",
                    service=self.service_name,
                    id=record["id"],
                    topic=record["topic"],
                )
        except Exception as exc:
            logger.error(
                "outbox_mark_published_failed",
                service=self.service_name,
                id=record["id"],
                topic=record["topic"],
                error=str(exc),
            )
            return False
        return True
