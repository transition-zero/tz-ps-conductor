"""Phase 1: the JobStore seam — status + which outcome, keyed by job id.

This is the domain's record of a run, deliberately separate from any transport's
own bookkeeping. v1 is in-memory; later it becomes a DB-backed adapter.
"""

from __future__ import annotations

import pytest
from tz_ps_runner import (
    FailureReason,
    InMemoryJobStore,
    JobStatus,
    Outcome,
    ResultRef,
    UnknownJobError,
)


def test_create_starts_a_job_as_submitted() -> None:
    store = InMemoryJobStore()

    job_id = store.create()

    job = store.get(job_id)
    assert job is not None
    assert job.job_id == job_id
    assert job.status is JobStatus.SUBMITTED
    assert job.outcome is None


def test_get_unknown_job_returns_none() -> None:
    store = InMemoryJobStore()

    assert store.get("no-such-job") is None


def test_mark_running_advances_status() -> None:
    store = InMemoryJobStore()
    job_id = store.create()

    store.mark_running(job_id)

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.RUNNING


def test_record_success_stores_outcome_and_flips_status() -> None:
    store = InMemoryJobStore()
    job_id = store.create()
    outcome = Outcome.success(ResultRef(key="results/x"))

    store.record_outcome(job_id, outcome)

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome == outcome


def test_record_failure_flips_status_to_failed() -> None:
    store = InMemoryJobStore()
    job_id = store.create()

    store.record_outcome(job_id, Outcome.failure(FailureReason.TIMED_OUT))

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED


def test_record_outcome_is_idempotent_first_write_wins() -> None:
    # Completions get delivered more than once (webhook/queue redelivery). A job
    # that has already reached a terminal state must not be flipped by a second
    # delivery — the first outcome stands.
    store = InMemoryJobStore()
    job_id = store.create()
    first = Outcome.success(ResultRef(key="results/first"))
    second = Outcome.failure(FailureReason.INFEASIBLE)

    store.record_outcome(job_id, first)
    store.record_outcome(job_id, second)

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome == first


def test_record_outcome_for_unknown_job_raises() -> None:
    store = InMemoryJobStore()

    with pytest.raises(UnknownJobError):
        store.record_outcome("no-such-job", Outcome.failure(FailureReason.UNKNOWN, detail="boom"))
