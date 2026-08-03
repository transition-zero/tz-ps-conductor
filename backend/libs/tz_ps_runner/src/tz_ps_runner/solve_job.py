"""SolveJob — the awaitable view of a submitted solve.

Un-awaited it is a passive handle: nothing pushes into it, and every read
(status/outcome/result) goes back through the runner. Awaiting it suspends until
the job reaches a terminal outcome: it wakes on the completion event and, as a
fallback, re-checks the store every ``poll_seconds`` in case the event was
delivered to another process sharing the stores.
"""

from __future__ import annotations

import asyncio
from collections.abc import Generator
from dataclasses import dataclass
from typing import Any

from tz_ps_models import JobId, JobStatus, Outcome, SolveResult

from tz_ps_runner.runner import Runner

DEFAULT_POLL_SECONDS = 1.0


@dataclass(frozen=True)
class SolveJob:
    job_id: JobId
    runner: Runner
    poll_seconds: float = DEFAULT_POLL_SECONDS

    def status(self) -> JobStatus:
        """The current lifecycle status of the job."""
        return self.runner.status(self.job_id)

    def outcome(self) -> Outcome | None:
        """The terminal outcome of the job, or None until it finishes."""
        return self.runner.outcome(self.job_id)

    def result(self) -> SolveResult:
        """The solved results; raises JobNotFinishedError unless the job has succeeded."""
        return self.runner.result(self.job_id)

    def __await__(self) -> Generator[Any, None, SolveJob]:
        return self._wait_until_terminal().__await__()

    async def _wait_until_terminal(self) -> SolveJob:
        completion = asyncio.wrap_future(self.runner.terminal_future(self.job_id))
        try:
            # The store is the truth: guarding on the outcome covers a completion
            # event that woke a different process.
            while self.outcome() is None:
                await asyncio.wait({completion}, timeout=self.poll_seconds)
        finally:
            self.runner.discard_waiter(self.job_id)
        return self
