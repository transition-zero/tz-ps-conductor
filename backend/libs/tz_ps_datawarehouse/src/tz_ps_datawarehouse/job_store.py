"""The JobStore outbound (driven) port: one attempt to execute a run, keyed by job id,
and the dispatch tracking a durable executor needs on top of it.
"""

from __future__ import annotations

from typing import NamedTuple, Protocol

from tz_ps_models import Job, JobId, JobStatus, Outcome, RecordResult, RunId


class JobStore(Protocol):
    def create(self, run_id: RunId) -> JobId:
        """Create a job in the SUBMITTED state as an attempt at ``run_id``.

        Deduplicating a resubmission is the run's job, not this one: a retry of a run
        that failed is a second attempt at the same solve and must create a second
        record here.
        """
        ...

    def get(self, job_id: JobId) -> Job:
        """Load a job by id. Raises UnknownJobError if absent."""
        ...

    def exists(self, job_id: JobId) -> bool: ...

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

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list(self, run_id: RunId | None = None) -> list[Job]:
        """Jobs in creation order, optionally only the attempts at one run."""
        ...


class PendingDispatch(NamedTuple):
    """A non-terminal job and the workflow last dispatched for it, if any."""

    job_id: JobId
    workflow_id: str | None


class DurableJobStore(JobStore, Protocol):
    def record_dispatch(self, job_id: JobId, workflow_id: str) -> None:
        """Note the workflow now carrying this job.

        Written before the workflow is enqueued: a crash in between leaves an id
        whose workflow does not exist, which reconciliation can see and fail. The
        reverse order would leave a live workflow the store cannot find. Raises
        UnknownJobError if the job is absent.
        """
        ...

    def pending_dispatches(self) -> list[PendingDispatch]: ...
