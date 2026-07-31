"""InMemoryJobStore: the lifecycle transitions, and what a late event must not undo."""

from __future__ import annotations

import logging

import pytest
from tz_ps_runner import (
    FailureReason,
    InMemoryJobStore,
    JobId,
    JobStatus,
    NetworkRef,
    Outcome,
    RecordResult,
    ResultRef,
    UnknownJobError,
)


def test_a_new_job_starts_submitted() -> None:
    store = InMemoryJobStore()

    job = store.get(store.create())

    assert job is not None
    assert job.status is JobStatus.SUBMITTED


def test_mark_running_advances_a_live_job() -> None:
    store = InMemoryJobStore()
    job_id = store.create()

    store.mark_running(job_id)

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.RUNNING


def test_get_is_none_for_an_unknown_job() -> None:
    assert InMemoryJobStore().get(JobId("nope")) is None


def test_list_jobs_is_empty_for_a_fresh_store() -> None:
    assert InMemoryJobStore().list_jobs() == []


def test_list_jobs_returns_every_created_job() -> None:
    store = InMemoryJobStore()
    first = store.create()
    second = store.create()

    assert {job.job_id for job in store.list_jobs()} == {first, second}


def test_a_status_transition_keeps_the_network_reference() -> None:
    store = InMemoryJobStore()
    network = NetworkRef(project="acme", name="baseline")
    job_id = store.create(network)

    store.mark_running(job_id)
    store.record_outcome(job_id, Outcome.success(ResultRef(key="k")))

    job = store.get(job_id)
    assert job is not None
    assert job.network == network


def test_mark_running_on_an_unknown_job_raises() -> None:
    with pytest.raises(UnknownJobError):
        InMemoryJobStore().mark_running(JobId("nope"))


def test_record_outcome_on_an_unknown_job_raises() -> None:
    with pytest.raises(UnknownJobError):
        InMemoryJobStore().record_outcome(JobId("nope"), Outcome.success(ResultRef(key="k")))


def test_a_late_mark_running_does_not_resurrect_a_succeeded_job() -> None:
    store = InMemoryJobStore()
    job_id = store.create()
    store.record_outcome(job_id, Outcome.success(ResultRef(key="results-1")))

    # A redelivered 'started' arriving after completion: absorbed, not applied. The
    # returned terminal status lets an out-of-process caller ack rather than loop.
    assert store.mark_running(job_id) is JobStatus.SUCCEEDED

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    # The outcome is the only pointer to the stored results; losing it orphans them.
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="results-1")


def test_mark_running_returns_running_when_applied() -> None:
    store = InMemoryJobStore()
    job_id = store.create()

    assert store.mark_running(job_id) is JobStatus.RUNNING


def test_a_late_mark_running_does_not_reopen_a_terminal_job_to_a_second_write() -> None:
    store = InMemoryJobStore()
    job_id = store.create()
    store.record_outcome(job_id, Outcome.success(ResultRef(key="results-1")))

    store.mark_running(job_id)
    # Without the guard the revert to RUNNING would clear record_outcome's terminal
    # check; the guard keeps the job terminal, so this conflicting write is refused.
    result = store.record_outcome(job_id, Outcome.failure(FailureReason.INFEASIBLE))
    assert result is RecordResult.CONFLICT

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_a_conflicting_terminal_write_is_refused_and_logged(
    caplog: pytest.LogCaptureFixture,
) -> None:
    store = InMemoryJobStore()
    job_id = store.create()

    store.record_outcome(job_id, Outcome.success(ResultRef(key="first")))
    with caplog.at_level(logging.ERROR):
        result = store.record_outcome(job_id, Outcome.failure(FailureReason.TIMED_OUT))

    # Refused (not raised), so an out-of-process caller can ack instead of looping...
    assert result is RecordResult.CONFLICT
    # ...but the contradiction is surfaced loudly rather than silently swallowed.
    assert any("conflicting outcome" in r.message for r in caplog.records)

    # The first outcome stands; the conflicting one never overwrites it.
    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="first")


def test_a_redelivered_terminal_write_of_the_same_status_is_a_duplicate() -> None:
    store = InMemoryJobStore()
    job_id = store.create()

    assert (
        store.record_outcome(job_id, Outcome.success(ResultRef(key="first")))
        is RecordResult.APPLIED
    )
    # Same terminal status arriving twice (a redelivery) is an idempotent duplicate.
    second = store.record_outcome(job_id, Outcome.success(ResultRef(key="second")))
    assert second is RecordResult.DUPLICATE

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="first")
