"""The JobStore contract, exercised against every adapter that claims it.

A new backend joins via the `job_store` fixture's params, not by copying assertions.
"""

from __future__ import annotations

import logging

import pytest
from tz_ps_datawarehouse import JobStore, UnknownJobError
from tz_ps_models import (
    FailureReason,
    JobId,
    JobStatus,
    Outcome,
    RecordResult,
    ResultRef,
    RunId,
)

# A job names the run it is an attempt at; no adapter checks that the run exists,
# because SQLite enforces a foreign key only with a per-connection pragma.
RUN = RunId("run-1")


def test_a_new_job_starts_submitted(job_store: JobStore) -> None:
    job = job_store.get(job_store.create(RUN))

    assert job.status is JobStatus.SUBMITTED


def test_a_new_job_names_the_run_it_attempts(job_store: JobStore) -> None:
    assert job_store.get(job_store.create(RUN)).run_id == RUN


def test_mark_running_advances_a_live_job(job_store: JobStore) -> None:
    job_id = job_store.create(RUN)

    job_store.mark_running(job_id)

    job = job_store.get(job_id)
    assert job.status is JobStatus.RUNNING


def test_get_raises_for_an_unknown_job(job_store: JobStore) -> None:
    with pytest.raises(UnknownJobError):
        job_store.get(JobId("nope"))


def test_exists_answers_without_raising(job_store: JobStore) -> None:
    assert job_store.exists(job_store.create(RUN))
    assert not job_store.exists(JobId("nope"))


def test_listing_is_empty_for_a_fresh_store(job_store: JobStore) -> None:
    assert job_store.list() == []


def test_listing_returns_every_created_job(job_store: JobStore) -> None:
    first = job_store.create(RUN)
    second = job_store.create(RUN)

    assert {job.job_id for job in job_store.list()} == {first, second}


def test_listing_by_run_returns_only_that_run_s_attempts(job_store: JobStore) -> None:
    retried = [job_store.create(RUN), job_store.create(RUN)]
    job_store.create(RunId("run-2"))

    assert [job.job_id for job in job_store.list(RUN)] == retried


def test_mark_running_on_an_unknown_job_raises(job_store: JobStore) -> None:
    with pytest.raises(UnknownJobError):
        job_store.mark_running(JobId("nope"))


def test_record_outcome_on_an_unknown_job_raises(job_store: JobStore) -> None:
    with pytest.raises(UnknownJobError):
        job_store.record_outcome(JobId("nope"), Outcome.success(ResultRef(key="k")))


def test_a_late_mark_running_does_not_resurrect_a_succeeded_job(job_store: JobStore) -> None:
    job_id = job_store.create(RUN)
    job_store.record_outcome(job_id, Outcome.success(ResultRef(key="results-1")))

    assert job_store.mark_running(job_id) is JobStatus.SUCCEEDED

    job = job_store.get(job_id)
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="results-1")


def test_mark_running_returns_running_when_applied(job_store: JobStore) -> None:
    assert job_store.mark_running(job_store.create(RUN)) is JobStatus.RUNNING


def test_a_late_mark_running_does_not_reopen_a_terminal_job_to_a_second_write(
    job_store: JobStore,
) -> None:
    job_id = job_store.create(RUN)
    job_store.record_outcome(job_id, Outcome.success(ResultRef(key="results-1")))

    job_store.mark_running(job_id)
    assert job_store.record_outcome(job_id, Outcome.failure(FailureReason.INFEASIBLE)) is (
        RecordResult.CONFLICT
    )

    job = job_store.get(job_id)
    assert job.status is JobStatus.SUCCEEDED


def test_a_conflicting_terminal_write_is_refused_and_logged(
    job_store: JobStore, caplog: pytest.LogCaptureFixture
) -> None:
    job_id = job_store.create(RUN)

    job_store.record_outcome(job_id, Outcome.success(ResultRef(key="first")))
    with caplog.at_level(logging.ERROR):
        result = job_store.record_outcome(job_id, Outcome.failure(FailureReason.TIMED_OUT))

    assert result is RecordResult.CONFLICT
    assert any("conflicting outcome" in record.message for record in caplog.records)

    job = job_store.get(job_id)
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="first")


def test_a_redelivered_terminal_write_of_the_same_status_is_a_duplicate(
    job_store: JobStore,
) -> None:
    job_id = job_store.create(RUN)

    assert job_store.record_outcome(job_id, Outcome.success(ResultRef(key="first"))) is (
        RecordResult.APPLIED
    )
    assert job_store.record_outcome(job_id, Outcome.success(ResultRef(key="second"))) is (
        RecordResult.DUPLICATE
    )

    job = job_store.get(job_id)
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="first")


def test_the_run_outlives_a_terminal_write(job_store: JobStore) -> None:
    job_id = job_store.create(RUN)

    job_store.record_outcome(job_id, Outcome.success(ResultRef(key="k")))

    assert job_store.get(job_id).run_id == RUN


def test_listing_is_ordered_by_creation(job_store: JobStore) -> None:
    created = [job_store.create(RUN) for _ in range(5)]

    assert [job.job_id for job in job_store.list()] == created


def test_a_retry_of_a_run_is_a_second_job(job_store: JobStore) -> None:
    """Deduplicating a resubmission is the run store's job; this one never collapses
    two attempts at the same solve."""
    assert job_store.create(RUN) != job_store.create(RUN)
