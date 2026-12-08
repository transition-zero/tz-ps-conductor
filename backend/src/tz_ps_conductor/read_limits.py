from __future__ import annotations

import asyncio
import threading
import traceback
from collections import deque
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from functools import partial

import anyio
import anyio.to_thread
from tz_ps_datawarehouse.config import DEFAULT_READ_MEMORY_BUDGET_BYTES
from tz_ps_datawarehouse.duckdb_limits import DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES

from tz_ps_conductor.errors import QueryTooLargeError

BYTES_PER_HELD_NUMBER = 150
"""What the process holds for each number a value query reads, above DuckDB's own cap.

Measured in one process with no JSON write, on the hourly ``Load.p_set`` of 3,000 buses
split by sign: 117, 145 and 133 bytes over 6.6, 13.1 and 26.3 million numbers."""


def calculate_read_numbers(group_count: int, timestep_count: int) -> int:
    """``timestep_count`` is a column of the caller's arrays: a bucket, a timestep of the
    window or the horizon, or 1 where the statement reduces the time axis away."""
    return max(group_count, 1) * timestep_count


@dataclass(frozen=True)
class ReadLimits:
    budget_bytes: int = DEFAULT_READ_MEMORY_BUDGET_BYTES
    duckdb_memory_limit_bytes: int = DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES

    @property
    def largest_read_numbers(self) -> int:
        spare = self.budget_bytes - self.duckdb_memory_limit_bytes
        return max(spare, 0) // BYTES_PER_HELD_NUMBER

    def calculate_reservation_bytes(self, numbers: int) -> int:
        """What a read of ``numbers`` takes from the budget while it runs: DuckDB's cap,
        which its statements may fill, and the arrays this process holds."""
        return self.duckdb_memory_limit_bytes + numbers * BYTES_PER_HELD_NUMBER

    def validate_read_size(self, numbers: int) -> None:
        """Refuses a read that needs more than the whole budget, before it reads anything.

        ``numbers`` is one for each group and each timestep this process holds a number
        for, so a formula of many divisions holds more than it says, and it does not
        bound what a statement groups inside DuckDB, which DuckDB's own cap bounds."""
        if numbers > self.largest_read_numbers:
            raise QueryTooLargeError(
                f"the read holds {numbers:,} numbers, more than the "
                f"{self.largest_read_numbers:,} one query may read; group by a key of fewer "
                "values, or filter the components the formula reads"
            )


@dataclass(eq=False)
class _Waiter:
    size_bytes: int
    granted: anyio.Event


class ReadBudget:
    """The bytes the value queries' storage reads may hold at once.

    A read waits until its bytes are free, with no time limit and holding no thread. Reads
    start in the order they asked, so a small read never starts ahead of a large one that
    waits, and the large one is never starved. Use it from one ``asyncio`` event loop only.
    A cancelled read gives its bytes back only when its thread ends."""

    def __init__(self, total_bytes: int) -> None:
        self._total_bytes = total_bytes
        self._free_bytes = total_bytes
        self._waiting: deque[_Waiter] = deque()

    @property
    def waiting_reads(self) -> int:
        return len(self._waiting)

    async def run_read[T](self, size_bytes: int, read: Callable[[], T]) -> T:
        """Runs ``read`` in a worker thread once ``size_bytes`` are free, and frees them when
        it ends. ``size_bytes`` must not exceed the budget, which
        ``ReadLimits.validate_read_size`` holds."""
        assert size_bytes <= self._total_bytes, "a read larger than the budget never starts"
        await self._add_reservation(size_bytes)
        abandoned = threading.Event()
        running = asyncio.ensure_future(
            anyio.to_thread.run_sync(partial(_run_unless_abandoned, read, abandoned))
        )
        running.add_done_callback(partial(self._remove_finished_read, size_bytes))
        # Shielded, so a cancelled caller stops waiting but the bytes stay held until the
        # thread ends.
        try:
            return await asyncio.shield(running)
        except asyncio.CancelledError:
            abandoned.set()
            raise

    def _remove_finished_read(self, size_bytes: int, running: asyncio.Future[object]) -> None:
        if not running.cancelled():
            # Taken here, so the error of a read whose caller left is not logged as lost.
            running.exception()
        self._remove_reservation(size_bytes)

    async def _add_reservation(self, size_bytes: int) -> None:
        if not self._waiting and size_bytes <= self._free_bytes:
            self._free_bytes -= size_bytes
            return
        waiter = _Waiter(size_bytes, anyio.Event())
        self._waiting.append(waiter)
        try:
            await waiter.granted.wait()
        except BaseException:
            self._remove_waiter(waiter)
            raise

    def _remove_waiter(self, waiter: _Waiter) -> None:
        # A waiter cancelled after its grant holds bytes; one cancelled before may have held
        # back the waiters behind it.
        if waiter.granted.is_set():
            self._remove_reservation(waiter.size_bytes)
            return
        self._waiting.remove(waiter)
        self._update_waiters()

    def _remove_reservation(self, size_bytes: int) -> None:
        self._free_bytes += size_bytes
        self._update_waiters()

    def _update_waiters(self) -> None:
        while self._waiting and self._waiting[0].size_bytes <= self._free_bytes:
            waiter = self._waiting.popleft()
            self._free_bytes -= waiter.size_bytes
            waiter.granted.set()


class _AbandonedReadError(Exception):
    """A read whose caller left before a thread took it."""


def _run_unless_abandoned[T](read: Callable[[], T], abandoned: threading.Event) -> T:
    if abandoned.is_set():
        raise _AbandonedReadError
    try:
        return read()
    except BaseException as error:
        _clear_error_frames(error)
        raise


def _clear_error_frames(error: BaseException) -> None:
    """The read's bytes are free once it ends, so neither its error nor any error that
    error carries may keep the read's locals."""
    for found in _iterate_error_chain(error):
        traceback.clear_frames(found.__traceback__)


def _iterate_error_chain(error: BaseException) -> Iterator[BaseException]:
    seen: set[int] = set()
    pending: list[BaseException | None] = [error]
    while pending:
        found = pending.pop()
        if found is None or id(found) in seen:
            continue
        seen.add(id(found))
        yield found
        pending.extend((found.__cause__, found.__context__))
        if isinstance(found, BaseExceptionGroup):
            pending.extend(found.exceptions)
