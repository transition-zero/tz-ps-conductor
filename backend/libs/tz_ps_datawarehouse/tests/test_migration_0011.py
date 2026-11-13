"""Revision 0011 gives a run an input and a target. Every run before it solved a stored
version into a new version, or named no network and had no readable result."""

from __future__ import annotations

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from tz_ps_datawarehouse import RunRequest
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import (
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    NetworkRef,
    NewVersionTarget,
    ObjectKey,
    StoredVersionInput,
    VersionId,
)

_REVISION_BEFORE_INPUTS = "0010"

_RECORDED_AT = "2020-01-01T00:00:00+00:00"

_BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))

_PINNED = "run-pinned"

_UNSAVED = "run-unsaved"

_KEYS = HandoverKeys(
    topology=ObjectKey("load/topology.json"), series=ObjectKey("load/series.parquet")
)

_HANDOVER_INTO_HANDOVER = RunRequest(
    method="optimize",
    input=HandoverInput(framework="pypsa", keys=_KEYS),
    target=HandoverTarget(keys=_KEYS),
)

_STORED_VERSION_INTO_HANDOVER = RunRequest(
    method="optimize",
    input=StoredVersionInput(network=_BASELINE),
    target=HandoverTarget(keys=_KEYS),
)


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_run_at_0010(
    database_url: str,
    run_id: str,
    network: NetworkRef | None,
    idempotency_key: str | None = None,
) -> None:
    """A run with one attempt, one log line and one log restart."""
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_INPUTS)
    job_id = f"job-{run_id}"
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO runs (run_id, network_project, network_name, network_version_id, "
                "solve_params_json, created_at, idempotency_key) VALUES (:run_id, :project, "
                ":name, :version_id, '{}', :created_at, :idempotency_key)"
            ),
            {
                "run_id": run_id,
                "project": None if network is None else network.project,
                "name": None if network is None else network.name,
                "version_id": None if network is None else network.version_id,
                "created_at": _RECORDED_AT,
                "idempotency_key": idempotency_key,
            },
        )
        connection.execute(
            text(
                "INSERT INTO jobs (job_id, run_id, status, created_at) "
                "VALUES (:job_id, :run_id, 'submitted', :created_at)"
            ),
            {"job_id": job_id, "run_id": run_id, "created_at": _RECORDED_AT},
        )
        connection.execute(
            text(
                "INSERT INTO run_log_lines (run_id, job_id, attempt, at, source, text) "
                "VALUES (:run_id, :job_id, 1, :at, 'solver', 'solving')"
            ),
            {"run_id": run_id, "job_id": job_id, "at": _RECORDED_AT},
        )
        connection.execute(
            text("INSERT INTO run_log_restarts (job_id, attempt, restart) VALUES (:job_id, 1, 1)"),
            {"job_id": job_id},
        )


def _count_rows_naming(database_url: str, table: str, column: str, value: str) -> int:
    with create_engine(database_url).connect() as connection:
        count = connection.execute(
            text(f"SELECT count(*) FROM {table} WHERE {column} = :value"), {"value": value}
        ).scalar_one()
    return int(count)


def test_a_run_from_before_reads_back_as_a_stored_version_into_a_new_version(
    database_url: str,
) -> None:
    _insert_run_at_0010(database_url, _PINNED, _BASELINE)

    run = SqliteRunStore(database_url).get(_PINNED)

    assert (run.input, run.target) == (StoredVersionInput(network=_BASELINE), NewVersionTarget())


def test_a_replayed_key_of_a_run_from_before_answers_with_that_run(database_url: str) -> None:
    """A replay compares the stored request with the one asked, so a run from before must
    read back as the request ``Network.solve`` builds now."""
    _insert_run_at_0010(database_url, _PINNED, _BASELINE, idempotency_key="retry-me")
    request = RunRequest(
        method="optimize", input=StoredVersionInput(network=_BASELINE), target=NewVersionTarget()
    )

    submission = SqliteRunStore(database_url).submit(request, idempotency_key="retry-me")

    assert (submission.run_id, submission.is_new) == (_PINNED, False)


def test_a_run_with_no_network_is_deleted_with_its_jobs_and_its_log_lines(
    database_url: str,
) -> None:
    _insert_run_at_0010(database_url, _UNSAVED, None)

    store = SqliteRunStore(database_url)

    assert not store.exists(_UNSAVED)
    assert not store.has_job(f"job-{_UNSAVED}")
    assert _count_rows_naming(database_url, "run_log_lines", "run_id", _UNSAVED) == 0
    assert _count_rows_naming(database_url, "run_log_restarts", "job_id", f"job-{_UNSAVED}") == 0


def test_a_run_with_a_network_keeps_its_jobs_and_its_log_lines(database_url: str) -> None:
    _insert_run_at_0010(database_url, _PINNED, _BASELINE)
    _insert_run_at_0010(database_url, _UNSAVED, None)

    store = SqliteRunStore(database_url)

    log = store.read_log(_PINNED, limit=10)
    assert [job.job_id for job in store.list_jobs(_PINNED)] == [f"job-{_PINNED}"]
    assert [line.text for line in log.lines] == ["solving"]
    assert log.attempt is not None
    assert log.attempt.restart == 1


@pytest.mark.parametrize(
    "request_with_a_handover",
    [_HANDOVER_INTO_HANDOVER, _STORED_VERSION_INTO_HANDOVER],
    ids=["handover-into-handover", "stored-version-into-handover"],
)
def test_the_downgrade_refuses_before_it_loses_a_run_with_a_handover(
    database_url: str, request_with_a_handover: RunRequest
) -> None:
    # Arrange
    store = SqliteRunStore(database_url)
    submission = store.submit(request_with_a_handover)

    # Act
    with pytest.raises(NotImplementedError):
        command.downgrade(_configuration(database_url), _REVISION_BEFORE_INPUTS)

    # Assert
    run = SqliteRunStore(database_url).get(submission.run_id)
    assert (run.input, run.target) == (
        request_with_a_handover.input,
        request_with_a_handover.target,
    )


def test_the_downgrade_keeps_a_stored_version_into_a_new_version(database_url: str) -> None:
    # Arrange
    store = SqliteRunStore(database_url)
    submission = store.submit(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(network=_BASELINE),
            target=NewVersionTarget(),
        )
    )

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_INPUTS)

    # Assert
    assert SqliteRunStore(database_url).get(submission.run_id).input == StoredVersionInput(
        network=_BASELINE
    )
