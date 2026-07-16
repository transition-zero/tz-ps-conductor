"""InMemoryJobStore: the lifecycle transitions, and what a late event must not undo.

Out-of-order and duplicate delivery is not hypothetical once a remote executor
reports completion over a webhook, where neither ordering nor delivery count is
ours to control.
"""

from __future__ import annotations

import pytest
from tz_ps_runner import (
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
    store.record_outcome(job_id, Outcome.failure(FailureReason.INFEASIBLE))

    # Without the guard the revert to RUNNING clears record_outcome's terminal
    # check, letting this second write turn a SUCCEEDED job into a FAILED one.
    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_first_terminal_write_wins() -> None:
    store = InMemoryJobStore()
    job_id = store.create()

    store.record_outcome(job_id, Outcome.success(ResultRef("first")))
    store.record_outcome(job_id, Outcome.failure(FailureReason.TIMED_OUT))

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef("first")
