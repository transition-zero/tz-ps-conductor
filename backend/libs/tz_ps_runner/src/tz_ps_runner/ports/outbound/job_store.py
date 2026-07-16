"""The JobStore outbound (driven) port.

The domain's record of a run — status + outcome, keyed by job id — deliberately
separate from any transport's own bookkeeping (e.g. a task queue's result
solver). ``record_outcome`` is idempotent: a job already in a terminal state is
not flipped by a redelivered completion.

Adapters implementing this port: ``adapters.outbound.in_memory_job_store`` (v1),
a DB-backed store later.
"""

from __future__ import annotations

from typing import Protocol, runtime_checkable

from tz_ps_runner.domain.types import Job, JobId, Outcome


@runtime_checkable
class JobStore(Protocol):
    def create(self) -> JobId:
        """Create a new job in the SUBMITTED state and return its id."""
        ...

    def get(self, job_id: str) -> Job | None:
        """The job with this id, or None if unknown."""
        ...

    def mark_running(self, job_id: str) -> None:
        """Advance a job to RUNNING. Raises UnknownJobError if absent."""
        ...

    def record_outcome(self, job_id: str, outcome: Outcome) -> None:
        """Attach a terminal outcome. Idempotent: first terminal write wins.

        Raises UnknownJobError if the job is absent.
        """
        ...
