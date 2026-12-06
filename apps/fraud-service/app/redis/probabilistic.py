"""Probabilistic data structures for fraud-service: HyperLogLog & Count-Min Sketch."""

from __future__ import annotations

import hashlib
import math
from typing import Final

from app.redis.velocity import get_redis

_FALLBACK_HLL: dict[str, set[str]] = {}


def _hash_pair(value: str) -> tuple[int, int]:
    digest = hashlib.blake2b(value.encode("utf-8"), digest_size=16).digest()
    h1 = int.from_bytes(digest[:8], "big")
    h2 = int.from_bytes(digest[8:], "big") or 1
    return h1, h2


class DistinctAccountHLL:
    """Tracks approximate distinct accounts per IP or device using Redis HyperLogLog."""

    def __init__(self, key_prefix: str = "fraud:hll:distinct:", ttl_seconds: int = 86400) -> None:
        self.key_prefix = key_prefix
        self.ttl_seconds = ttl_seconds

    async def record_account(self, scope: str, account_id: str) -> int:
        if not scope or not account_id:
            return 0
        key = f"{self.key_prefix}{scope}"
        client = await get_redis()
        if client:
            try:
                await client.pfadd(key, account_id)
                await client.expire(key, self.ttl_seconds)
                return int(await client.pfcount(key))
            except Exception:
                pass
        bucket = _FALLBACK_HLL.setdefault(key, set())
        bucket.add(account_id)
        return len(bucket)

    async def count_distinct(self, scope: str) -> int:
        if not scope:
            return 0
        key = f"{self.key_prefix}{scope}"
        client = await get_redis()
        if client:
            try:
                return int(await client.pfcount(key))
            except Exception:
                pass
        return len(_FALLBACK_HLL.get(key, set()))


class CountMinSketch:
    """Sub-linear frequency estimator (never underestimates) for heavy-hitter abuse checks."""

    def __init__(self, epsilon: float = 0.002, delta: float = 0.01) -> None:
        eps: Final[float] = min(0.1, max(1e-5, epsilon))
        dlt: Final[float] = min(0.5, max(1e-5, delta))
        self.width: int = max(16, math.ceil(math.e / eps))
        self.depth: int = max(1, math.ceil(math.log(1.0 / dlt)))
        self._table: list[int] = [0] * (self.width * self.depth)

    def _index(self, item: str, row: int) -> int:
        h1, h2 = _hash_pair(item)
        col = (h1 + (row + 1) * h2) % self.width
        return row * self.width + col

    def increment(self, item: str, count: int = 1) -> None:
        if count <= 0:
            return
        for row in range(self.depth):
            self._table[self._index(item, row)] += count

    def estimate(self, item: str) -> int:
        return min(self._table[self._index(item, row)] for row in range(self.depth))

    def reset(self) -> None:
        self._table = [0] * (self.width * self.depth)
