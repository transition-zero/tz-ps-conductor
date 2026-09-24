"""mark_stranded_jobs_failed: the only jobs it touches are the ones no workflow will run."""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_durable_runner import mark_stranded_jobs_failed
from tz_ps_models import FailureReason, JobStatus, Outcome, RecordResult

RUN = "run-1"


class RecordingCompletion:
    def __init__(self, store: SqliteRunStore) -> None:
        self._store = store
        self.failed: list[str] = []

    def record_outcome(self, job_id: str, outcome: Outcome) -> RecordResult:
        self.failed.append(job_id)
        return self._store.record_outcome(job_id, outcome)


@pytest.fixture
def store(tmp_path: Path) -> SqliteRunStore:
    return SqliteRunStore(StorageConfig(root_path=str(tmp_path)).jobs_url)


def test_a_job_that_was_never_dispatched_is_failed(store: SqliteRunStore) -> None:
    job_id = store.create_job(RUN)

    assert mark_stranded_jobs_failed(store, RecordingCompletion(store)) == [job_id]

    job = store.get_job(job_id)
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.DISPATCH_ERROR


def test_the_failure_goes_through_the_completion_seam(store: SqliteRunStore) -> None:
    # Not straight to the store: the seam is what releases anything waiting.
    job_id = store.create_job(RUN)
    completion = RecordingCompletion(store)

    mark_stranded_jobs_failed(store, completion)

    assert completion.failed == [job_id]


def test_a_finished_job_is_left_alone(store: SqliteRunStore) -> None:
    job_id = store.create_job(RUN)
    store.record_outcome(job_id, Outcome.build_failure(FailureReason.INFEASIBLE))

    assert mark_stranded_jobs_failed(store, RecordingCompletion(store)) == []


def test_nothing_pending_means_nothing_failed(store: SqliteRunStore) -> None:
    assert mark_stranded_jobs_failed(store, RecordingCompletion(store)) == []
