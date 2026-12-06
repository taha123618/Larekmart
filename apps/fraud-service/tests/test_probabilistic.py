"""Unit tests for fraud-service HyperLogLog and Count-Min Sketch helpers."""

import pytest

from app.redis.probabilistic import CountMinSketch, DistinctAccountHLL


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
