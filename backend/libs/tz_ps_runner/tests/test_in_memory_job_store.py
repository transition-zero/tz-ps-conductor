"""InMemoryJobStore: the lifecycle transitions, and what a late event must not undo."""

from __future__ import annotations

import pytest
from tz_ps_runner import (
    ConflictingOutcomeError,
    FailureReason,
    InMemoryJobStore,
    JobId,
    JobStatus,
    Outcome,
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


def test_mark_running_on_an_unknown_job_raises() -> None:
    with pytest.raises(UnknownJobError):
        InMemoryJobStore().mark_running(JobId("nope"))


def test_record_outcome_on_an_unknown_job_raises() -> None:
    with pytest.raises(UnknownJobError):
        InMemoryJobStore().record_outcome(JobId("nope"), Outcome.success(ResultRef("k")))


def test_a_late_mark_running_does_not_resurrect_a_succeeded_job() -> None:
    store = InMemoryJobStore()
    job_id = store.create()
    store.record_outcome(job_id, Outcome.success(ResultRef("results-1")))

    store.mark_running(job_id)  # a redelivered 'started', arriving after completion

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    # The outcome is the only pointer to the stored results; losing it orphans them.
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef("results-1")


def test_a_late_mark_running_does_not_reopen_a_terminal_job_to_a_second_write() -> None:
    store = InMemoryJobStore()
    job_id = store.create()
    store.record_outcome(job_id, Outcome.success(ResultRef("results-1")))

    store.mark_running(job_id)
    # Without the guard the revert to RUNNING would clear record_outcome's terminal
    # check; the guard keeps the job terminal, so this conflicting write is rejected.
    with pytest.raises(ConflictingOutcomeError):
        store.record_outcome(job_id, Outcome.failure(FailureReason.INFEASIBLE))

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_a_conflicting_terminal_write_raises() -> None:
    store = InMemoryJobStore()
    job_id = store.create()

    store.record_outcome(job_id, Outcome.success(ResultRef("first")))
    with pytest.raises(ConflictingOutcomeError):
        store.record_outcome(job_id, Outcome.failure(FailureReason.TIMED_OUT))

    # The first outcome stands; the conflicting one never overwrites it.
    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef("first")


def test_a_redelivered_terminal_write_of_the_same_status_is_a_no_op() -> None:
    store = InMemoryJobStore()
    job_id = store.create()

    store.record_outcome(job_id, Outcome.success(ResultRef("first")))
    # Same terminal status arriving twice (a redelivery) is idempotent, not a conflict.
    store.record_outcome(job_id, Outcome.success(ResultRef("second")))

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef("first")
