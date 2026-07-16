"""In-memory JobStore adapter (v1).

Process-local; state lives only for the process lifetime. Guarded by a lock: the
local solver solves on a background thread and completes from there while the
caller's thread reads status through a handle, so ``record_outcome``'s
read-check-write must be atomic. A DB-backed adapter replaces this behind the
same ``JobStore`` port.
"""

from __future__ import annotations

import threading
import uuid

from tz_ps_runner.domain.errors import UnknownJobError
from tz_ps_runner.domain.types import Job, JobId, JobStatus, Outcome
from tz_ps_runner.ports.outbound.job_store import JobStore

_TERMINAL = frozenset({JobStatus.SUCCEEDED, JobStatus.FAILED})


class InMemoryJobStore(JobStore):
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
