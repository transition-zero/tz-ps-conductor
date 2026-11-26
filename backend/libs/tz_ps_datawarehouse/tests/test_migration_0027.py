"""Revision 0027 deletes the step outputs of a workflow run that nobody used, and backfills
the last use of each run that had already ended."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config

_REVISION_BEFORE_THE_SWEEP = "0026"

_ENDED_RUN = "run-that-ended"

_LIVE_RUN = "run-that-is-live"

_END_OF_THE_ENDED_RUN = "2020-01-01T00:00:00+00:00"

_INSERT_RUN = (
    "INSERT INTO workflow_runs (run_id, code_hash, values_json, status, created_at, "
    "started_at, finished_at, steps_json, solve_params_json) VALUES (:run_id, 'hash', '{}', "
    ":status, '2019-01-01T00:00:00+00:00', '2019-01-01T00:00:00+00:00', :finished_at, '[]', "
    "'{}')"
)

_SWEEP_COLUMNS = {"outputs_used_at", "outputs_deleted_at"}


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_the_runs_at_0026(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_SWEEP)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(_INSERT_RUN),
            {"run_id": _ENDED_RUN, "status": "succeeded", "finished_at": _END_OF_THE_ENDED_RUN},
        )
        connection.execute(
            text(_INSERT_RUN),
            {"run_id": _LIVE_RUN, "status": "running", "finished_at": None},
        )


def _read_the_uses(database_url: str) -> dict[str, str | None]:
    with create_engine(database_url).connect() as connection:
        rows = connection.execute(text("SELECT run_id, outputs_used_at FROM workflow_runs")).all()
    return {run_id: used_at for run_id, used_at in rows}


def test_the_backfill_makes_the_end_of_an_ended_run_its_last_use(database_url: str) -> None:
    # Arrange
    _insert_the_runs_at_0026(database_url)

    # Act
    command.upgrade(_configuration(database_url), "0027")

    # Assert
    assert _read_the_uses(database_url)[_ENDED_RUN] == _END_OF_THE_ENDED_RUN


def test_the_backfill_leaves_a_live_run_with_no_last_use(database_url: str) -> None:
    # Arrange
    _insert_the_runs_at_0026(database_url)

    # Act
    command.upgrade(_configuration(database_url), "0027")

    # Assert
    assert _read_the_uses(database_url)[_LIVE_RUN] is None


def test_the_downgrade_removes_the_sweep_columns_and_keeps_the_runs(database_url: str) -> None:
    # Arrange
    _insert_the_runs_at_0026(database_url)
    command.upgrade(_configuration(database_url), "0027")

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_SWEEP)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("workflow_runs")
    assert not _SWEEP_COLUMNS & {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM workflow_runs")).scalars().all()
    assert sorted(run_ids) == sorted([_ENDED_RUN, _LIVE_RUN])
