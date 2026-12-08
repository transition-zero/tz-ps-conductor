"""The stop of a process ends each solve that it runs, so that the process leaves no solve
behind and the next process continues every one at once. Without it a solve keeps the beat
of its executor, and the next process waits the take-over limit."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from typing import Final

from tz_ps_ports import SolveStoppedError


class _SolvesInThisProcess:
    def __init__(self) -> None:
        self._changed = threading.Condition()
        self._job_ids: list[str] = []
        self._is_stopping = False

    @contextmanager
    def add_solve(self, job_id: str) -> Iterator[None]:
        """The solve is added under the lock, so a stop either refuses it here or waits for
        it to leave."""
        with self._changed:
            self._validate_not_stopping()
            self._job_ids.append(job_id)
        try:
            yield
        finally:
            with self._changed:
                self._job_ids.remove(job_id)
                self._changed.notify_all()

    def validate_not_stopping(self) -> None:
        with self._changed:
            self._validate_not_stopping()

    def _validate_not_stopping(self) -> None:
        if self._is_stopping:
            raise SolveStoppedError

    def stop_each(self, timeout_seconds: float) -> list[str]:
        with self._changed:
            self._is_stopping = True
            self._changed.wait_for(lambda: not self._job_ids, timeout_seconds)
            return list(self._job_ids)

    def start_each(self) -> None:
        with self._changed:
            self._is_stopping = False


_SOLVES: Final = _SolvesInThisProcess()


def add_solve_in_this_process(job_id: str) -> AbstractContextManager[None]:
    """Holds the solve step of a job from its start, so a stop waits for a solve that has
    not reached its solver yet. Raises ``SolveStoppedError`` while this process stops."""
    return _SOLVES.add_solve(job_id)


def validate_the_solves_are_not_stopping() -> None:
    """Raises ``SolveStoppedError`` while this process stops. A solver that can end its
    solve asks this while it solves."""
    _SOLVES.validate_not_stopping()


def stop_solves_in_this_process(timeout_seconds: float) -> list[str]:
    """Refuses every solve from now until ``start_solves_in_this_process``, and answers the
    jobs whose solve step still runs after ``timeout_seconds``."""
    return _SOLVES.stop_each(timeout_seconds)


def start_solves_in_this_process() -> None:
    _SOLVES.start_each()
