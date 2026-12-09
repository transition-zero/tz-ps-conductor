"""The PostgreSQL run store beside the warehouse in one database. The portable behaviour
lives in test_run_store_contract.py."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_datawarehouse import (
    DurableRunStore,
    InputsChange,
    RunNotFoundError,
    RunRequest,
    SolveResult,
    StorageConfig,
    Warehouse,
    WarehouseKind,
    build_run_store,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql import run_store as postgresql_run_store
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import (
    JobAttempt,
    LogLine,
    LogSource,
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NetworkStatus,
    NewVersionTarget,
    ObjectKey,
    ProjectModel,
    RunAttempt,
    StoredVersionInput,
    VersionId,
)
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover
from tz_ps_testing.warehouses import build_warehouse_dependencies

KEY = NetworkKey(project="acme", name="baseline")

REQUEST = RunRequest(
    method="optimize",
    input=StoredVersionInput(
        network=NetworkRef(project=KEY.project, name=KEY.name, version_id=VersionId("1"))
    ),
    target=NewVersionTarget(),
)


@pytest.fixture()
def storage(postgresql_url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=postgresql_url),
    )


@pytest.fixture()
def warehouse(storage: StorageConfig) -> Iterator[Warehouse]:
    built = build_warehouse(build_warehouse_dependencies(storage))
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        built.networks.add(
            NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa"),
            "create network",
        )
        yield built
    finally:
        built.stop()


@pytest.fixture()
def runs(storage: StorageConfig, warehouse: Warehouse) -> DurableRunStore:
    return build_run_store(storage)


def _save_a_run(warehouse: Warehouse, attempt: RunAttempt) -> VersionId:
    return warehouse.networks.update(
        KEY,
        SolveResult(attempt),
        "results",
        status=NetworkStatus.FAILED,
        parent_version_id=VersionId("1"),
    ).version_id


def test_a_run_s_save_names_a_run_the_run_store_holds(
    warehouse: Warehouse, runs: DurableRunStore
) -> None:
    # Arrange
    submission = runs.submit(REQUEST)

    # Act
    version_id = _save_a_run(
        warehouse, RunAttempt(run_id=submission.run_id, attempt_id=submission.job_id)
    )

    # Assert
    authored = warehouse.networks.get_record(KEY, version_id=version_id).version
    assert authored.authoring_run_id is not None
    assert runs.get(authored.authoring_run_id).run_id == submission.run_id


def test_a_run_s_save_naming_a_run_the_store_does_not_hold_is_refused(
    warehouse: Warehouse, runs: DurableRunStore
) -> None:
    # Act
    with pytest.raises(RunNotFoundError) as refused:
        _save_a_run(warehouse, RunAttempt(run_id="run-nobody-submitted", attempt_id="job-1"))

    # Assert
    assert refused.value.run_id == "run-nobody-submitted"
    assert [version.version_id for version in warehouse.networks.list_versions(KEY)] == ["1"]


def test_a_run_s_inputs_change_naming_a_run_the_store_does_not_hold_is_refused(
    warehouse: Warehouse, runs: DurableRunStore
) -> None:
    # Arrange
    handover = write_solved_handover(
        NetworkHandover(
            InMemoryObjectStore(),
            topology=ObjectKey("output/topology.json"),
            series=ObjectKey("output/series.parquet"),
        )
    )
    attempt = RunAttempt(run_id="run-nobody-submitted", attempt_id="job-1")

    # Act
    with pytest.raises(RunNotFoundError) as refused:
        warehouse.networks.update(
            KEY, InputsChange(attempt, handover), "fixed", parent_version_id=VersionId("1")
        )

    # Assert
    assert refused.value.run_id == "run-nobody-submitted"
    assert [version.version_id for version in warehouse.networks.list_versions(KEY)] == ["1"]


def test_a_restart_between_reading_the_lines_and_the_count_is_not_mixed_into_one_page(
    storage: StorageConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    runs, other = build_run_store(storage), build_run_store(storage)
    submission = runs.submit(REQUEST)
    line = LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text="first try")
    runs.append_log(submission.job_id, 1, [line])
    count_the_restarts = postgresql_run_store._read_restart_count

    async def restart_then_count(connection: AsyncConnection, attempt: JobAttempt) -> int:
        other.restart_log(submission.job_id, 1)
        return await count_the_restarts(connection, attempt)

    monkeypatch.setattr(postgresql_run_store, "_read_restart_count", restart_then_count)

    # Act
    log = runs.read_log(submission.run_id, limit=10)

    # Assert
    assert log.attempt is not None
    assert (log.attempt.restart, [line.text for line in log.lines]) == (0, ["first try"])


def test_deleting_a_run_that_authored_a_version_keeps_the_version(
    warehouse: Warehouse, runs: DurableRunStore
) -> None:
    """A saved version belongs to the warehouse, so it outlives the run that wrote it."""
    # Arrange
    submission = runs.submit(REQUEST)
    version_id = _save_a_run(
        warehouse, RunAttempt(run_id=submission.run_id, attempt_id=submission.job_id)
    )

    # Act
    runs.delete(submission.run_id)

    # Assert
    authored = warehouse.networks.get_record(KEY, version_id=version_id).version
    assert authored.authoring_run_id is None
    assert not runs.exists(submission.run_id)
