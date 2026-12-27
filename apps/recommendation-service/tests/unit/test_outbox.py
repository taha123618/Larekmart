import pytest

from app.outbox.outbox import OutboxRelay, derive_partition_key


class FakeStore:
    def __init__(self, records: list[dict] | None = None) -> None:
        self.pending = list(records or [])
        self.published: list[tuple[str, str]] = []
        self.failed: list[tuple[str, str]] = []

    async def claim_batch(self, batch_size: int, worker_id: str, lease_ms: int) -> list[dict]:
        batch = self.pending[:batch_size]
        self.pending = self.pending[batch_size:]
        return batch

    async def mark_published(self, outbox_id: str, worker_id: str) -> bool:
        self.published.append((outbox_id, worker_id))
        return True

    async def mark_failed(self, outbox_id: str, worker_id: str, error: str, retry_delay_ms: int) -> None:
        self.failed.append((outbox_id, error))

    async def count_pending(self) -> int:
        return len(self.pending)


class FakePublisher:
    def __init__(self, fail_topics: set[str] | None = None) -> None:
        self.fail_topics = fail_topics or set()
        self.calls: list[dict] = []

    async def publish(self, topic, key, payload, headers) -> None:
        if topic in self.fail_topics:
            raise RuntimeError("broker unavailable")
        self.calls.append({"topic": topic, "key": key, "payload": payload, "headers": headers})


def _record(**overrides):
    record = {
        "id": "ob_1",
        "topic": "recommendation.updated",
        "payload": {"userId": "user_1"},
        "headers": {"x-event-id": "ob_1"},
        "partition_key": "user_1",
        "attempts": 1,
        "max_attempts": 10,
    }
    record.update(overrides)
    return record


@pytest.mark.asyncio
async def test_relay_publishes_and_marks_published() -> None:
    store = FakeStore([_record()])
    publisher = FakePublisher()
    relay = OutboxRelay(
        service_name="recommendation-service",
        store=store,
        publisher=publisher,
        worker_id="test-worker",
    )

    published = await relay.sweep_once()

    assert published == 1
    assert store.published == [("ob_1", "test-worker")]
    assert store.failed == []
    assert len(publisher.calls) == 1
    call = publisher.calls[0]
    assert call["topic"] == "recommendation.updated"
    assert call["key"] == "user_1"
    assert call["headers"]["x-outbox-service"] == "recommendation-service"
    assert call["headers"]["x-outbox-mechanism"] == "polling"
    assert call["headers"]["x-event-id"] == "ob_1"


@pytest.mark.asyncio
async def test_relay_marks_failed_on_publish_error() -> None:
    store = FakeStore([_record(id="ob_2")])
    publisher = FakePublisher(fail_topics={"recommendation.updated"})
    relay = OutboxRelay(
        service_name="recommendation-service",
        store=store,
        publisher=publisher,
        worker_id="test-worker",
    )

    published = await relay.sweep_once()

    assert published == 0
    assert store.published == []
    assert len(store.failed) == 1
    assert store.failed[0][0] == "ob_2"
    assert "broker unavailable" in store.failed[0][1]


def test_derive_partition_key_priority_order() -> None:
    key = derive_partition_key(
        {"userId": "user_1", "productId": "prod_1", "sellerId": "seller_1"}
    )
    assert key == "seller_1"
    assert derive_partition_key({"email": "a@example.com"}) is None


@pytest.mark.asyncio
async def test_relay_start_trigger_and_stop() -> None:
    store = FakeStore()
    publisher = FakePublisher()
    relay = OutboxRelay(
        service_name="recommendation-service",
        store=store,
        publisher=publisher,
        interval_ms=50,
        worker_id="test-worker",
    )

    await relay.start()
    assert relay.running
    relay.trigger()
    await relay.stop()
    assert not relay.running
