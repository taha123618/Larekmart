"""Unit tests for fraud-service HyperLogLog, Count-Min Sketch, and Cuckoo Filter helpers."""

import pytest

from app.redis.probabilistic import CountMinSketch, CuckooFilter, DistinctAccountHLL
from app.schemas.fraud import AssessRiskRequest
from app.services.fraud_service import _replay_cuckoo_filter, fraud_service


@pytest.mark.asyncio
async def test_distinct_account_hll_deduplicates_accounts(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _no_redis():
        return None

    monkeypatch.setattr("app.redis.probabilistic.get_redis", _no_redis)
    hll = DistinctAccountHLL(key_prefix="test:fraud:hll:")

    assert await hll.record_account("ip:203.0.113.10", "acct_1") == 1
    assert await hll.record_account("ip:203.0.113.10", "acct_1") == 1
    assert await hll.record_account("ip:203.0.113.10", "acct_2") == 2
    assert await hll.count_distinct("ip:203.0.113.10") == 2


def test_count_min_sketch_never_underestimates() -> None:
    cms = CountMinSketch(epsilon=0.002, delta=0.01)
    cms.increment("ip:198.51.100.7", 250)
    for i in range(150):
        cms.increment(f"ip:192.0.2.{i}", 1)

    est = cms.estimate("ip:198.51.100.7")
    assert est >= 250
    assert est <= 265
    assert cms.estimate("ip:192.0.2.10") >= 1


def test_cuckoo_filter_add_contains_delete() -> None:
    cf = CuckooFilter(num_buckets=32, bucket_size=4, fingerprint_bits=16, max_kicks=100)
    assert cf.add("tx_1001") is True
    assert cf.add("view_2002") is True
    assert cf.count == 2
    assert cf.contains("tx_1001") is True
    assert cf.contains("view_2002") is True
    assert cf.contains("tx_missing") is False

    assert cf.delete("tx_1001") is True
    assert cf.count == 1
    assert cf.contains("tx_1001") is False
    assert cf.delete("tx_1001") is False

    assert cf.add("") is False
    assert cf.contains("") is False
    assert cf.delete("") is False

    cf.reset()
    assert cf.count == 0
    assert cf.contains("view_2002") is False


def test_cuckoo_filter_bounded_kicks_and_capacity_limit() -> None:
    cf = CuckooFilter(num_buckets=4, bucket_size=2, fingerprint_bits=16, max_kicks=20, seed=7)
    inserted: list[str] = []
    failed = False
    for i in range(30):
        key = f"item_{i}"
        if cf.add(key):
            inserted.append(key)
        else:
            failed = True
            break

    assert failed is True
    assert 1 <= len(inserted) <= 8
    assert cf.count <= 8


def test_cuckoo_filter_invalid_params() -> None:
    with pytest.raises(ValueError):
        CuckooFilter(num_buckets=0)
    with pytest.raises(ValueError):
        CuckooFilter(bucket_size=0)
    with pytest.raises(ValueError):
        CuckooFilter(fingerprint_bits=0)
    with pytest.raises(ValueError):
        CuckooFilter(max_kicks=0)


@pytest.mark.asyncio
async def test_fraud_service_replay_detection_and_block_expiration() -> None:
    _replay_cuckoo_filter.reset()
    req = AssessRiskRequest(
        workflow="ORDER",
        entityId="ord_replay_001",
        entityType="order",
        userId="usr_replay_001",
        amount=100.0,
    )

    first = await fraud_service.assess_risk(req)
    assert "R_REPLAY_DUPLICATE_DETECTED" not in first.triggeredRules
    assert first.decision == "ALLOW"

    replay = await fraud_service.assess_risk(req)
    assert "R_REPLAY_DUPLICATE_DETECTED" in replay.triggeredRules
    assert any(s.name == "REPLAY_DUPLICATE_DETECTED" for s in replay.signals)
    assert replay.riskScore >= 40
    assert replay.decision == "REVIEW"

    assert fraud_service.expire_replay_block("ORDER", "order", "ord_replay_001") is True
    after_expire = await fraud_service.assess_risk(req)
    assert "R_REPLAY_DUPLICATE_DETECTED" not in after_expire.triggeredRules


@pytest.mark.asyncio
async def test_distributed_replay_guard_catches_cross_pod_replays(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two independent pod instances sharing State Redis must catch cross-pod replays."""
    from app.redis.replay import DistributedReplayGuard

    shared_store: dict[str, str] = {}

    class FakeStateRedis:
        async def set(self, key: str, value: str, ex: int | None = None, nx: bool = False):
            if nx and key in shared_store:
                return None
            shared_store[key] = value
            return True

        async def delete(self, key: str) -> int:
            return 1 if shared_store.pop(key, None) is not None else 0

    fake_redis = FakeStateRedis()

    async def _fake_get_state_redis():
        return fake_redis

    monkeypatch.setattr("app.redis.replay.get_state_redis", _fake_get_state_redis)

    pod_a = DistributedReplayGuard(fallback_filter=CuckooFilter(num_buckets=16, bucket_size=4))
    pod_b = DistributedReplayGuard(fallback_filter=CuckooFilter(num_buckets=16, bucket_size=4))

    assert await pod_a.check_and_record("ORDER:order:ord_xpod_42") is False
    # Pod B has an empty local CuckooFilter, yet catches the replay via State Redis
    assert await pod_b.check_and_record("ORDER:order:ord_xpod_42") is True
    assert await pod_b.clear_async("ORDER:order:ord_xpod_42") is True
    assert await pod_b.check_and_record("ORDER:order:ord_xpod_42") is False
