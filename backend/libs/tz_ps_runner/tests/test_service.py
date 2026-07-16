"""The ambient composition: one store, one completion handler.

update_job_status is the single handler both the in-process solver and inbound
event adapters use, so status-update logic lives in one place. configure() swaps
the ambient stores (a DB later, or a fresh pair per test).
"""

from __future__ import annotations

import pytest
from tz_ps_runner import (
    FailureReason,
    InMemoryJobStore,
    InMemoryResultStore,
    JobId,
    JobStatus,
    Outcome,
    ResultRef,
    UnknownJobError,
    configure,
    job_store,
    result_store,
    update_job_status,
)


def test_update_job_status_records_against_the_ambient_store() -> None:
    job_id = job_store().create()

    update_job_status(job_id, Outcome.success(ResultRef(key="results/x")))

    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_update_job_status_is_idempotent() -> None:
    job_id = job_store().create()
    first = Outcome.success(ResultRef(key="results/first"))

    update_job_status(job_id, first)
    update_job_status(job_id, Outcome.failure(FailureReason.INFEASIBLE))

    job = job_store().get(job_id)
    assert job is not None
    assert job.outcome == first


def test_update_job_status_for_unknown_job_raises() -> None:
    with pytest.raises(UnknownJobError):
        update_job_status(
            JobId("no-such-job"), Outcome.failure(FailureReason.UNKNOWN, detail="boom")
        )


def test_configure_swaps_the_ambient_stores() -> None:
    fresh_jobs = InMemoryJobStore()
    fresh_results = InMemoryResultStore()

    configure(job_store=fresh_jobs, result_store=fresh_results)

    assert job_store() is fresh_jobs
    assert result_store() is fresh_results


def test_configure_only_replaces_what_is_passed() -> None:
    original_results = result_store()
    new_jobs = InMemoryJobStore()

    configure(job_store=new_jobs)

    assert job_store() is new_jobs
    assert result_store() is original_results
