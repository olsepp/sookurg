"""A small in-memory TTL cache. Process-local and unbounded in time only by its TTL."""

import time
from collections.abc import Callable


class TtlCache[V]:
    """Maps keys to values that expire ``ttl_seconds`` after they were stored.

    ``max_entries`` caps memory use: when full, the oldest entry is dropped.
    ``clock`` is injectable so tests can move time forward.
    """

    def __init__(
        self,
        ttl_seconds: float,
        max_entries: int = 512,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._ttl = ttl_seconds
        self._max = max_entries
        self._clock = clock
        self._items: dict[str, tuple[float, V]] = {}

    def get(self, key: str) -> V | None:
        item = self._items.get(key)
        if item is None:
            return None
        expires, value = item
        if self._clock() >= expires:
            del self._items[key]
            return None
        return value

    def set(self, key: str, value: V) -> None:
        if self._ttl <= 0:
            return
        self._items.pop(key, None)
        if len(self._items) >= self._max:
            # Dicts keep insertion order, so the first key is the oldest entry.
            del self._items[next(iter(self._items))]
        self._items[key] = (self._clock() + self._ttl, value)

    def __len__(self) -> int:
        return len(self._items)
