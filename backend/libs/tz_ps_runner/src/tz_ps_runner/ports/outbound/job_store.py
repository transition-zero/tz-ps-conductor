"""The JobStore outbound (driven) port: the domain's record of a run, keyed by job id.

Adapters: ``adapters.outbound.in_memory_job_store`` (v1), a DB-backed store later.
"""

from __future__ import annotations

from typing import Protocol

from tz_ps_runner.domain.types import Job, JobId, Outcome


class JobStore(Protocol):
    def create(self) -> JobId:
        """Create a job in the SUBMITTED state and return its id."""
        ...

    def get(self, job_id: JobId) -> Job | None: ...

    def mark_running(self, job_id: JobId) -> None:
        """Advance a job to RUNNING, unless already terminal. Raises UnknownJobError if absent."""
        ...

    def record_outcome(self, job_id: JobId, outcome: Outcome) -> None:
        """Attach a terminal outcome. First terminal write wins; a redelivery of the
        same status is a no-op, a conflicting one raises ConflictingOutcomeError."""
        ...
