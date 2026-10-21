"""The Executor contract — how/where a solve runs.

The async seam: an in-process executor runs the solve on a thread; later a
Celery / pub-sub / remote executor runs it on a worker or delegates it.
``submit_solve`` is fire-and-forget — it schedules the work and returns; the outcome
is recorded later by an event or callback triggered by another process (typically).
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Protocol

from tz_ps_models import NetworkRef


class Executor(Protocol):
    def submit_solve(self, job_id: str, network: NetworkRef, params: Mapping[str, object]) -> None:
        """Schedule the solve for this job off the caller's thread and return.

        The implementer reads the version ``network`` names; a whole network must not
        be written into a durable queue per job.
        """
        ...

    def cancel_solve(self, job_id: str) -> None:
        """Ask the solve of this job to stop, if it runs, and return without waiting. Never
        raise for a job this executor does not hold, nor for one already finished. The
        caller records a job cancelled before it starts; a running one records its own
        outcome when it stops."""
        ...


class ImportExecutor(Protocol):
    """Kept apart from ``Executor`` because an import is not a solve: a solve-only
    executor owes it nothing."""

    def submit_import(self, import_id: str) -> None:
        """Schedule the import off the caller's thread and return. The implementer reads
        the request from the import's record, never from a queue payload."""
        ...
