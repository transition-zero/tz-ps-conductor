from __future__ import annotations

import asyncio
import shutil
import sys
from collections.abc import Awaitable, Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    RunRequest,
    StorageConfig,
    WarehouseKind,
    build_async_import_store,
    build_async_run_store,
    build_async_warehouse,
    build_heartbeat_store,
    build_import_store,
    build_run_store,
    build_warehouse,
    build_workflow_run_store,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git, _project_gate
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_project_record_path,
    encode_project_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.settings import GitSettings
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_datawarehouse.errors import GitNotInstalledError, PostgresqlDriverNotInstalledError
from tz_ps_models import (
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NewVersionTarget,
    ProjectModel,
    StoredVersionInput,
    VersionId,
    WorkflowKey,
    WorkflowRunRequest,
    WorkflowSave,
)
from tz_ps_testing.warehouses import build_warehouse_dependencies


def _storage(root: Path, kind: WarehouseKind) -> StorageConfig:
    return StorageConfig(root_path=str(root), warehouse_kind=kind)


def _postgresql_storage(url: str) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=url)
    )


def _build_warehouse_from_storage(storage: StorageConfig) -> object:
    """Named, not a lambda, so the parametrised id says which factory ran."""
    return build_warehouse(build_warehouse_dependencies(storage))


def _build_async_warehouse_from_storage(storage: StorageConfig) -> object:
    return build_async_warehouse(build_warehouse_dependencies(storage))


@pytest.mark.parametrize(
    "build",
    [
        _build_warehouse_from_storage,
        _build_async_warehouse_from_storage,
        build_run_store,
        build_async_run_store,
        build_import_store,
        build_async_import_store,
    ],
)
def test_a_postgresql_store_without_its_driver_names_the_extra_to_install(
    build: Callable[[StorageConfig], object], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setitem(sys.modules, "asyncpg", None)
    storage = _postgresql_storage("postgresql+asyncpg://composer@localhost/composer")

    # Act / Assert
    with pytest.raises(PostgresqlDriverNotInstalledError, match=r"tz-ps-conductor\[postgresql\]"):
        build(storage)


def test_the_postgresql_kind_builds_a_warehouse_on_its_database(postgresql_url: str) -> None:
    # Arrange
    first = build_warehouse(build_warehouse_dependencies(_postgresql_storage(postgresql_url)))
    first.projects.create(ProjectModel(name="acme"))
    first.networks.add(
        NetworkModel(project_name="acme", name="baseline", framework_name="acme-fw"), "v1"
    )
    first.stop()

    # Act
    second = build_warehouse(build_warehouse_dependencies(_postgresql_storage(postgresql_url)))

    # Assert
    try:
        assert second.projects.exists("acme")
        assert second.networks.exists(NetworkKey(project="acme", name="baseline"))
    finally:
        second.stop()


async def _count_other_connections(url: str) -> int:
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with engine.connect() as connection:
            counted = await connection.execute(text(_OTHER_CONNECTIONS))
            return int(counted.scalar_one())
    finally:
        await engine.dispose()


async def _count_once_closed(url: str) -> int:
    # A server ends a backend a moment after its client closes the socket.
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 5.0
    while (count := await _count_other_connections(url)) and loop.time() < deadline:
        await asyncio.sleep(0.05)
    return count


_OTHER_CONNECTIONS = (
    "SELECT count(*) FROM pg_stat_activity "
    "WHERE datname = current_database() AND pid <> pg_backend_pid()"
)


def test_stopping_a_postgresql_warehouse_closes_its_connections(postgresql_url: str) -> None:
    # Arrange
    warehouse = build_warehouse(build_warehouse_dependencies(_postgresql_storage(postgresql_url)))
    warehouse.projects.create(ProjectModel(name="acme"))
    held = asyncio.run(_count_other_connections(postgresql_url))

    # Act
    warehouse.stop()

    # Assert
    assert held > 0
    assert asyncio.run(_count_once_closed(postgresql_url)) == 0


def test_stopping_the_async_postgresql_form_closes_its_connections(postgresql_url: str) -> None:
    # Arrange
    warehouse = build_async_warehouse(
        build_warehouse_dependencies(_postgresql_storage(postgresql_url))
    )

    async def create_then_count() -> int:
        await warehouse.projects.create(ProjectModel(name="acme"))
        return await _count_other_connections(postgresql_url)

    async def stop_then_count() -> int:
        await warehouse.stop()
        return await _count_once_closed(postgresql_url)

    # Act
    counts = asyncio.run(_run_in_turn(create_then_count, stop_then_count))

    # Assert
    assert counts[0] > 0
    assert counts[1] == 0


async def _run_in_turn(*steps: Callable[[], Awaitable[int]]) -> list[int]:
    return [await step() for step in steps]


def test_the_async_postgresql_form_builds_on_a_running_loop(postgresql_url: str) -> None:
    # Arrange
    async def build_then_create() -> bool:
        warehouse = build_async_warehouse(
            build_warehouse_dependencies(_postgresql_storage(postgresql_url))
        )
        try:
            await warehouse.projects.create(ProjectModel(name="acme"))
            return await warehouse.projects.exists("acme")
        finally:
            await warehouse.stop()

    # Act
    is_created = asyncio.run(build_then_create())

    # Assert
    assert is_created


def test_the_async_postgresql_form_removes_an_empty_unassigned_project(
    postgresql_url: str,
) -> None:
    # Arrange
    first = build_warehouse(build_warehouse_dependencies(_postgresql_storage(postgresql_url)))
    first.projects.create(ProjectModel(name=""))
    first.stop()

    async def build_then_ask() -> bool:
        warehouse = build_async_warehouse(
            build_warehouse_dependencies(_postgresql_storage(postgresql_url))
        )
        try:
            return await warehouse.projects.exists("")
        finally:
            await warehouse.stop()

    # Act
    exists = asyncio.run(build_then_ask())

    # Assert
    assert not exists


@pytest.mark.parametrize("kind", [WarehouseKind.NON_VERSIONED, WarehouseKind.GIT])
def test_opening_writes_the_record_of_an_unassigned_project_whose_networks_have_none(
    tmp_path: Path, kind: WarehouseKind
) -> None:
    # Arrange
    storage = _storage(tmp_path, kind)
    first = build_warehouse(build_warehouse_dependencies(storage))
    first.projects.create(ProjectModel(name=""))
    first.networks.add(
        NetworkModel(project_name="", name="baseline", framework_name="pypsa"), "create network"
    )
    _remove_the_unassigned_project_record(storage.resolved_root_path, kind)

    # Act
    reopened = build_warehouse(build_warehouse_dependencies(storage))

    # Assert
    assert [record.key for record in reopened.projects.list_network_records("")] == [
        NetworkKey(project="", name="baseline")
    ]


def _remove_the_unassigned_project_record(root: Path, kind: WarehouseKind) -> None:
    """The layout an API-only writer left before the empty name needed a record."""
    build_project_record_path(root, "").unlink()
    if kind is WarehouseKind.GIT:
        ref = _project_gate.build_project_current_ref(encode_project_segment(""))
        _git._run_git(["update-ref", "-d", ref], cwd=root)


def test_the_run_store_opens_the_configured_jobs_database(tmp_path: Path) -> None:
    # Arrange
    storage = _storage(tmp_path, WarehouseKind.NON_VERSIONED)

    # Act
    store = build_run_store(storage)

    # Assert
    assert isinstance(store, SqliteRunStore)
    assert (tmp_path / "state" / "jobs.sqlite").is_file()


_REQUEST = RunRequest(
    method="optimize",
    input=StoredVersionInput(
        network=NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))
    ),
    target=NewVersionTarget(),
)


def _submit_through_the_sync_form(storage: StorageConfig) -> str:
    return build_run_store(storage).submit(_REQUEST).run_id


def _submit_through_the_async_form(storage: StorageConfig) -> str:
    return asyncio.run(build_async_run_store(storage).submit(_REQUEST)).run_id


@pytest.mark.parametrize(
    "submit", [_submit_through_the_sync_form, _submit_through_the_async_form], ids=["sync", "async"]
)
def test_the_postgresql_kind_keeps_its_runs_in_the_warehouse_database(
    postgresql_url: str,
    tmp_path: Path,
    read_postgresql: Callable[..., list[Any]],
    submit: Callable[[StorageConfig], str],
) -> None:
    # Arrange
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=postgresql_url),
        root_path=str(tmp_path),
    )

    # Act
    run_id = submit(storage)

    # Assert
    assert [row.run_id for row in read_postgresql(postgresql_url, _RUN_IDS)] == [run_id]
    assert not (tmp_path / "state" / "jobs.sqlite").exists()


_RUN_IDS = "SELECT run_id FROM runs"


def test_the_postgresql_kind_keeps_its_workflow_runs_and_heartbeats_in_the_warehouse_database(
    postgresql_url: str, tmp_path: Path, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=postgresql_url),
        root_path=str(tmp_path),
    )
    request = WorkflowRunRequest(code_hash="abc", values={})

    # Act
    build_workflow_run_store(storage).create("run-1", request, executor_id="executor-1")
    build_heartbeat_store(storage).record_beat("executor-1", 1.0)

    # Assert
    assert read_postgresql(postgresql_url, _WORKFLOW_RUN_IDS) == [("run-1",)]
    assert read_postgresql(postgresql_url, _BEATING_EXECUTOR_IDS) == [("executor-1",)]
    assert not (tmp_path / "state" / "jobs.sqlite").exists()


_WORKFLOW_RUN_IDS = "SELECT run_id FROM workflow_runs"

_BEATING_EXECUTOR_IDS = "SELECT executor_id FROM executor_heartbeats"


@pytest.fixture
def _restore_the_git_on_the_path() -> Iterator[None]:
    yield
    _git.configure_git(None)


@pytest.mark.usefixtures("_restore_the_git_on_the_path")
def test_a_git_path_that_names_no_git_is_refused(tmp_path: Path) -> None:
    # Arrange
    missing = tmp_path / "bundled" / "git"
    storage = StorageConfig(
        root_path=str(tmp_path / "root"), warehouse_settings=GitSettings(git_path=str(missing))
    )

    # Act
    with pytest.raises(GitNotInstalledError) as raised:
        build_warehouse(build_warehouse_dependencies(storage))

    # Assert
    assert str(missing) in str(raised.value)


def _write_stand_in_git(directory: Path, calls: Path) -> Path:
    real_git = shutil.which("git")
    assert real_git is not None
    stand_in = directory / "bundled" / "git"
    stand_in.parent.mkdir()
    # Refusing --exec-path keeps every later command on the stand-in.
    stand_in.write_text(
        "#!/bin/sh\n"
        'if [ "$1" = "--exec-path" ]; then exit 1; fi\n'
        f'echo "$1" >> "{calls}"\n'
        f'exec "{real_git}" "$@"\n',
        encoding="utf-8",
    )
    stand_in.chmod(0o755)
    return stand_in


@pytest.mark.skipif(sys.platform == "win32", reason="the stand-in git is a shell script")
@pytest.mark.usefixtures("_restore_the_git_on_the_path")
def test_the_git_warehouse_runs_the_configured_git(tmp_path: Path) -> None:
    # Arrange
    calls = tmp_path / "calls.txt"
    stand_in = _write_stand_in_git(tmp_path, calls)
    storage = StorageConfig(
        root_path=str(tmp_path / "root"), warehouse_settings=GitSettings(git_path=str(stand_in))
    )

    # Act
    warehouse = build_warehouse(build_warehouse_dependencies(storage))
    warehouse.projects.create(ProjectModel(name="acme"))

    # Assert
    assert calls.read_text(encoding="utf-8").split()


@pytest.mark.skipif(sys.platform == "win32", reason="the stand-in git is a shell script")
@pytest.mark.usefixtures("_restore_the_git_on_the_path")
def test_a_relative_git_path_runs_whatever_the_repository_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    calls = tmp_path / "calls.txt"
    _write_stand_in_git(tmp_path, calls)
    monkeypatch.chdir(tmp_path)
    storage = StorageConfig(
        root_path=str(tmp_path / "root"), warehouse_settings=GitSettings(git_path="bundled/git")
    )

    # Act
    warehouse = build_warehouse(build_warehouse_dependencies(storage))
    warehouse.projects.create(ProjectModel(name="acme"))

    # Assert
    assert calls.read_text(encoding="utf-8").split()


@pytest.mark.parametrize("kind", [WarehouseKind.NON_VERSIONED, WarehouseKind.POSTGRESQL])
def test_a_git_path_is_refused_for_a_warehouse_without_git(
    tmp_path: Path, kind: WarehouseKind
) -> None:
    # Arrange
    postgresql_settings = {"url": "postgresql+asyncpg://localhost/composer"}
    settings = {
        **(postgresql_settings if kind is WarehouseKind.POSTGRESQL else {}),
        "git_path": "/opt/git",
    }

    # Act
    with pytest.raises(ValidationError, match=r"warehouse_settings\.git_path"):
        StorageConfig.model_validate(
            {"root_path": str(tmp_path), "warehouse_kind": kind, "warehouse_settings": settings}
        )


_ADAPTERS_AND_DRIVER_ERRORS = [
    "GitJsonNetworkWarehouse",
    "GitJsonProjectWarehouse",
    "JsonNetworkWarehouse",
    "JsonProjectWarehouse",
    "GitCommandError",
    "GitNotInstalledError",
]


@pytest.mark.parametrize("name", _ADAPTERS_AND_DRIVER_ERRORS)
def test_the_package_root_publishes_no_backend(name: str) -> None:
    # Arrange
    import tz_ps_datawarehouse

    # Assert
    assert name not in tz_ps_datawarehouse.__all__
    assert not hasattr(tz_ps_datawarehouse, name)


@pytest.mark.parametrize("kind", [WarehouseKind.NON_VERSIONED, WarehouseKind.GIT])
def test_opening_keeps_an_unassigned_project_that_still_holds_a_workflow(
    tmp_path: Path, kind: WarehouseKind
) -> None:
    """The cleanup deletes the reserved project with no cascade, so the delete refuses one
    that holds a workflow. That refusal runs as the warehouse is built, so nothing above it
    can catch it: it would fail construction rather than leave the project standing."""
    # Arrange
    storage = _storage(tmp_path, kind)
    first = build_warehouse(build_warehouse_dependencies(storage))
    first.projects.create(ProjectModel(name=""))
    first.workflows.add(
        WorkflowSave(key=WorkflowKey("", "raise-gas"), code="# plan\n", title="First")
    )

    # Act
    reopened = build_warehouse(build_warehouse_dependencies(storage))

    # Assert
    assert reopened.projects.exists("")
    assert reopened.workflows.exists(WorkflowKey("", "raise-gas"))
