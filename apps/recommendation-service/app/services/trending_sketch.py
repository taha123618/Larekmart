"""Count-Min Sketch + Top-K heap for memory-bounded trending product tracking."""

from __future__ import annotations

import hashlib
import math
from typing import Final


def _hash_pair(value: str) -> tuple[int, int]:
    digest = hashlib.blake2b(value.encode("utf-8"), digest_size=16).digest()
    h1 = int.from_bytes(digest[:8], "big")
    h2 = int.from_bytes(digest[8:], "big") or 1
    return h1, h2


class TrendingTopKSketch:
    """Maintains approximate top-K trending product IDs using a Count-Min Sketch."""

    def __init__(self, k: int = 20, epsilon: float = 0.002, delta: float = 0.01) -> None:
        self.k: int = max(1, k)
        eps: Final[float] = min(0.1, max(1e-5, epsilon))
        dlt: Final[float] = min(0.5, max(1e-5, delta))
        self.width: int = max(16, math.ceil(math.e / eps))
        self.depth: int = max(1, math.ceil(math.log(1.0 / dlt)))
        self._table: list[int] = [0] * (self.width * self.depth)
        self._heavy_hitters: dict[str, int] = {}

    def _index(self, item: str, row: int) -> int:
        h1, h2 = _hash_pair(item)
        col = (h1 + (row + 1) * h2) % self.width
        return row * self.width + col

    def record(self, product_id: str | int, weight: int = 1) -> int:
        if weight <= 0:
            return 0
        key = str(product_id)
        for row in range(self.depth):
            self._table[self._index(key, row)] += weight
        est = self.estimate(key)

        if key in self._heavy_hitters or len(self._heavy_hitters) < self.k:
            self._heavy_hitters[key] = est
        else:
            min_key = min(self._heavy_hitters, key=lambda candidate: self._heavy_hitters[candidate])
            if est > self._heavy_hitters[min_key]:
                del self._heavy_hitters[min_key]
                self._heavy_hitters[key] = est
        return est

    def estimate(self, product_id: str | int) -> int:
        key = str(product_id)
        return min(self._table[self._index(key, row)] for row in range(self.depth))

    def top_k(self, limit: int | None = None) -> list[tuple[str, int]]:
        cap = self.k if limit is None else max(1, min(limit, self.k))
        return sorted(self._heavy_hitters.items(), key=lambda pair: pair[1], reverse=True)[:cap]
