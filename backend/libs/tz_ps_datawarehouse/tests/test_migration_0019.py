"""Revision 0019 renames HiGHS's `method` solve option to `algorithm` in every stored run's
solve params."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)

_REVISION_BEFORE_THE_ALGORITHM = "0018"

_CHOSE = "run-chose-ipm"

_CHOSE_NONE = "run-chose-nothing"

_WORKFLOW_RUN = "workflow-run-chose-ipm"


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_runs_at_0018(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_ALGORITHM)
    with create_engine(database_url).begin() as connection:
        for run_id, params in (
            (_CHOSE, '{"solver": "highs", "method": "ipm", "threads": 4}'),
            (_CHOSE_NONE, "{}"),
        ):
            connection.execute(
                text(
                    "INSERT INTO runs (run_id, input_kind, network_project, network_name, "
                    "network_version_id, target_kind, solve_params_json, method, created_at) "
                    "VALUES (:run_id, 'stored-version', 'acme', 'baseline', 'v1', "
                    "'new-version', :params, 'optimize', '2020-01-01T00:00:00+00:00')"
                ),
                {"run_id": run_id, "params": params},
            )
        connection.execute(
            text(
                "INSERT INTO workflow_runs (run_id, code_hash, values_json, status, created_at, "
                "solve_params_json) VALUES (:run_id, 'abc', '{}', 'running', "
                "'2020-01-01T00:00:00+00:00', :params)"
            ),
            {"run_id": _WORKFLOW_RUN, "params": '{"PyPSA": {"method": "ipm"}}'},
        )


def _read_params_json(database_url: str, table: str, run_id: str) -> str:
    with create_engine(database_url).connect() as connection:
        return str(
            connection.execute(
                text(f"SELECT solve_params_json FROM {table} WHERE run_id = :run_id"),
                {"run_id": run_id},
            ).scalar_one()
        )


def test_a_run_from_before_reads_its_method_as_algorithm(database_url: str) -> None:
    # Arrange
    _insert_runs_at_0018(database_url)

    # Act
    store = SqliteRunStore(database_url)

    # Assert
    assert (
        store.get(_CHOSE).solve_params,
        store.get(_CHOSE_NONE).solve_params,
    ) == (
        {"solver": "highs", "algorithm": "ipm", "threads": 4},
        {},
    )


def test_a_workflow_run_from_before_reads_its_method_as_algorithm(database_url: str) -> None:
    # Arrange
    _insert_runs_at_0018(database_url)

    # Act
    store = SqliteWorkflowRunStore(database_url)

    # Assert
    assert store.get(_WORKFLOW_RUN).request.solve_params == {"PyPSA": {"algorithm": "ipm"}}


def test_the_downgrade_names_the_algorithm_method_again(database_url: str) -> None:
    # Arrange
    _insert_runs_at_0018(database_url)
    SqliteRunStore(database_url)

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_ALGORITHM)

    # Assert
    assert (
        _read_params_json(database_url, "runs", _CHOSE),
        _read_params_json(database_url, "workflow_runs", _WORKFLOW_RUN),
    ) == (
        '{"solver": "highs", "method": "ipm", "threads": 4}',
        '{"PyPSA": {"method": "ipm"}}',
    )
