"""In-memory JobStore adapter (v1); state lives only for the process lifetime."""

from __future__ import annotations

import logging
import threading
import uuid

from tz_ps_models import Job, JobId, JobStatus, NetworkRef, Outcome, RecordResult
from tz_ps_ports import JobStore, UnknownJobError

logger = logging.getLogger(__name__)

_TERMINAL = frozenset({JobStatus.SUCCEEDED, JobStatus.FAILED})


class InMemoryJobStore(JobStore):
    def __init__(self) -> None:
        self._jobs: dict[JobId, Job] = {}
        self._lock = threading.Lock()

    def create(self, network: NetworkRef | None = None) -> JobId:
        job_id = JobId(uuid.uuid4().hex)
        with self._lock:
            self._jobs[job_id] = Job(job_id=job_id, status=JobStatus.SUBMITTED, network=network)
        return job_id

    def get(self, job_id: JobId) -> Job | None:
        with self._lock:
            return self._jobs.get(job_id)

    def list_jobs(self) -> list[Job]:
        with self._lock:
            return list(self._jobs.values())

    def mark_running(self, job_id: JobId) -> JobStatus:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise UnknownJobError(job_id)
            if job.status in _TERMINAL:
                # A late or redelivered 'started' must not resurrect a finished job:
                # rebuilding it would drop the outcome (orphaning its ResultRef) and
                # reopen record_outcome's terminal guard to a second, later write. It
                # carries no conflicting data, so we absorb it and report the terminal
                # status back — the caller sees RUNNING wasn't persisted without a raise.
                return job.status
            # model_copy, not a fresh Job: rebuilding field-by-field silently drops
            # any field this method does not name (it dropped `network` once already).
            self._jobs[job_id] = job.model_copy(update={"status": JobStatus.RUNNING})
            return JobStatus.RUNNING

    def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise UnknownJobError(job_id)
            has_already_recorded_final = job.status in _TERMINAL
            if has_already_recorded_final:
                # First terminal write wins. A redelivery of the same terminal status
                # is a harmless duplicate; a *different* one is a genuine contradiction
                # we refuse and log, but do not raise — an out-of-process caller can ack
                # the delivery instead of looping on an event that can never apply.
                if outcome.status is job.status:
                    return RecordResult.DUPLICATE
                logger.error(
                    "conflicting outcome for job %r: recorded %s, refused %s",
                    job_id,
                    job.status.value,
                    outcome.status.value,
                )
                return RecordResult.CONFLICT
            self._jobs[job_id] = job.model_copy(
                update={"status": outcome.status, "outcome": outcome}
            )
            return RecordResult.APPLIED
