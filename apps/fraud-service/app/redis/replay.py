"""Distributed cross-pod replay detection backed by State Redis (noeviction).

Prevents load-balanced replay attacks from slipping past process-local RAM
filters when fraud-service scales to multiple Kubernetes pods. Falls back
gracefully to the local CuckooFilter when Redis is unreachable.
"""

from __future__ import annotations

import asyncio
import redis.asyncio as aioredis

from app.core.config import get_settings
from app.core.logging import get_logger
from app.redis.probabilistic import CuckooFilter

logger = get_logger(__name__)

_state_redis_client: aioredis.Redis | None = None


async def get_state_redis() -> aioredis.Redis | None:
    """Lazy-initializes the State Redis connection (`REDIS_STATE_URL` -> `REDIS_URL`)."""
    global _state_redis_client
    if _state_redis_client is None:
        settings = get_settings()
        target_url = settings.REDIS_STATE_URL or settings.REDIS_URL
        try:
            client = aioredis.from_url(
                target_url,
                decode_responses=True,
                socket_connect_timeout=2.0,
                socket_timeout=2.0,
            )
            await client.ping()
            _state_redis_client = client
        except Exception as e:
            logger.warning(
                "State Redis unavailable for distributed replay guard; falling back to local CuckooFilter",
                error=str(e),
            )
            _state_redis_client = None
    return _state_redis_client


async def close_state_redis() -> None:
    """Gracefully closes the State Redis connection on service shutdown."""
    global _state_redis_client
    if _state_redis_client is not None:
        try:
            await _state_redis_client.aclose()
        except Exception:
            pass
        finally:
            _state_redis_client = None


class DistributedReplayGuard:
    """Cross-pod atomic replay detector using Redis `SET NX EX` with CuckooFilter fallback."""

    def __init__(
        self,
        fallback_filter: CuckooFilter,
        key_prefix: str = "fraud:replay:",
    ) -> None:
        self.fallback_filter = fallback_filter
        self.key_prefix = key_prefix
        self._pending_deletes: set[str] = set()

    def _full_key(self, replay_key: str) -> str:
        return f"{self.key_prefix}{replay_key}"

    async def check_and_record(
        self,
        replay_key: str,
        ttl_seconds: int | None = None,
    ) -> bool:
        """Atomically checks if `replay_key` was seen on ANY pod and records it.

        Returns `True` if duplicate/replayed, `False` if newly recorded.
        """
        ttl = ttl_seconds or get_settings().REPLAY_GUARD_TTL_SECONDS
        full_key = self._full_key(replay_key)

        client = await get_state_redis()
        if client is not None:
            try:
                if replay_key in self._pending_deletes:
                    self._pending_deletes.discard(replay_key)
                    await client.delete(full_key)
                # Atomic cross-pod claim: SET key 1 EX ttl NX returns True only for first pod
                created = await client.set(full_key, "1", ex=ttl, nx=True)
                if created is None or created is False:
                    return True
                self.fallback_filter.add(replay_key)
                return False
            except Exception as e:
                logger.warning(
                    "State Redis error in replay guard; falling back to local CuckooFilter",
                    error=str(e),
                )

        # Local fallback when Redis is unavailable
        if self.fallback_filter.contains(replay_key):
            return True
        self.fallback_filter.add(replay_key)
        return False

    async def clear_async(self, replay_key: str) -> bool:
        """Deletes `replay_key` from both State Redis and the local fallback filter."""
        self._pending_deletes.discard(replay_key)
        local_deleted = self.fallback_filter.delete(replay_key)
        client = await get_state_redis()
        redis_deleted = False
        if client is not None:
            try:
                deleted = await client.delete(self._full_key(replay_key))
                redis_deleted = bool(deleted)
            except Exception as e:
                logger.warning("Failed to delete replay key from State Redis", error=str(e))
        return local_deleted or redis_deleted

    def expire_sync(self, replay_key: str) -> bool:
        """Synchronously expires a replay key locally and schedules/queues State Redis cleanup."""
        local_deleted = self.fallback_filter.delete(replay_key)
        self._pending_deletes.add(replay_key)
        try:
            loop = asyncio.get_running_loop()
            loop.create_task(self.clear_async(replay_key))
        except RuntimeError:
            pass
        return local_deleted

    async def reset(self) -> None:
        """Clears replay state locally and via non-blocking SCAN + UNLINK in State Redis."""
        self.fallback_filter.reset()
        self._pending_deletes.clear()
        client = await get_state_redis()
        if client is not None:
            try:
                batch: list[str] = []
                async for key in client.scan_iter(match=f"{self.key_prefix}*", count=100):
                    batch.append(key)
                    if len(batch) >= 100:
                        await client.unlink(*batch)
                        batch.clear()
                if batch:
                    await client.unlink(*batch)
            except Exception:
                pass
