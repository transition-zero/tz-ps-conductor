from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

_LOCK_THE_ATTEMPT = text("SELECT pg_advisory_lock(hashtextextended(:key, 0))")
_UNLOCK_THE_ATTEMPT = text("SELECT pg_advisory_unlock(hashtextextended(:key, 0))")


class AttemptLocks:
    """The engine must open each connection outside the warehouse's pool, so a publish that
    holds a lock can still take a pooled connection, however small the pool."""

    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    @asynccontextmanager
    async def build_lock(self, key: str) -> AsyncIterator[None]:
        attempt = {"key": key}
        async with self._engine.connect() as opened:
            # A session lock needs no transaction, and an open one would sit idle for the call.
            connection = await opened.execution_options(isolation_level="AUTOCOMMIT")
            await connection.execute(_LOCK_THE_ATTEMPT, attempt)
            try:
                yield
            finally:
                await connection.execute(_UNLOCK_THE_ATTEMPT, attempt)
