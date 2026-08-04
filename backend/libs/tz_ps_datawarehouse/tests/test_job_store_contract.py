"""The JobStore contract, exercised against every adapter that claims it.

A new backend joins by adding a param to `job_store`, not by copying assertions.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor

import pytest
from tz_ps_datawarehouse import IdempotencyConflictError, JobStore, SqliteJobStore, UnknownJobError
from tz_ps_models import (
    FailureReason,
    JobId,
    JobStatus,
    NetworkRef,
    Outcome,
    RecordResult,
    ResultRef,
)


@pytest.fixture(params=["sqlite-file"])
def job_store(request: pytest.FixtureRequest, database_url: str) -> Iterator[JobStore]:
    if request.param == "sqlite-file":
        yield SqliteJobStore(database_url)
        return
    raise AssertionError(f"unknown job store backend {request.param!r}")


def test_a_new_job_starts_submitted(job_store: JobStore) -> None:
    job = job_store.get(job_store.create().job_id)

    assert job is not None
    assert job.status is JobStatus.SUBMITTED


def test_mark_running_advances_a_live_job(job_store: JobStore) -> None:
    job_id = job_store.create().job_id

    job_store.mark_running(job_id)

    job = job_store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.RUNNING


def test_get_is_none_for_an_unknown_job(job_store: JobStore) -> None:
    assert job_store.get(JobId("nope")) is None


def test_list_jobs_is_empty_for_a_fresh_store(job_store: JobStore) -> None:
    assert job_store.list_jobs() == []


def test_list_jobs_returns_every_created_job(job_store: JobStore) -> None:
    first = job_store.create().job_id
    second = job_store.create().job_id

    assert {job.job_id for job in job_store.list_jobs()} == {first, second}


def test_mark_running_on_an_unknown_job_raises(job_store: JobStore) -> None:
    with pytest.raises(UnknownJobError):
        job_store.mark_running(JobId("nope"))


def test_record_outcome_on_an_unknown_job_raises(job_store: JobStore) -> None:
    with pytest.raises(UnknownJobError):
        job_store.record_outcome(JobId("nope"), Outcome.success(ResultRef(key="k")))


def test_a_late_mark_running_does_not_resurrect_a_succeeded_job(job_store: JobStore) -> None:
    job_id = job_store.create().job_id
    job_store.record_outcome(job_id, Outcome.success(ResultRef(key="results-1")))

    assert job_store.mark_running(job_id) is JobStatus.SUCCEEDED

    job = job_store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="results-1")


def test_mark_running_returns_running_when_applied(job_store: JobStore) -> None:
    assert job_store.mark_running(job_store.create().job_id) is JobStatus.RUNNING


def test_a_late_mark_running_does_not_reopen_a_terminal_job_to_a_second_write(
    job_store: JobStore,
) -> None:
    job_id = job_store.create().job_id
    job_store.record_outcome(job_id, Outcome.success(ResultRef(key="results-1")))

    job_store.mark_running(job_id)
    assert job_store.record_outcome(job_id, Outcome.failure(FailureReason.INFEASIBLE)) is (
        RecordResult.CONFLICT
    )

    job = job_store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_a_conflicting_terminal_write_is_refused_and_logged(
    job_store: JobStore, caplog: pytest.LogCaptureFixture
) -> None:
    job_id = job_store.create().job_id

    job_store.record_outcome(job_id, Outcome.success(ResultRef(key="first")))
    with caplog.at_level(logging.ERROR):
        result = job_store.record_outcome(job_id, Outcome.failure(FailureReason.TIMED_OUT))

    assert result is RecordResult.CONFLICT
    assert any("conflicting outcome" in record.message for record in caplog.records)

    job = job_store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="first")


def test_a_redelivered_terminal_write_of_the_same_status_is_a_duplicate(
    job_store: JobStore,
) -> None:
    job_id = job_store.create().job_id

    assert job_store.record_outcome(job_id, Outcome.success(ResultRef(key="first"))) is (
        RecordResult.APPLIED
    )
    assert job_store.record_outcome(job_id, Outcome.success(ResultRef(key="second"))) is (
        RecordResult.DUPLICATE
    )

    job = job_store.get(job_id)
    assert job is not None
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="first")


def test_a_job_from_an_unsaved_model_has_no_network(job_store: JobStore) -> None:
    job = job_store.get(job_store.create().job_id)

    assert job is not None
    assert job.network is None


def test_the_network_ref_outlives_a_terminal_write(job_store: JobStore) -> None:
    network = NetworkRef(project="demo", name="grid")
    job_id = job_store.create(network).job_id

    job_store.record_outcome(job_id, Outcome.success(ResultRef(key="k")))

    # record_outcome rebuilds the Job without a network; the column must not be cleared.
    job = job_store.get(job_id)
    assert job is not None
    assert job.network == network


def test_list_jobs_is_ordered_by_creation(job_store: JobStore) -> None:
    created = [job_store.create().job_id for _ in range(5)]

    assert [job.job_id for job in job_store.list_jobs()] == created


# ---------------------------------------------------------------- idempotency


def test_a_replayed_idempotency_key_returns_the_first_job(job_store: JobStore) -> None:
    network = NetworkRef(project="acme", name="baseline")

    first = job_store.create(network, idempotency_key="retry-me")
    second = job_store.create(network, idempotency_key="retry-me")

    assert second.job_id == first.job_id


def test_a_replayed_idempotency_key_does_not_create_a_second_job(job_store: JobStore) -> None:
    network = NetworkRef(project="acme", name="baseline")

    job_store.create(network, idempotency_key="retry-me")
    job_store.create(network, idempotency_key="retry-me")

    assert len(job_store.list_jobs()) == 1


def test_a_first_claim_on_an_idempotency_key_is_new(job_store: JobStore) -> None:
    assert job_store.create(idempotency_key="fresh").is_new is True


def test_a_replayed_claim_on_an_idempotency_key_is_not_new(job_store: JobStore) -> None:
    job_store.create(idempotency_key="retry-me")

    assert job_store.create(idempotency_key="retry-me").is_new is False


def test_creating_without_an_idempotency_key_never_dedups(job_store: JobStore) -> None:
    assert job_store.create().job_id != job_store.create().job_id


def test_an_idempotency_key_replayed_for_another_network_raises(job_store: JobStore) -> None:
    job_store.create(NetworkRef(project="acme", name="baseline"), idempotency_key="retry-me")

    with pytest.raises(IdempotencyConflictError):
        job_store.create(NetworkRef(project="acme", name="expansion"), idempotency_key="retry-me")


def test_concurrent_claims_on_one_idempotency_key_create_one_job(job_store: JobStore) -> None:
    """The unique index settles this, not the in-process lock: a second writer's
    insert loses and is replayed onto the winner's job."""
    network = NetworkRef(project="acme", name="baseline")
    start = threading.Barrier(8)

    def claim() -> JobId:
        start.wait()
        return job_store.create(network, idempotency_key="retry-me").job_id

    with ThreadPoolExecutor(max_workers=8) as pool:
        job_ids = {future.result() for future in [pool.submit(claim) for _ in range(8)]}

    assert len(job_ids) == 1
    assert len(job_store.list_jobs()) == 1


def test_an_empty_idempotency_key_is_rejected(job_store: JobStore) -> None:
    # An unset or defaulted config value looks like this; claiming it would collapse
    # unrelated submissions onto one job.
    with pytest.raises(ValueError):
        job_store.create(idempotency_key="")
