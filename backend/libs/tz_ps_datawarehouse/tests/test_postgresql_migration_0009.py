"""PostgreSQL revision 0009 renames HiGHS's `method` solve option to `algorithm` in every
stored run's solve params, as 0019 does on SQLite."""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from alembic import command
from alembic.config import Config
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_datawarehouse import (
    PostgresqlLimits,
    StorageConfig,
    WarehouseKind,
    build_run_store,
    build_workflow_run_store,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import (
    build_engine,
    build_migration_config,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings

_REVISION_BEFORE_THE_ALGORITHM = "0008"

_CHOSE = "run-chose-ipm"

_CHOSE_NONE = "run-chose-nothing"

_WORKFLOW_RUN = "workflow-run-chose-ipm"

_INSERT_RUN = text(
    "INSERT INTO runs (run_id, input_kind, network_project, network_name, network_version_id, "
    "target_kind, solve_params_json, method, created_at) VALUES (:run_id, 'stored-version', "
    "'acme', 'baseline', 'v1', 'new-version', :params, 'optimize', now())"
)

_INSERT_WORKFLOW_RUN = text(
    "INSERT INTO workflow_runs (run_id, code_hash, values_json, steps_json, solve_params_json, "
    "status, created_at) VALUES (:run_id, 'abc', '{}', '[]', :params, 'running', now())"
)

_SELECT_PARAMS = "SELECT solve_params_json FROM {table} WHERE run_id = :run_id"


def _configure_on(connection: Connection) -> Config:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    return configuration


def _run_on_a_connection(url: str, work: Callable[[Connection], object]) -> object:
    async def run() -> object:
        engine: AsyncEngine = build_engine(url, PostgresqlLimits())
        try:
            async with engine.begin() as connection:
                return await connection.run_sync(work)
        finally:
            await engine.dispose()

    return asyncio.run(run())


def _insert_runs_at_0008(url: str) -> None:
    def upgrade_and_insert(connection: Connection) -> None:
        command.upgrade(_configure_on(connection), _REVISION_BEFORE_THE_ALGORITHM)
        connection.execute(
            _INSERT_RUN,
            {"run_id": _CHOSE, "params": '{"solver": "highs", "method": "ipm", "threads": 4}'},
        )
        connection.execute(_INSERT_RUN, {"run_id": _CHOSE_NONE, "params": "{}"})
        connection.execute(
            _INSERT_WORKFLOW_RUN,
            {"run_id": _WORKFLOW_RUN, "params": '{"PyPSA": {"method": "ipm"}}'},
        )

    _run_on_a_connection(url, upgrade_and_insert)


def _build_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def test_a_run_from_before_reads_its_method_as_algorithm(postgresql_url: str) -> None:
    # Arrange
    _insert_runs_at_0008(postgresql_url)

    # Act
    store = build_run_store(_build_storage(postgresql_url))

    # Assert
    assert (store.get(_CHOSE).solve_params, store.get(_CHOSE_NONE).solve_params) == (
        {"solver": "highs", "algorithm": "ipm", "threads": 4},
        {},
    )


def test_a_workflow_run_from_before_reads_its_method_as_algorithm(postgresql_url: str) -> None:
    # Arrange
    _insert_runs_at_0008(postgresql_url)

    # Act
    store = build_workflow_run_store(_build_storage(postgresql_url))

    # Assert
    assert store.get(_WORKFLOW_RUN).request.solve_params == {"PyPSA": {"algorithm": "ipm"}}


def test_the_downgrade_names_the_algorithm_method_again(postgresql_url: str) -> None:
    # Arrange
    _insert_runs_at_0008(postgresql_url)
    build_run_store(_build_storage(postgresql_url))

    def downgrade_and_read(connection: Connection) -> tuple[str, str]:
        command.downgrade(_configure_on(connection), _REVISION_BEFORE_THE_ALGORITHM)
        return (
            connection.execute(
                text(_SELECT_PARAMS.format(table="runs")), {"run_id": _CHOSE}
            ).scalar_one(),
            connection.execute(
                text(_SELECT_PARAMS.format(table="workflow_runs")), {"run_id": _WORKFLOW_RUN}
            ).scalar_one(),
        )

    # Act
    read = _run_on_a_connection(postgresql_url, downgrade_and_read)

    # Assert
    assert read == (
        '{"solver": "highs", "method": "ipm", "threads": 4}',
        '{"PyPSA": {"method": "ipm"}}',
    )
