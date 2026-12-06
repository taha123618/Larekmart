"""Probabilistic data structures for fraud-service: HyperLogLog, Count-Min Sketch, and Cuckoo Filter."""

from __future__ import annotations

import hashlib
import math
import random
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


class CuckooFilter:
    """Space-efficient probabilistic set supporting add, contains, and delete with bounded kicks."""

    def __init__(
        self,
        num_buckets: int = 1024,
        bucket_size: int = 4,
        fingerprint_bits: int = 16,
        max_kicks: int = 500,
        seed: int | None = 42,
    ) -> None:
        if num_buckets < 1:
            raise ValueError("num_buckets must be >= 1")
        if bucket_size < 1:
            raise ValueError("bucket_size must be >= 1")
        if not 1 <= fingerprint_bits <= 32:
            raise ValueError("fingerprint_bits must be between 1 and 32")
        if max_kicks < 1:
            raise ValueError("max_kicks must be >= 1")

        # Power-of-two bucket count ensures XOR alternate-index calculation is an involution.
        self.num_buckets: int = 1 << (num_buckets - 1).bit_length()
        self.bucket_size: int = bucket_size
        self.fingerprint_bits: int = fingerprint_bits
        self.max_kicks: int = max_kicks
        self._fp_mask: int = (1 << fingerprint_bits) - 1
        self._buckets: list[list[int]] = [[] for _ in range(self.num_buckets)]
        self._count: int = 0
        self._rng = random.Random(seed)

    def _fingerprint(self, item: str) -> int:
        h1, _ = _hash_pair(item)
        # Keep fingerprints non-zero in [1, (1 << fingerprint_bits) - 1].
        if self._fp_mask == 1:
            return 1
        return (h1 % self._fp_mask) + 1

    def _index_pair(self, item: str) -> tuple[int, int, int]:
        fp = self._fingerprint(item)
        _, h2 = _hash_pair(item)
        i1 = h2 & (self.num_buckets - 1)
        i2 = self._alt_index(i1, fp)
        return fp, i1, i2

    def _alt_index(self, index: int, fp: int) -> int:
        fp_hash = int.from_bytes(
            hashlib.blake2b(fp.to_bytes(4, "big"), digest_size=8).digest(),
            "big",
        )
        return (index ^ fp_hash) & (self.num_buckets - 1)

    def add(self, item: str) -> bool:
        if not item:
            return False
        fp, i1, i2 = self._index_pair(item)
        if len(self._buckets[i1]) < self.bucket_size:
            self._buckets[i1].append(fp)
            self._count += 1
            return True
        if len(self._buckets[i2]) < self.bucket_size:
            self._buckets[i2].append(fp)
            self._count += 1
            return True

        idx = i1 if self._rng.randrange(2) == 0 else i2
        for _ in range(self.max_kicks):
            slot = self._rng.randrange(self.bucket_size)
            fp, self._buckets[idx][slot] = self._buckets[idx][slot], fp
            idx = self._alt_index(idx, fp)
            if len(self._buckets[idx]) < self.bucket_size:
                self._buckets[idx].append(fp)
                self._count += 1
                return True
        return False

    def contains(self, item: str) -> bool:
        if not item:
            return False
        fp, i1, i2 = self._index_pair(item)
        return fp in self._buckets[i1] or fp in self._buckets[i2]

    def delete(self, item: str) -> bool:
        if not item:
            return False
        fp, i1, i2 = self._index_pair(item)
        if fp in self._buckets[i1]:
            self._buckets[i1].remove(fp)
            self._count -= 1
            return True
        if fp in self._buckets[i2]:
            self._buckets[i2].remove(fp)
            self._count -= 1
            return True
        return False

    @property
    def count(self) -> int:
        return self._count

    def reset(self) -> None:
        self._buckets = [[] for _ in range(self.num_buckets)]
        self._count = 0
