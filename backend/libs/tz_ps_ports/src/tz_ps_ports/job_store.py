"""The JobStore outbound (driven) port: the domain's record of a run, keyed by job id.

Adapters: ``tz_ps_runner.adapters.outbound.in_memory_job_store`` (v1), a DB-backed
store later.
"""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import Job, JobId, JobStatus, NetworkRef, Outcome, RecordResult


class JobStore(Protocol):
    def create(self, network: NetworkRef | None = None) -> JobId:
        """Create a job in the SUBMITTED state and return its id.

        ``network`` records which stored network and version the run is for; None when
        the run came from a model that was never saved.
        """
        ...

    def get(self, job_id: JobId) -> Job | None: ...

    def list_jobs(self) -> list[Job]: ...

    def mark_running(self, job_id: JobId) -> JobStatus:
        """Advance a job to RUNNING and return its status after the call.

        Returns RUNNING when applied. If the job is already terminal it is left
        untouched and its terminal status is returned — a late or redelivered
        'started' is absorbed, not an error, so an out-of-process caller can ack the
        delivery instead of looping. Raises UnknownJobError if the job is absent.
        """
        ...

    def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        """Attach a terminal outcome and report the disposition.

        APPLIED when written; DUPLICATE if the same terminal status was already
        recorded (first write stands); CONFLICT if a *different* terminal status was
        refused — a genuine fault the adapter logs, which an out-of-process caller
        should alert on and ack, never retry. Raises UnknownJobError if absent.
        """
        ...
