"""SqliteJobStore specifics: what survives reopening the database file, and its
dispatch-tracking methods, which are outside the portable JobStore contract.

The portable behaviour lives in test_job_store_contract.py.
"""

from __future__ import annotations

import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from tz_ps_datawarehouse import DurableJobStore, PendingDispatch, UnknownJobError
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import (
    InMemorySqliteUrlError,
    NonSqliteUrlError,
    PathlessSqliteUrlError,
    UnusableSqliteUrlError,
)
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import JOBS
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_models import (
    FailureReason,
    JobCreateResult,
    JobId,
    JobStatus,
    NetworkRef,
    Outcome,
    RecordResult,
    ResultRef,
)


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


# A failure reason a later version added: valid JSON this version's Outcome cannot validate.
_NEWER_REASON = "preempted"
_NEWER_OUTCOME = f'{{"is_success":false,"failure_reason":"{_NEWER_REASON}","detail":"gave up"}}'


def _overwrite_outcome(database_url: str, job_id: JobId, outcome_json: str) -> None:
    with create_engine(database_url).begin() as connection:
        connection.execute(
            JOBS.update().where(JOBS.c.job_id == job_id).values(outcome_json=outcome_json)
        )


def test_a_job_whose_outcome_is_unreadable_does_not_fail_the_listing(database_url: str) -> None:
    store = SqliteJobStore(database_url)
    readable, unreadable = store.create().job_id, store.create().job_id
    store.record_outcome(readable, Outcome.failure(FailureReason.INFEASIBLE))
    store.record_outcome(unreadable, Outcome.failure(FailureReason.TIMED_OUT))
    _overwrite_outcome(database_url, unreadable, _NEWER_OUTCOME)

    jobs = SqliteJobStore(database_url).list_jobs()

    assert [job.job_id for job in jobs] == [readable, unreadable]


def test_an_unreadable_outcome_leaves_a_failed_job_reporting_a_failure(database_url: str) -> None:
    store = SqliteJobStore(database_url)
    job_id = store.create().job_id
    store.record_outcome(job_id, Outcome.failure(FailureReason.TIMED_OUT))
    _overwrite_outcome(database_url, job_id, _NEWER_OUTCOME)

    job = SqliteJobStore(database_url).get(job_id)

    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.UNKNOWN


def test_an_unreadable_outcome_leaves_a_succeeded_job_without_one(database_url: str) -> None:
    """There is no honest stand-in: the reference to the results is what was lost."""
    store = SqliteJobStore(database_url)
    job_id = store.create().job_id
    store.record_outcome(job_id, Outcome.success(ResultRef(key="results-42")))
    _overwrite_outcome(database_url, job_id, '{"is_success":true,"medium":"parquet"}')

    job = SqliteJobStore(database_url).get(job_id)

    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is None


def test_an_unreadable_outcome_is_logged_with_the_value_that_was_stored(
    database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    """The log is the only place the stored value survives; the wire gets fixed wording."""
    store = SqliteJobStore(database_url)
    job_id = store.create().job_id
    store.record_outcome(job_id, Outcome.failure(FailureReason.TIMED_OUT))
    _overwrite_outcome(database_url, job_id, _NEWER_OUTCOME)

    with caplog.at_level(logging.ERROR):
        SqliteJobStore(database_url).get(job_id)

    assert any(_NEWER_REASON in record.getMessage() for record in caplog.records)


def test_an_unreadable_network_ref_is_reported_as_absent(database_url: str) -> None:
    store = SqliteJobStore(database_url)
    job_id = store.create(NetworkRef(project="demo", name="grid")).job_id
    with create_engine(database_url).begin() as connection:
        connection.execute(
            JOBS.update()
            .where(JOBS.c.job_id == job_id)
            .values(network_json='{"project":"demo","name":"grid","tier":"gold"}')
        )

    job = SqliteJobStore(database_url).get(job_id)

    assert job is not None
    assert job.network is None


def test_the_database_file_is_created_under_a_missing_directory(tmp_path: Path) -> None:
    # build_runner points at <root>/state, which nothing else creates.
    store = SqliteJobStore(f"sqlite:///{tmp_path / 'state' / 'jobs.sqlite'}")

    assert store.get(store.create().job_id) is not None


def test_pending_dispatches_lists_only_non_terminal_jobs(job_store: DurableJobStore) -> None:
    submitted = job_store.create().job_id
    running = job_store.create().job_id
    job_store.mark_running(running)
    succeeded = job_store.create().job_id
    job_store.record_outcome(succeeded, Outcome.success(ResultRef(key="k")))
    failed = job_store.create().job_id
    job_store.record_outcome(failed, Outcome.failure(FailureReason.TIMED_OUT))

    assert {p.job_id for p in job_store.pending_dispatches()} == {submitted, running}


def test_a_pending_job_has_no_workflow_until_it_is_dispatched(job_store: DurableJobStore) -> None:
    job_id = job_store.create().job_id

    assert job_store.pending_dispatches() == [PendingDispatch(job_id, None)]


def test_a_recorded_dispatch_survives_reopening(database_url: str) -> None:
    store = SqliteJobStore(database_url)
    job_id = store.create().job_id
    store.record_dispatch(job_id, f"{job_id}:abcd1234")

    reopened = SqliteJobStore(database_url).pending_dispatches()
    assert reopened == [PendingDispatch(job_id, f"{job_id}:abcd1234")]


def test_recording_a_dispatch_for_an_unknown_job_raises(job_store: DurableJobStore) -> None:
    """Reconciliation forks a workflow and then records it; if the job vanished, the
    new workflow id must not be dropped silently."""
    with pytest.raises(UnknownJobError):
        job_store.record_dispatch(JobId("nope"), "workflow-1")


def test_a_later_dispatch_replaces_the_recorded_workflow(job_store: DurableJobStore) -> None:
    job_id = job_store.create().job_id
    job_store.record_dispatch(job_id, "first")

    job_store.record_dispatch(job_id, "second")

    assert job_store.pending_dispatches() == [PendingDispatch(job_id, "second")]


def test_concurrent_writers_do_not_lose_outcomes(job_store: DurableJobStore) -> None:
    """The solve runs on another thread, so writes race reads by construction."""
    job_ids = [job_store.create().job_id for _ in range(20)]
    barrier = threading.Barrier(len(job_ids))

    def record(job_id: JobId) -> None:
        barrier.wait()
        job_store.record_outcome(job_id, Outcome.success(ResultRef(key=f"r-{job_id}")))

    threads = [threading.Thread(target=record, args=(job_id,)) for job_id in job_ids]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert job_store.pending_dispatches() == []
    assert all(job.status is JobStatus.SUCCEEDED for job in job_store.list_jobs())


def test_list_jobs_order_survives_the_clock_going_backwards(database_url: str) -> None:
    """created_at is data, not the sort key: it cannot separate two rows written in
    one microsecond, and an adjusted clock would reorder history already written."""
    store = SqliteJobStore(database_url)
    created = [store.create().job_id for _ in range(5)]

    with create_engine(database_url).begin() as connection:
        for offset, job_id in enumerate(created):
            connection.execute(
                JOBS.update()
                .where(JOBS.c.job_id == job_id)
                .values(created_at=f"2020-01-01T00:00:{59 - offset:02d}+00:00")
            )

    assert [job.job_id for job in store.list_jobs()] == created


def test_two_stores_racing_a_terminal_write_refuse_the_loser(database_url: str) -> None:
    """Separate stores share no lock, exactly as separate processes do not: the guard
    is in the UPDATE, so the loser is refused instead of winning by writing last."""
    winner, loser = SqliteJobStore(database_url), SqliteJobStore(database_url)
    job_id = winner.create().job_id
    start = threading.Barrier(2)

    def record(store: SqliteJobStore, outcome: Outcome) -> RecordResult:
        start.wait()
        return store.record_outcome(job_id, outcome)

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(record, winner, Outcome.success(ResultRef(key="k"))),
            pool.submit(record, loser, Outcome.failure(FailureReason.TIMED_OUT)),
        ]
        results = {future.result() for future in futures}

    assert results == {RecordResult.APPLIED, RecordResult.CONFLICT}


@pytest.mark.parametrize("url", ["sqlite://", "sqlite:///"])
def test_a_url_with_no_file_path_is_refused(url: str) -> None:
    with pytest.raises(PathlessSqliteUrlError):
        SqliteJobStore(url)


@pytest.mark.parametrize(
    "url", ["sqlite:///:memory:", "sqlite:///jobs.sqlite?mode=memory&uri=true"]
)
def test_an_in_memory_url_is_refused(url: str) -> None:
    with pytest.raises(InMemorySqliteUrlError):
        SqliteJobStore(url)


def test_a_url_for_another_backend_is_refused_by_backend_name() -> None:
    with pytest.raises(NonSqliteUrlError, match="postgresql"):
        SqliteJobStore("postgresql://host/db")


@pytest.mark.parametrize("url", ["", "not a url", "/plain/path.sqlite"])
def test_a_url_sqlalchemy_cannot_parse_is_refused(url: str) -> None:
    with pytest.raises(UnusableSqliteUrlError):
        SqliteJobStore(url)


def test_a_url_naming_an_unavailable_driver_is_refused() -> None:
    # create_engine, not make_url, rejects this one; guarding only the parse leaves it.
    with pytest.raises(UnusableSqliteUrlError):
        SqliteJobStore("sqlite+bogusdriver:///x.sqlite")


def test_a_query_string_is_not_folded_into_the_filename(tmp_path: Path) -> None:
    store = SqliteJobStore(f"sqlite:///{tmp_path / 'jobs.sqlite'}?check_same_thread=false")

    store.create()
    assert (tmp_path / "jobs.sqlite").is_file()


def test_an_idempotency_claim_survives_reopening(database_url: str) -> None:
    network = NetworkRef(project="acme", name="baseline")
    first = SqliteJobStore(database_url).create(network, idempotency_key="retry-me")

    replayed = SqliteJobStore(database_url).create(network, idempotency_key="retry-me")

    assert replayed == JobCreateResult(job_id=first.job_id, is_new=False)
