"""Revision 0019 keeps the run values key of a run's input and target handovers on
PostgreSQL, as 0025 does on SQLite."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import RunRequest, StorageConfig, WarehouseKind, build_run_store
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import HandoverInput, HandoverKeys, HandoverTarget, ObjectKey

_REVISION_BEFORE_THE_RUN_VALUES = "0018"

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

_INSERT_RUN = (
    "INSERT INTO runs (run_id, input_kind, input_framework, input_topology_key, "
    "input_series_key, target_kind, target_topology_key, target_series_key, "
    "solve_params_json, created_at, idempotency_key, method) VALUES (:run_id, 'handover', "
    "'pypsa', 'load/topology.json', 'load/series.parquet', 'handover', 'solve/topology.json', "
    "'solve/series.parquet', '{}', now(), 'retry-me', 'optimize')"
)

_INSERT_JOB = (
    "INSERT INTO jobs (job_id, run_id, status, created_at) "
    "VALUES ('job-before', :run_id, 'submitted', now())"
)

_SELECT_RUN_VALUES_COLUMNS = (
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'runs' "
    "AND column_name IN ('input_run_values_key', 'target_run_values_key')"
)


def _run_on_a_connection(url: str, work: Callable[[AsyncConnection], Any]) -> None:
    async def run() -> None:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await work(connection)
        finally:
            await engine.dispose()

    asyncio.run(run())


def _upgrade_to_the_revision_before_the_run_values(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_THE_RUN_VALUES)


def _downgrade_to_the_revision_before_the_run_values(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_THE_RUN_VALUES)


def _insert_run_at_0018(url: str) -> None:
    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to_the_revision_before_the_run_values)
        await connection.execute(text(_INSERT_RUN), {"run_id": _RUN})
        await connection.execute(text(_INSERT_JOB), {"run_id": _RUN})

    _run_on_a_connection(url, insert)


def _build_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def test_a_run_from_before_reads_back_with_handovers_that_name_no_run_values(
    postgresql_url: str,
) -> None:
    # Arrange
    _insert_run_at_0018(postgresql_url)

    # Act
    run = build_run_store(_build_storage(postgresql_url)).get(_RUN)

    # Assert
    assert (run.input, run.target) == (_REQUEST_BEFORE.input, _REQUEST_BEFORE.target)


def test_a_replayed_key_of_a_run_from_before_answers_with_that_run(postgresql_url: str) -> None:
    # Arrange
    _insert_run_at_0018(postgresql_url)

    # Act
    submission = build_run_store(_build_storage(postgresql_url)).submit(
        _REQUEST_BEFORE, idempotency_key="retry-me"
    )

    # Assert
    assert (submission.run_id, submission.is_new) == (_RUN, False)


def test_the_downgrade_removes_the_run_values_keys_and_keeps_the_runs(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_run_at_0018(postgresql_url)
    named = RunRequest(
        input=_REQUEST_BEFORE.input,
        target=HandoverTarget(
            keys=_TARGET_KEYS.model_copy(
                update={"run_values": ObjectKey("solve/run_values.parquet")}
            )
        ),
        method=_METHOD,
    )
    named_run = build_run_store(_build_storage(postgresql_url)).submit(named).run_id

    # Act
    _run_on_a_connection(
        postgresql_url,
        lambda connection: connection.run_sync(_downgrade_to_the_revision_before_the_run_values),
    )

    # Assert
    assert read_postgresql(postgresql_url, _SELECT_RUN_VALUES_COLUMNS) == []
    assert sorted(read_postgresql(postgresql_url, "SELECT run_id FROM runs")) == sorted(
        [(_RUN,), (named_run,)]
    )
