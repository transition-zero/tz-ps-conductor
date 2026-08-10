"""InMemoryJobStore: the lifecycle transitions, and what a late event must not undo."""

from __future__ import annotations

import logging
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from tz_ps_datawarehouse import IdempotencyConflictError, InMemoryJobStore, UnknownJobError
from tz_ps_models import (
    FailureReason,
    JobId,
    JobStatus,
    NetworkRef,
    Outcome,
    RecordResult,
    ResultRef,
)


def test_a_new_job_starts_submitted() -> None:
    store = InMemoryJobStore()

    job = store.get(store.create().job_id)

    assert job is not None
    assert job.status is JobStatus.SUBMITTED


def test_mark_running_advances_a_live_job() -> None:
    store = InMemoryJobStore()
    job_id = store.create().job_id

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
    first = store.create().job_id
    second = store.create().job_id

    assert {job.job_id for job in store.list_jobs()} == {first, second}


def test_a_status_transition_keeps_the_network_reference() -> None:
    store = InMemoryJobStore()
    network = NetworkRef(project="acme", name="baseline")
    job_id = store.create(network).job_id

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
    job_id = store.create().job_id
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
    job_id = store.create().job_id

    assert store.mark_running(job_id) is JobStatus.RUNNING


def test_a_late_mark_running_does_not_reopen_a_terminal_job_to_a_second_write() -> None:
    store = InMemoryJobStore()
    job_id = store.create().job_id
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
    job_id = store.create().job_id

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
    job_id = store.create().job_id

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


def test_a_replayed_idempotency_key_returns_the_first_job() -> None:
    store = InMemoryJobStore()
    network = NetworkRef(project="acme", name="baseline")

    first = store.create(network, idempotency_key="retry-me")
    second = store.create(network, idempotency_key="retry-me")

    assert second.job_id == first.job_id


def test_a_replayed_idempotency_key_does_not_create_a_second_job() -> None:
    store = InMemoryJobStore()
    network = NetworkRef(project="acme", name="baseline")

    store.create(network, idempotency_key="retry-me")
    store.create(network, idempotency_key="retry-me")

    assert len(store.list_jobs()) == 1


def test_a_first_claim_on_an_idempotency_key_is_new() -> None:
    store = InMemoryJobStore()

    assert store.create(idempotency_key="fresh").is_new is True


def test_a_replayed_claim_on_an_idempotency_key_is_not_new() -> None:
    store = InMemoryJobStore()
    store.create(idempotency_key="retry-me")

    assert store.create(idempotency_key="retry-me").is_new is False


def test_creating_without_an_idempotency_key_never_dedups() -> None:
    store = InMemoryJobStore()

    first = store.create()
    second = store.create()

    assert first.job_id != second.job_id


def test_an_idempotency_key_replayed_for_another_network_raises() -> None:
    store = InMemoryJobStore()
    store.create(NetworkRef(project="acme", name="baseline"), idempotency_key="retry-me")

    with pytest.raises(IdempotencyConflictError):
        store.create(NetworkRef(project="acme", name="expansion"), idempotency_key="retry-me")


def test_an_empty_idempotency_key_is_refused() -> None:
    store = InMemoryJobStore()

    # "" is what a defaulted or unset config value looks like. Claiming it would
    # collapse unrelated submissions onto one job instead of creating each.
    with pytest.raises(ValueError):
        store.create(NetworkRef(project="acme", name="baseline"), idempotency_key="")


def test_concurrent_claims_on_one_idempotency_key_create_one_job() -> None:
    store = InMemoryJobStore()
    network = NetworkRef(project="acme", name="baseline")
    start = threading.Barrier(8)

    def claim() -> JobId:
        start.wait()
        return store.create(network, idempotency_key="retry-me").job_id

    with ThreadPoolExecutor(max_workers=8) as pool:
        job_ids = {future.result() for future in [pool.submit(claim) for _ in range(8)]}

    assert len(job_ids) == 1
    assert len(store.list_jobs()) == 1
