from __future__ import annotations

from typing import Protocol


class ExecutorHeartbeatStore(Protocol):
    """When each durable executor, one for each process, last showed that it was alive. A
    time is seconds since the epoch, as ``time.time()`` gives it, so every process on a
    storage root must read one clock."""

    def record_beat(self, executor_id: str, beat_at: float) -> None:
        """Replaces the executor's last beat. Raises NulCharacterError, writing nothing, when
        ``executor_id`` holds the NUL character."""
        ...

    def list_live_executor_ids(self, since: float) -> list[str]:
        """Each executor whose last beat is at ``since`` or later."""
        ...

    def discard_beat(self, executor_id: str) -> None:
        """Removes the executor's beat, which a clean stop does, so the next process takes
        its runs over in its first cycle rather than after the take-over limit. Absence is
        not a fault: a second call, or one for an executor that never beat, changes
        nothing."""
        ...

    def discard_beats_before(self, before: float) -> None:
        """Removes each beat older than ``before``, so the table does not grow with each
        process that ever started."""
        ...


class AsyncExecutorHeartbeatStore(Protocol):
    """Each method keeps the contract that ``ExecutorHeartbeatStore`` documents for its
    namesake."""

    async def record_beat(self, executor_id: str, beat_at: float) -> None: ...

    async def list_live_executor_ids(self, since: float) -> list[str]: ...

    async def discard_beat(self, executor_id: str) -> None: ...

    async def discard_beats_before(self, before: float) -> None: ...
