"""SqliteRunStore specifics: what survives reopening the database file, what an
interrupted write leaves, and the dispatch tracking outside the portable contract.

The portable behaviour lives in test_run_store_contract.py.
"""

from __future__ import annotations

import json
import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import Connection, create_engine
from tz_ps_datawarehouse import (
    DurableRunStore,
    RunRequest,
    UnknownJobError,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite import run_store as sqlite_run_store
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import (
    InMemorySqliteUrlError,
    NonSqliteUrlError,
    PathlessSqliteUrlError,
    UnusableSqliteUrlError,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import JOBS
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import (
    FailureReason,
    JobAttempt,
    JobStatus,
    LogLine,
    LogSource,
    NetworkRef,
    Outcome,
    RecordResult,
    VersionId,
)

BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))
RUN = "run-1"

_CONCURRENT_DISPATCHES = 8


def test_a_run_survives_reopening_the_database(database_url: str) -> None:
    request = RunRequest(network=BASELINE, solve_params={"solver": "highs"})
    run_id = SqliteRunStore(database_url).submit(request).run_id

    run = SqliteRunStore(database_url).get(run_id)

    assert run.network == BASELINE
    assert run.solve_params == {"solver": "highs"}


def test_a_finished_stamp_survives_reopening(database_url: str) -> None:
    store = SqliteRunStore(database_url)
    submission = store.submit(RunRequest())
    store.record_outcome(submission.job_id, Outcome.build_success())

    assert SqliteRunStore(database_url).get(submission.run_id).finished_at is not None


def test_an_idempotency_claim_survives_reopening(database_url: str) -> None:
    request = RunRequest(network=BASELINE)
    first = SqliteRunStore(database_url).submit(request, idempotency_key="retry-me")

    replayed = SqliteRunStore(database_url).submit(request, idempotency_key="retry-me")

    assert replayed.run_id == first.run_id
    assert replayed.is_new is False


def test_a_replayed_idempotency_key_logs_one_info_naming_its_run(
    database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    store = SqliteRunStore(database_url)
    first = store.submit(RunRequest(network=BASELINE), idempotency_key="retry-me")

    # Act
    with caplog.at_level(logging.INFO, logger=sqlite_run_store.__name__):
        store.submit(RunRequest(network=BASELINE), idempotency_key="retry-me")

    # Assert
    records = [record for record in caplog.records if record.name == sqlite_run_store.__name__]
    assert [(record.levelno, record.getMessage()) for record in records] == [
        (logging.INFO, f"run {first.run_id!r} answered a replayed idempotency key")
    ]


def test_a_submission_of_an_unsaved_network_logs_that_it_names_none(
    database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    # Act
    with caplog.at_level(logging.INFO, logger=sqlite_run_store.__name__):
        submission = SqliteRunStore(database_url).submit(RunRequest())

    # Assert
    records = [record for record in caplog.records if record.name == sqlite_run_store.__name__]
    assert [(record.levelno, record.getMessage()) for record in records] == [
        (
            logging.INFO,
            f"submitted run {submission.run_id!r} as job {submission.job_id!r} "
            "for a network never saved",
        )
    ]


def _explode(*args: object, **kwargs: object) -> None:
    raise OSError("the disk filled up")


@pytest.fixture
def failing_job_insert(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sqlite_run_store, "_create_job_row", _explode)


@pytest.mark.usefixtures("failing_job_insert")
def test_a_submission_that_fails_partway_records_no_run(database_url: str) -> None:
    """A run with no job is work no executor can discover, so the two are one write."""
    with pytest.raises(OSError):
        SqliteRunStore(database_url).submit(RunRequest(), idempotency_key="retry-me")

    store = SqliteRunStore(database_url)
    assert store.list() == []
    assert store.list_jobs() == []


def test_a_submission_retried_after_a_failed_one_is_dispatchable(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The failed attempt claimed nothing, so the retry creates the run rather than
    replaying onto a claim with no job behind it."""
    store = SqliteRunStore(database_url)
    with monkeypatch.context() as failing:
        failing.setattr(sqlite_run_store, "_create_job_row", _explode)
        with pytest.raises(OSError):
            store.submit(RunRequest(), idempotency_key="retry-me")

    submission = store.submit(RunRequest(), idempotency_key="retry-me")

    assert submission.is_new is True
    assert [job.job_id for job in store.list_jobs(submission.run_id)] == [submission.job_id]


def test_a_job_survives_reopening_the_database(database_url: str) -> None:
    job_id = SqliteRunStore(database_url).create_job(RUN)

    job = SqliteRunStore(database_url).get_job(job_id)

    assert job.status is JobStatus.SUBMITTED


def test_a_failure_reason_and_detail_survive_reopening(database_url: str) -> None:
    store = SqliteRunStore(database_url)
    job_id = store.create_job(RUN)
    store.record_outcome(
        job_id, Outcome.build_failure(FailureReason.INFEASIBLE, detail="no feasible dispatch")
    )

    job = SqliteRunStore(database_url).get_job(job_id)

    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.INFEASIBLE
    assert job.outcome.detail == "no feasible dispatch"


def test_the_run_survives_reopening(database_url: str) -> None:
    job_id = SqliteRunStore(database_url).create_job(RUN)

    assert SqliteRunStore(database_url).get_job(job_id).run_id == RUN


def test_a_successful_outcome_survives_reopening(database_url: str) -> None:
    store = SqliteRunStore(database_url)
    job_id = store.create_job(RUN)
    store.record_outcome(job_id, Outcome.build_success())

    job = SqliteRunStore(database_url).get_job(job_id)

    assert job.outcome is not None
    assert job.outcome.is_success


# A failure reason a later version added: valid JSON this version's Outcome cannot validate.
_NEWER_REASON = "preempted"
_NEWER_OUTCOME = f'{{"status":"failed","failure_reason":"{_NEWER_REASON}","detail":"gave up"}}'


def _overwrite_outcome(database_url: str, job_id: str, outcome_json: str) -> None:
    with create_engine(database_url).begin() as connection:
        connection.execute(
            JOBS.update().where(JOBS.c.job_id == job_id).values(outcome_json=outcome_json)
        )


def test_a_job_whose_outcome_is_unreadable_does_not_fail_the_listing(database_url: str) -> None:
    store = SqliteRunStore(database_url)
    readable, unreadable = store.create_job(RUN), store.create_job(RUN)
    store.record_outcome(readable, Outcome.build_failure(FailureReason.INFEASIBLE))
    store.record_outcome(unreadable, Outcome.build_failure(FailureReason.TIMED_OUT))
    _overwrite_outcome(database_url, unreadable, _NEWER_OUTCOME)

    jobs = SqliteRunStore(database_url).list_jobs()

    assert [job.job_id for job in jobs] == [readable, unreadable]


def test_an_unreadable_outcome_leaves_a_failed_job_reporting_a_failure(database_url: str) -> None:
    store = SqliteRunStore(database_url)
    job_id = store.create_job(RUN)
    store.record_outcome(job_id, Outcome.build_failure(FailureReason.TIMED_OUT))
    _overwrite_outcome(database_url, job_id, _NEWER_OUTCOME)

    job = SqliteRunStore(database_url).get_job(job_id)

    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.UNKNOWN


def test_an_unreadable_outcome_leaves_a_succeeded_job_without_one(database_url: str) -> None:
    """There is no honest stand-in: the reference to the results is what was lost."""
    store = SqliteRunStore(database_url)
    job_id = store.create_job(RUN)
    store.record_outcome(job_id, Outcome.build_success())
    _overwrite_outcome(database_url, job_id, '{"status":"succeeded","medium":"parquet"}')

    job = SqliteRunStore(database_url).get_job(job_id)

    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is None


def test_an_unreadable_outcome_logs_one_error_naming_the_job_and_not_the_stored_text(
    database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    store = SqliteRunStore(database_url)
    job_id = store.create_job(RUN)
    store.record_outcome(job_id, Outcome.build_failure(FailureReason.TIMED_OUT))
    _overwrite_outcome(database_url, job_id, _NEWER_OUTCOME)

    # Act
    with caplog.at_level(logging.ERROR):
        SqliteRunStore(database_url).get_job(job_id)

    # Assert
    assert len(caplog.records) == 1
    message = caplog.records[0].getMessage()
    assert job_id in message
    assert "failure_reason" in message
    assert _NEWER_REASON not in message
    assert "gave up" not in message


def test_an_unreadable_outcome_with_many_problems_logs_a_bounded_message(
    database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    store = SqliteRunStore(database_url)
    job_id = store.create_job(RUN)
    store.record_outcome(job_id, Outcome.build_failure(FailureReason.TIMED_OUT))
    unexpected = {f"unexpected_field_{number}_" + "x" * 200: number for number in range(100)}
    _overwrite_outcome(database_url, job_id, json.dumps(unexpected))

    # Act
    with caplog.at_level(logging.ERROR):
        SqliteRunStore(database_url).get_job(job_id)

    # Assert
    assert len(caplog.records) == 1
    message = caplog.records[0].getMessage()
    assert job_id in message
    assert len(message) < 600


def test_the_database_file_is_created_under_a_missing_directory(tmp_path: Path) -> None:
    # build_runner points at <root>/state, which nothing else creates.
    store = SqliteRunStore(f"sqlite:///{tmp_path / 'state' / 'jobs.sqlite'}")

    assert store.get_job(store.create_job(RUN)).run_id == RUN


def test_list_pending_dispatches_lists_only_non_terminal_jobs(run_store: DurableRunStore) -> None:
    submitted = run_store.create_job(RUN)
    running = run_store.create_job(RUN)
    run_store.mark_running(running)
    succeeded = run_store.create_job(RUN)
    run_store.record_outcome(succeeded, Outcome.build_success())
    failed = run_store.create_job(RUN)
    run_store.record_outcome(failed, Outcome.build_failure(FailureReason.TIMED_OUT))

    assert {job.job_id for job in run_store.list_pending_dispatches()} == {submitted, running}


def test_a_pending_job_has_no_workflow_until_it_is_dispatched(run_store: DurableRunStore) -> None:
    job_id = run_store.create_job(RUN)

    assert [(job.job_id, job.workflow_id) for job in run_store.list_pending_dispatches()] == [
        (job_id, None)
    ]


def test_a_recorded_dispatch_survives_reopening(database_url: str) -> None:
    store = SqliteRunStore(database_url)
    job_id = store.create_job(RUN)
    store.record_dispatch(job_id, f"{job_id}:abcd1234")

    reopened = SqliteRunStore(database_url).list_pending_dispatches()
    assert [job.workflow_id for job in reopened] == [f"{job_id}:abcd1234"]


def test_recording_a_dispatch_for_an_unknown_job_raises(run_store: DurableRunStore) -> None:
    """A job that vanished must not swallow the workflow id silently."""
    with pytest.raises(UnknownJobError):
        run_store.record_dispatch("nope", "workflow-1")


def test_a_second_dispatch_is_refused_and_the_first_workflow_stands(
    run_store: DurableRunStore,
) -> None:
    job_id = run_store.create_job(RUN)
    assert run_store.record_dispatch(job_id, "first") is RecordResult.APPLIED

    assert run_store.record_dispatch(job_id, "second") is RecordResult.DUPLICATE

    assert [job.workflow_id for job in run_store.list_pending_dispatches()] == ["first"]


def test_a_job_cancelled_before_its_dispatch_is_not_claimed(run_store: DurableRunStore) -> None:
    # Arrange
    job_id = run_store.create_job(RUN)
    run_store.mark_cancelled(job_id)

    # Act
    result = run_store.record_dispatch(job_id, "late")

    # Assert
    assert result is RecordResult.CANCELLED
    assert run_store.get_job(job_id).workflow_id is None


def test_a_finished_job_is_not_claimed(run_store: DurableRunStore) -> None:
    # Arrange
    job_id = run_store.create_job(RUN)
    run_store.record_outcome(job_id, Outcome.build_failure(FailureReason.TIMED_OUT))

    # Act
    result = run_store.record_dispatch(job_id, "late")

    # Assert
    assert result is RecordResult.DUPLICATE
    assert run_store.get_job(job_id).workflow_id is None


def test_one_of_many_concurrent_dispatches_claims_the_job(run_store: DurableRunStore) -> None:
    """Two callers can read one job as undispatched at the same time, so the claim is
    the only thing that stops both of them starting a workflow for it."""
    job_id = run_store.create_job(RUN)
    barrier = threading.Barrier(_CONCURRENT_DISPATCHES)

    def claim(number: int) -> RecordResult:
        barrier.wait()
        return run_store.record_dispatch(job_id, f"workflow-{number}")

    with ThreadPoolExecutor(max_workers=_CONCURRENT_DISPATCHES) as pool:
        claimed = list(pool.map(claim, range(_CONCURRENT_DISPATCHES)))

    assert claimed.count(RecordResult.APPLIED) == 1
    assert claimed.count(RecordResult.DUPLICATE) == _CONCURRENT_DISPATCHES - 1


def test_concurrent_writers_do_not_lose_outcomes(run_store: DurableRunStore) -> None:
    """The solve runs on another thread, so writes race reads by construction."""
    job_ids = [run_store.create_job(RUN) for _ in range(20)]
    barrier = threading.Barrier(len(job_ids))

    def record(job_id: str) -> None:
        barrier.wait()
        run_store.record_outcome(job_id, Outcome.build_success())

    threads = [threading.Thread(target=record, args=(job_id,)) for job_id in job_ids]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert run_store.list_pending_dispatches() == []
    assert all(job.status is JobStatus.SUCCEEDED for job in run_store.list_jobs())


def test_listing_order_survives_the_clock_going_backwards(database_url: str) -> None:
    """created_at is data, not the sort key: it cannot separate two rows written in
    one microsecond, and an adjusted clock would reorder history already written."""
    store = SqliteRunStore(database_url)
    created = [store.create_job(RUN) for _ in range(5)]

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
    winner, loser = SqliteRunStore(database_url), SqliteRunStore(database_url)
    job_id = winner.create_job(RUN)
    start = threading.Barrier(2)

    def record(store: SqliteRunStore, outcome: Outcome) -> RecordResult:
        start.wait()
        return store.record_outcome(job_id, outcome)

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(record, winner, Outcome.build_success()),
            pool.submit(record, loser, Outcome.build_failure(FailureReason.TIMED_OUT)),
        ]
        results = {future.result() for future in futures}

    assert results == {RecordResult.APPLIED, RecordResult.CONFLICT}


@pytest.mark.parametrize("url", ["sqlite://", "sqlite:///"])
def test_a_url_with_no_file_path_is_refused(url: str) -> None:
    with pytest.raises(PathlessSqliteUrlError):
        SqliteRunStore(url)


@pytest.mark.parametrize(
    "url", ["sqlite:///:memory:", "sqlite:///jobs.sqlite?mode=memory&uri=true"]
)
def test_an_in_memory_url_is_refused(url: str) -> None:
    with pytest.raises(InMemorySqliteUrlError):
        SqliteRunStore(url)


def test_a_url_for_another_backend_is_refused_by_backend_name() -> None:
    with pytest.raises(NonSqliteUrlError, match="postgresql"):
        SqliteRunStore("postgresql://host/db")


@pytest.mark.parametrize("url", ["", "not a url", "/plain/path.sqlite"])
def test_a_url_sqlalchemy_cannot_parse_is_refused(url: str) -> None:
    with pytest.raises(UnusableSqliteUrlError):
        SqliteRunStore(url)


def test_a_url_naming_an_unavailable_driver_is_refused() -> None:
    # create_engine, not make_url, rejects this one; guarding only the parse leaves it.
    with pytest.raises(UnusableSqliteUrlError):
        SqliteRunStore("sqlite+bogusdriver:///x.sqlite")


def test_a_query_string_is_not_folded_into_the_filename(tmp_path: Path) -> None:
    store = SqliteRunStore(f"sqlite:///{tmp_path / 'jobs.sqlite'}?check_same_thread=false")

    store.create_job(RUN)
    assert (tmp_path / "jobs.sqlite").is_file()


def test_a_restart_between_reading_the_lines_and_the_count_is_not_mixed_into_one_page(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    store = SqliteRunStore(database_url)
    submission = store.submit(RunRequest())
    store.append_log(
        submission.job_id,
        1,
        [LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text="first try")],
    )
    count_the_restarts = sqlite_run_store._count_the_restarts

    def restart_then_count(connection: Connection, attempt: JobAttempt) -> int:
        SqliteRunStore(database_url).restart_log(submission.job_id, 1)
        return count_the_restarts(connection, attempt)

    monkeypatch.setattr(sqlite_run_store, "_count_the_restarts", restart_then_count)

    # Act
    log = store.read_log(submission.run_id, limit=10)

    # Assert
    assert log.attempt is not None
    assert (log.attempt.restart, [line.text for line in log.lines]) == (0, ["first try"])
