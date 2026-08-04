"""The JobStore outbound (driven) port: the domain's record of a run, keyed by job id,
and the DispatchLog a durable executor needs on top of it.

Adapters: ``adapters.outbound.sqlite_job_store``; a Postgres sibling later.
"""

from __future__ import annotations

from typing import NamedTuple, Protocol

from tz_ps_models import Job, JobCreateResult, JobId, JobStatus, NetworkRef, Outcome, RecordResult


class JobStore(Protocol):
    def create(
        self, network: NetworkRef | None = None, *, idempotency_key: str | None = None
    ) -> JobCreateResult:
        """Create a job in the SUBMITTED state and report the disposition.

        ``network`` records which stored network and version the run is for; None when
        the run came from a model that was never saved.

        ``idempotency_key`` lets a client retry a submission it never got an answer for
        without queueing the work twice. An implementer must guarantee:

        - key None — always a fresh job, ``is_new`` True, and nothing recorded against
          any key.
        - key "" — raises EmptyIdempotencyKeyError. That is what an unset or defaulted
          config value looks like, and claiming it would collapse unrelated submissions
          onto one job. A caller wanting no deduplication passes None.
        - key unseen — a fresh job, ``is_new`` True, with the key recorded *in the same
          atomic step* as the job. Two concurrent claims on one key must not both create.
        - key seen, same ``network`` — the existing job id, ``is_new`` False.
        - key seen, different ``network`` — raises IdempotencyConflictError. Returning
          the original job would silently run something other than what was asked for.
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


class PendingDispatch(NamedTuple):
    """A non-terminal job and the workflow last dispatched for it, if any."""

    job_id: JobId
    workflow_id: str | None


class DispatchLog(Protocol):
    def record_dispatch(self, job_id: JobId, workflow_id: str) -> None:
        """Note the workflow now carrying this job.

        Written before the workflow is enqueued: a crash in between leaves an id
        whose workflow does not exist, which reconciliation can see and fail. The
        reverse order would leave a live workflow the store cannot find. Raises
        UnknownJobError if the job is absent.
        """
        ...


class DurableJobStore(JobStore, DispatchLog, Protocol):
    """A store that can both hold job records and track the workflows carrying them.

    A backend that cannot do the second cannot support durable execution, so the
    composition root's wiring will not type-check against it.
    """

    def pending_dispatches(self) -> list[PendingDispatch]: ...
