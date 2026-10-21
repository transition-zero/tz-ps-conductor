"""SolveRun — the awaitable view of a submitted solve.

Un-awaited it is a passive handle: nothing pushes into it, and every read
(get_status/find_outcome/get_result) goes back through the runner. Awaiting it suspends until
the run reaches a terminal outcome: it wakes on the completion event and, as a
fallback, re-checks the store every ``poll_seconds`` in case the event was
delivered to another process sharing the stores.
"""

from __future__ import annotations

import asyncio
from collections.abc import Generator
from dataclasses import dataclass
from typing import Any

from tz_ps_models import JobStatus, Outcome, RunResult

from tz_ps_runner.runner import Runner

DEFAULT_POLL_SECONDS = 1.0


@dataclass(frozen=True)
class SolveRun:
    run_id: str
    runner: Runner
    poll_seconds: float = DEFAULT_POLL_SECONDS

    def get_status(self) -> JobStatus:
        return self.runner.get_status(self.run_id)

    def find_outcome(self) -> Outcome | None:
        return self.runner.find_outcome(self.run_id)

    def get_result(self) -> RunResult:
        return self.runner.get_result(self.run_id)

    def cancel(self) -> None:
        """Returns before the run has stopped; await the run to wait for its outcome."""
        self.runner.cancel(self.run_id)

    def __await__(self) -> Generator[Any, None, SolveRun]:
        return self._wait_until_terminal().__await__()

    async def _wait_until_terminal(self) -> SolveRun:
        attempt = self.runner.build_attempt_completion(self.run_id)
        completion = asyncio.wrap_future(attempt.future)
        try:
            # The store is the truth: guarding on the outcome covers a completion
            # event that woke a different process.
            while self.find_outcome() is None:
                await asyncio.wait({completion}, timeout=self.poll_seconds)
        finally:
            self.runner.discard_waiter(attempt.job_id)
        return self
