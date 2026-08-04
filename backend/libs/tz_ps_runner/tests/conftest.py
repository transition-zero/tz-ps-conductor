"""A JobStore double for the runner's own tests.

The runner names the port but ships no adapter — picking a backend is the
composition root's job — so its tests supply their own, exactly as the warehouse's
suite does with FakeNetworkWarehouse. Test-only scaffolding, not a real adapter:
it drops its records when the process ends and takes no configuration.

Exposed as a fixture rather than an importable module because every ``tests/``
directory in the workspace resolves to the bare module ``tests``, so importing
across them picks up a different package's conftest.
"""

from __future__ import annotations

import threading
import uuid

import pytest
from tz_ps_datawarehouse import (
    IdempotencyConflictError,
    InMemoryResultStore,
    JobStore,
    UnknownJobError,
)
from tz_ps_models import (
    Job,
    JobCreateResult,
    JobId,
    JobStatus,
    NetworkRef,
    Outcome,
    RecordResult,
)
from tz_ps_runner import Runner


class FakeJobStore(JobStore):
    def __init__(self) -> None:
        self._jobs: dict[JobId, Job] = {}
        self._job_ids_by_key: dict[str, JobId] = {}
        self._lock = threading.Lock()

    def create(
        self, network: NetworkRef | None = None, *, idempotency_key: str | None = None
    ) -> JobCreateResult:
        with self._lock:
            if idempotency_key is None:
                return JobCreateResult(job_id=self._insert(network), is_new=True)
            claimed = self._job_ids_by_key.get(idempotency_key)
            if claimed is not None:
                if self._jobs[claimed].network != network:
                    raise IdempotencyConflictError(idempotency_key)
                return JobCreateResult(job_id=claimed, is_new=False)
            job_id = self._insert(network)
            self._job_ids_by_key[idempotency_key] = job_id
            return JobCreateResult(job_id=job_id, is_new=True)

    def _insert(self, network: NetworkRef | None) -> JobId:
        job_id = JobId(uuid.uuid4().hex)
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
            job = self._require(job_id)
            if job.status.is_terminal:
                return job.status
            self._jobs[job_id] = job.model_copy(update={"status": JobStatus.RUNNING})
            return JobStatus.RUNNING

    def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        with self._lock:
            job = self._require(job_id)
            if job.status.is_terminal:
                return (
                    RecordResult.DUPLICATE
                    if outcome.status is job.status
                    else (RecordResult.CONFLICT)
                )
            self._jobs[job_id] = job.model_copy(
                update={"status": outcome.status, "outcome": outcome}
            )
            return RecordResult.APPLIED

    def _require(self, job_id: JobId) -> Job:
        job = self._jobs.get(job_id)
        if job is None:
            raise UnknownJobError(job_id)
        return job


class UnreachableJobStore(FakeJobStore):
    """A store whose completion write always fails, for the worker's escape path."""

    def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        raise RuntimeError("store unreachable")


@pytest.fixture
def job_store() -> FakeJobStore:
    return FakeJobStore()


@pytest.fixture
def unreachable_job_store() -> UnreachableJobStore:
    return UnreachableJobStore()


@pytest.fixture
def runner(job_store: JobStore) -> Runner:
    return Runner(job_store=job_store, result_store=InMemoryResultStore())
