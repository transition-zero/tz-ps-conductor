"""Revision 0025 keeps the run values key of a run's input and target handovers."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse import RunRequest
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import HandoverInput, HandoverKeys, HandoverTarget, ObjectKey

_REVISION_BEFORE_THE_RUN_VALUES = "0024"

_RUN = "run-before"

_METHOD = "optimize"

_INPUT_KEYS = HandoverKeys(
    topology=ObjectKey("load/topology.json"), series=ObjectKey("load/series.parquet")
)

_TARGET_KEYS = HandoverKeys(
    topology=ObjectKey("solve/topology.json"), series=ObjectKey("solve/series.parquet")
)

_REQUEST_BEFORE = RunRequest(
    input=HandoverInput(framework="pypsa", keys=_INPUT_KEYS),
    target=HandoverTarget(keys=_TARGET_KEYS),
    method=_METHOD,
)

_RUN_VALUES_COLUMNS = {"input_run_values_key", "target_run_values_key"}


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_run_at_0024(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_RUN_VALUES)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO runs (run_id, input_kind, input_framework, input_topology_key, "
                "input_series_key, target_kind, target_topology_key, target_series_key, "
                "solve_params_json, created_at, idempotency_key, method) VALUES (:run_id, "
                "'handover', 'pypsa', 'load/topology.json', 'load/series.parquet', 'handover', "
                "'solve/topology.json', 'solve/series.parquet', '{}', "
                "'2020-01-01T00:00:00+00:00', 'retry-me', 'optimize')"
            ),
            {"run_id": _RUN},
        )
        connection.execute(
            text(
                "INSERT INTO jobs (job_id, run_id, status, created_at) "
                "VALUES ('job-before', :run_id, 'submitted', '2020-01-01T00:00:00+00:00')"
            ),
            {"run_id": _RUN},
        )


def test_a_run_from_before_reads_back_with_handovers_that_name_no_run_values(
    database_url: str,
) -> None:
    # Arrange
    _insert_run_at_0024(database_url)

    # Act
    run = SqliteRunStore(database_url).get(_RUN)

    # Assert
    assert (run.input, run.target) == (_REQUEST_BEFORE.input, _REQUEST_BEFORE.target)


def test_a_replayed_key_of_a_run_from_before_answers_with_that_run(database_url: str) -> None:
    # Arrange
    _insert_run_at_0024(database_url)

    # Act
    submission = SqliteRunStore(database_url).submit(_REQUEST_BEFORE, idempotency_key="retry-me")

    # Assert
    assert (submission.run_id, submission.is_new) == (_RUN, False)


def test_the_downgrade_removes_the_run_values_keys_and_keeps_the_runs(database_url: str) -> None:
    # Arrange
    _insert_run_at_0024(database_url)
    named = RunRequest(
        input=_REQUEST_BEFORE.input,
        target=HandoverTarget(
            keys=_TARGET_KEYS.model_copy(
                update={"run_values": ObjectKey("solve/run_values.parquet")}
            )
        ),
        method=_METHOD,
    )
    named_run = SqliteRunStore(database_url).submit(named).run_id

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_RUN_VALUES)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("runs")
    assert not _RUN_VALUES_COLUMNS & {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM runs")).scalars().all()
    assert sorted(run_ids) == sorted([_RUN, named_run])
