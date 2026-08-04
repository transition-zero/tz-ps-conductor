"""SqliteJobStore specifics: what survives reopening the database file, and its
dispatch-tracking methods, which are outside the portable JobStore contract.

The portable behaviour lives in test_job_store_contract.py.
"""

from __future__ import annotations

import threading

import pytest
from tz_ps_datawarehouse import (
    PathlessSqliteUrlError,
    PendingDispatch,
    SqliteJobStore,
    UnknownJobError,
)
from tz_ps_models import (
    FailureReason,
    JobCreateResult,
    JobId,
    JobStatus,
    NetworkRef,
    Outcome,
    ResultRef,
)


@pytest.fixture
def store(database_url: str) -> SqliteJobStore:
    return SqliteJobStore(database_url)


def test_a_job_survives_reopening_the_database(database_url: str) -> None:
    job_id = SqliteJobStore(database_url).create().job_id

    job = SqliteJobStore(database_url).get(job_id)

    assert job is not None
    assert job.status is JobStatus.SUBMITTED


def test_a_failure_reason_and_detail_survive_reopening(database_url: str) -> None:
    store = SqliteJobStore(database_url)
    job_id = store.create().job_id
    store.record_outcome(
        job_id, Outcome.failure(FailureReason.INFEASIBLE, detail="no feasible dispatch")
    )

    job = SqliteJobStore(database_url).get(job_id)

    # The whole point of owning the record: DBOS's status vocabulary has no
    # INFEASIBLE, so a reason code only survives because we store the Outcome.
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.INFEASIBLE
    assert job.outcome.detail == "no feasible dispatch"


def test_the_network_ref_survives_reopening(database_url: str) -> None:
    store = SqliteJobStore(database_url)
    network = NetworkRef(project="demo", name="grid")
    job_id = store.create(network).job_id

    job = SqliteJobStore(database_url).get(job_id)

    assert job is not None
    assert job.network == network


def test_a_result_ref_survives_reopening(database_url: str) -> None:
    store = SqliteJobStore(database_url)
    job_id = store.create().job_id
    store.record_outcome(job_id, Outcome.success(ResultRef(key="results-42")))

    job = SqliteJobStore(database_url).get(job_id)

    assert job is not None
    assert job.outcome is not None
    assert job.outcome.result_ref == ResultRef(key="results-42")


def test_pending_dispatches_lists_only_non_terminal_jobs(store: SqliteJobStore) -> None:
    submitted = store.create().job_id
    running = store.create().job_id
    store.mark_running(running)
    succeeded = store.create().job_id
    store.record_outcome(succeeded, Outcome.success(ResultRef(key="k")))
    failed = store.create().job_id
    store.record_outcome(failed, Outcome.failure(FailureReason.TIMED_OUT))

    assert {p.job_id for p in store.pending_dispatches()} == {submitted, running}


def test_a_pending_job_has_no_workflow_until_it_is_dispatched(store: SqliteJobStore) -> None:
    job_id = store.create().job_id

    assert store.pending_dispatches() == [PendingDispatch(job_id, None)]


def test_a_recorded_dispatch_survives_reopening(database_url: str) -> None:
    store = SqliteJobStore(database_url)
    job_id = store.create().job_id
    store.record_dispatch(job_id, f"{job_id}:abcd1234")

    # Reconciliation needs this after a restart to know what to fork.
    reopened = SqliteJobStore(database_url).pending_dispatches()
    assert reopened == [PendingDispatch(job_id, f"{job_id}:abcd1234")]


def test_recording_a_dispatch_for_an_unknown_job_raises(store: SqliteJobStore) -> None:
    """Reconciliation forks a workflow and then records it; if the job vanished, the
    new workflow id must not be dropped silently."""
    with pytest.raises(UnknownJobError):
        store.record_dispatch(JobId("nope"), "workflow-1")


def test_a_later_dispatch_replaces_the_recorded_workflow(store: SqliteJobStore) -> None:
    job_id = store.create().job_id
    store.record_dispatch(job_id, "first")

    store.record_dispatch(job_id, "second")

    assert store.pending_dispatches() == [PendingDispatch(job_id, "second")]


def test_concurrent_writers_do_not_lose_outcomes(store: SqliteJobStore) -> None:
    """The solve runs on another thread, so writes race reads by construction."""
    job_ids = [store.create().job_id for _ in range(20)]
    barrier = threading.Barrier(len(job_ids))

    def record(job_id: JobId) -> None:
        barrier.wait()
        store.record_outcome(job_id, Outcome.success(ResultRef(key=f"r-{job_id}")))

    threads = [threading.Thread(target=record, args=(job_id,)) for job_id in job_ids]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert store.pending_dispatches() == []
    assert all(job.status is JobStatus.SUCCEEDED for job in store.list_jobs())


@pytest.mark.parametrize("url", ["sqlite://", "sqlite:///"])
def test_a_url_with_no_file_path_is_refused(url: str) -> None:
    """Either bare form is SQLAlchemy's spelling for a database private to one
    connection, which a second thread would see as empty rather than shared."""
    with pytest.raises(PathlessSqliteUrlError):
        SqliteJobStore(url)


def test_an_idempotency_claim_survives_reopening(database_url: str) -> None:
    network = NetworkRef(project="acme", name="baseline")
    first = SqliteJobStore(database_url).create(network, idempotency_key="retry-me")

    # A retry after a restart must not queue the work again.
    replayed = SqliteJobStore(database_url).create(network, idempotency_key="retry-me")

    assert replayed == JobCreateResult(job_id=first.job_id, is_new=False)
