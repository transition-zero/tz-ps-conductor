"""In-memory JobStore adapter (v1); state lives only for the process lifetime.

Lock-guarded because the solve thread completes while the caller's thread reads.
A DB-backed adapter replaces this behind the same ``JobStore`` port.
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
        self._jobs: dict[JobId, Job] = {}
        self._lock = threading.Lock()

    def create(self) -> JobId:
        job_id = JobId(uuid.uuid4().hex)
        with self._lock:
            self._jobs[job_id] = Job(job_id=job_id, status=JobStatus.SUBMITTED)
        return job_id

    def get(self, job_id: JobId) -> Job | None:
        with self._lock:
            return self._jobs.get(job_id)

    def mark_running(self, job_id: JobId) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise UnknownJobError(job_id)
            if job.status in _TERMINAL:
                # A late or redelivered 'started' must not resurrect a finished job:
                # rebuilding it would drop the outcome (orphaning its ResultRef) and
                # reopen record_outcome's terminal guard to a second, later write.
                return
            self._jobs[job_id] = Job(job_id=job.job_id, status=JobStatus.RUNNING)

    def record_outcome(self, job_id: JobId, outcome: Outcome) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise UnknownJobError(job_id)
            has_already_recorded_final = job.status in _TERMINAL
            if has_already_recorded_final:
                return
            self._jobs[job_id] = Job(job_id=job.job_id, status=outcome.status, outcome=outcome)
