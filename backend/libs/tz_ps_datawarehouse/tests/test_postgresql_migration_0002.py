"""Revision 0002 gives a run an input and a target on PostgreSQL, as 0011 does on SQLite."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

import pytest
from alembic import command
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import RunRequest, StorageConfig, WarehouseKind, build_run_store
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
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

_REVISION_BEFORE_INPUTS = "0001"

_BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))

_PINNED = "run-pinned"

_UNSAVED = "run-unsaved"

_KEYS = HandoverKeys(
    topology=ObjectKey("load/topology.json"), series=ObjectKey("load/series.parquet")
)

_INSERT_RUN = (
    "INSERT INTO runs (run_id, network_project, network_name, network_version_id, "
    "solve_params_json, created_at) VALUES (:run_id, :project, :name, :version_id, '{}', now())"
)

_INSERT_JOB = (
    "INSERT INTO jobs (job_id, run_id, status, created_at) "
    "VALUES (:job_id, :run_id, 'submitted', now())"
)

_INSERT_LOG_LINE = (
    "INSERT INTO run_log_lines (run_id, job_id, attempt, at, source, text) "
    "VALUES (:run_id, :job_id, 1, now(), 'solver', 'solving')"
)

_INSERT_LOG_RESTART = (
    "INSERT INTO run_log_restarts (job_id, attempt, restart) VALUES (:job_id, 1, 1)"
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


def _upgrade_to_the_revision_before_inputs(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, _REVISION_BEFORE_INPUTS)


def _downgrade_to_the_revision_before_inputs(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.downgrade(configuration, _REVISION_BEFORE_INPUTS)


def _insert_runs_at_0001(url: str, runs: dict[str, NetworkRef | None]) -> None:
    """Each run with one attempt, one log line and one log restart."""

    async def insert(connection: AsyncConnection) -> None:
        await connection.run_sync(_upgrade_to_the_revision_before_inputs)
        for run_id, network in runs.items():
            names = {"run_id": run_id, "job_id": f"job-{run_id}"}
            await connection.execute(text(_INSERT_RUN), {**names, **_build_network(network)})
            for statement in (_INSERT_JOB, _INSERT_LOG_LINE, _INSERT_LOG_RESTART):
                await connection.execute(text(statement), names)

    _run_on_a_connection(url, insert)


def _build_network(network: NetworkRef | None) -> dict[str, str | None]:
    return {
        "project": None if network is None else network.project,
        "name": None if network is None else network.name,
        "version_id": None if network is None else network.version_id,
    }


def _build_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def test_a_run_from_before_reads_back_as_a_stored_version_into_a_new_version(
    postgresql_url: str,
) -> None:
    # Arrange
    _insert_runs_at_0001(postgresql_url, {_PINNED: _BASELINE})

    # Act
    run = build_run_store(_build_storage(postgresql_url)).get(_PINNED)

    # Assert
    assert (run.input, run.target) == (StoredVersionInput(network=_BASELINE), NewVersionTarget())


def test_a_run_with_no_network_is_deleted_with_its_jobs_and_its_log_lines(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    _insert_runs_at_0001(postgresql_url, {_PINNED: _BASELINE, _UNSAVED: None})

    # Act
    store = build_run_store(_build_storage(postgresql_url))

    # Assert
    assert (store.exists(_UNSAVED), store.has_job(f"job-{_UNSAVED}")) == (False, False)
    assert read_postgresql(postgresql_url, "SELECT DISTINCT run_id FROM run_log_lines") == [
        (_PINNED,)
    ]
    assert read_postgresql(postgresql_url, "SELECT job_id FROM run_log_restarts") == [
        (f"job-{_PINNED}",)
    ]


@pytest.mark.parametrize(
    "request_with_a_handover",
    [
        RunRequest(
            method="optimize",
            input=HandoverInput(framework="pypsa", keys=_KEYS),
            target=HandoverTarget(keys=_KEYS),
        ),
        RunRequest(
            method="optimize",
            input=StoredVersionInput(network=_BASELINE),
            target=HandoverTarget(keys=_KEYS),
        ),
    ],
    ids=["handover-into-handover", "stored-version-into-handover"],
)
def test_the_downgrade_refuses_before_it_loses_a_run_with_a_handover(
    postgresql_url: str, request_with_a_handover: RunRequest
) -> None:
    # Arrange
    submission = build_run_store(_build_storage(postgresql_url)).submit(request_with_a_handover)

    # Act
    with pytest.raises(NotImplementedError):
        _run_on_a_connection(
            postgresql_url,
            lambda connection: connection.run_sync(_downgrade_to_the_revision_before_inputs),
        )

    # Assert
    run = build_run_store(_build_storage(postgresql_url)).get(submission.run_id)
    assert (run.input, run.target) == (
        request_with_a_handover.input,
        request_with_a_handover.target,
    )
