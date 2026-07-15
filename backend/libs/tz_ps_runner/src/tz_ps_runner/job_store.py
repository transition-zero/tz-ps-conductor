"""The JobStore seam — status + which outcome, keyed by job id.

The domain's record of a run, deliberately separate from any transport's own
bookkeeping (e.g. a task queue's result backend). ``record_outcome`` is
idempotent: a job already in a terminal state is not flipped by a redelivered
completion. v1 is in-memory; later this becomes a DB-backed adapter.
"""

from __future__ import annotations

import threading
import uuid
from typing import Protocol, runtime_checkable

from tz_ps_runner.types import Job, JobId, JobStatus, Outcome


class UnknownJobError(KeyError):
    """Raised when a job id is not present in the store."""

    def __init__(self, job_id: str) -> None:
        super().__init__(f"no job with id {job_id!r}")
        self.job_id = job_id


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


class InMemoryJobStore(JobStore):
    """Process-local JobStore. State lives only for the process lifetime.

    Guarded by a lock: the local backend solves on a background thread and
    completes from there while the caller's thread reads status through a
    handle, so ``record_outcome``'s read-check-write must be atomic.
    """

    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()

    def create(self) -> JobId:
        job_id = JobId(uuid.uuid4().hex)
        with self._lock:
            self._jobs[job_id] = Job(job_id=job_id, status=JobStatus.SUBMITTED)
        return job_id

    def get(self, job_id: str) -> Job | None:
        with self._lock:
            return self._jobs.get(job_id)

    def mark_running(self, job_id: str) -> None:
        with self._lock:
            job = self._require(job_id)
            self._jobs[job_id] = Job(job_id=job.job_id, status=JobStatus.RUNNING)

    def record_outcome(self, job_id: str, outcome: Outcome) -> None:
        with self._lock:
            job = self._require(job_id)
            if job.status in _TERMINAL:
                # Redelivered completion; the first terminal outcome stands.
                return
            self._jobs[job_id] = Job(job_id=job.job_id, status=outcome.status, outcome=outcome)

    def _require(self, job_id: str) -> Job:
        # Callers hold self._lock; the lock is non-reentrant so this must not
        # re-acquire it.
        job = self._jobs.get(job_id)
        if job is None:
            raise UnknownJobError(job_id)
        return job


_TERMINAL = frozenset({JobStatus.SUCCEEDED, JobStatus.FAILED})
