"""Revision 0018 keeps a run's warnings. A run from before reads as having none."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore

_REVISION_BEFORE_THE_WARNINGS = "0017"

_STORED = "run-stored-version"


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_run_at_0017(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_WARNINGS)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO runs (run_id, input_kind, network_project, network_name, "
                "network_version_id, target_kind, solve_params_json, method, created_at, "
                "finished_at) VALUES (:run_id, 'stored-version', 'acme', 'baseline', 'v1', "
                "'new-version', '{}', 'optimize', '2020-01-01T00:00:00+00:00', "
                "'2020-01-01T00:01:00+00:00')"
            ),
            {"run_id": _STORED},
        )


def test_a_run_from_before_reads_as_having_no_warnings(database_url: str) -> None:
    # Arrange
    _insert_run_at_0017(database_url)

    # Act
    run = SqliteRunStore(database_url).get(_STORED)

    # Assert
    assert run.warnings == ()


def test_the_downgrade_removes_the_warnings_and_keeps_the_runs(database_url: str) -> None:
    # Arrange
    _insert_run_at_0017(database_url)
    SqliteRunStore(database_url)

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_WARNINGS)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("runs")
    assert "warnings" not in {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM runs")).scalars().all()
    assert run_ids == [_STORED]
