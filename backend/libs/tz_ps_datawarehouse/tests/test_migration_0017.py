"""Revision 0017 records the method a run runs. A run from before ran its framework's
default method."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse import RunRequest
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import NetworkRef, NewVersionTarget, StoredVersionInput, VersionId

_REVISION_BEFORE_THE_METHOD = "0016"

_RECORDED_AT = "2020-01-01T00:00:00+00:00"

_BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))

_STORED = "run-stored-version"

_CALLIOPE_HANDOVER = "run-calliope-handover"

_PYPSA_HANDOVER = "run-pypsa-handover"


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_stored_version_run_at_0016(
    database_url: str, run_id: str, idempotency_key: str | None = None
) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_METHOD)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO runs (run_id, input_kind, network_project, network_name, "
                "network_version_id, target_kind, solve_params_json, created_at, "
                "idempotency_key) VALUES (:run_id, 'stored-version', :project, :name, "
                ":version_id, 'new-version', '{}', :created_at, :idempotency_key)"
            ),
            {
                "run_id": run_id,
                "project": _BASELINE.project,
                "name": _BASELINE.name,
                "version_id": _BASELINE.version_id,
                "created_at": _RECORDED_AT,
                "idempotency_key": idempotency_key,
            },
        )
        connection.execute(
            text(
                "INSERT INTO jobs (job_id, run_id, status, created_at) "
                "VALUES (:job_id, :run_id, 'submitted', :created_at)"
            ),
            {"job_id": f"job-{run_id}", "run_id": run_id, "created_at": _RECORDED_AT},
        )


def _insert_handover_run_at_0016(database_url: str, run_id: str, framework: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_METHOD)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO runs (run_id, input_kind, input_framework, input_topology_key, "
                "input_series_key, target_kind, target_topology_key, target_series_key, "
                "solve_params_json, created_at) VALUES (:run_id, 'handover', :framework, "
                "'in/topology.json', 'in/series.parquet', 'handover', 'out/topology.json', "
                "'out/series.parquet', '{}', :created_at)"
            ),
            {"run_id": run_id, "framework": framework, "created_at": _RECORDED_AT},
        )


def test_a_run_from_before_reads_as_optimize(database_url: str) -> None:
    # Arrange
    _insert_stored_version_run_at_0016(database_url, _STORED)

    # Act
    run = SqliteRunStore(database_url).get(_STORED)

    # Assert
    assert run.method == "optimize"


def test_a_calliope_handover_run_from_before_reads_as_plan(database_url: str) -> None:
    # Arrange
    _insert_handover_run_at_0016(database_url, _CALLIOPE_HANDOVER, "Calliope")
    _insert_handover_run_at_0016(database_url, _PYPSA_HANDOVER, "PyPSA")

    # Act
    store = SqliteRunStore(database_url)

    # Assert
    assert (store.get(_CALLIOPE_HANDOVER).method, store.get(_PYPSA_HANDOVER).method) == (
        "plan",
        "optimize",
    )


def test_a_replayed_key_of_a_run_from_before_answers_with_that_run(database_url: str) -> None:
    # Arrange
    _insert_stored_version_run_at_0016(database_url, _STORED, idempotency_key="retry-me")
    request = RunRequest(
        input=StoredVersionInput(network=_BASELINE), target=NewVersionTarget(), method="optimize"
    )

    # Act
    submission = SqliteRunStore(database_url).submit(request, idempotency_key="retry-me")

    # Assert
    assert (submission.run_id, submission.is_new) == (_STORED, False)


def test_the_downgrade_removes_the_method_and_keeps_the_runs(database_url: str) -> None:
    # Arrange
    _insert_stored_version_run_at_0016(database_url, _STORED)
    SqliteRunStore(database_url)

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_METHOD)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("runs")
    assert "method" not in {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM runs")).scalars().all()
    assert run_ids == [_STORED]
