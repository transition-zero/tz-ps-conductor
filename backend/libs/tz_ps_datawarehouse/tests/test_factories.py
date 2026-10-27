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
    build_async_run_store,
    build_async_warehouse,
    build_run_store,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_datawarehouse.errors import GitNotInstalledError
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel


def _storage(root: Path, kind: WarehouseKind) -> StorageConfig:
    return StorageConfig(root_path=str(root), warehouse_kind=kind)


def test_the_git_kind_builds_the_git_backed_pair(tmp_path: Path) -> None:
    # Arrange
    storage = _storage(tmp_path, WarehouseKind.GIT)

    # Act
    warehouse = build_warehouse(storage)

    # Assert
    assert isinstance(warehouse.networks, GitJsonNetworkWarehouse)
    assert isinstance(warehouse.projects, GitJsonProjectWarehouse)


def test_the_non_versioned_kind_builds_the_json_backed_pair(tmp_path: Path) -> None:
    # Arrange
    storage = _storage(tmp_path, WarehouseKind.NON_VERSIONED)

    # Act
    warehouse = build_warehouse(storage)

    # Assert
    assert isinstance(warehouse.networks, JsonNetworkWarehouse)
    assert isinstance(warehouse.projects, JsonProjectWarehouse)


@pytest.mark.parametrize("kind", [WarehouseKind.GIT, WarehouseKind.NON_VERSIONED])
def test_the_pair_shares_one_root(tmp_path: Path, kind: WarehouseKind) -> None:
    """add() checks the project exists before writing the network, so filing a
    network under a project the project warehouse just created only succeeds if
    the network warehouse is rooted at the same place; split roots would raise
    ProjectNotFoundError instead."""
    # Arrange
    warehouse = build_warehouse(_storage(tmp_path, kind))
    warehouse.projects.create(ProjectModel(name="acme"))

    # Act
    warehouse.networks.add(
        NetworkModel(project_name="acme", name="baseline", framework_name="acme-fw"), "v1"
    )

    # Assert
    assert warehouse.networks.exists(NetworkKey(project="acme", name="baseline"))


def _postgresql_storage(url: str) -> StorageConfig:
    return StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=url)


def test_the_postgresql_kind_builds_a_warehouse_on_its_database(postgresql_url: str) -> None:
    # Arrange
    first = build_warehouse(_postgresql_storage(postgresql_url))
    first.projects.create(ProjectModel(name="acme"))
    first.networks.add(
        NetworkModel(project_name="acme", name="baseline", framework_name="acme-fw"), "v1"
    )
    first.stop()

    # Act
    second = build_warehouse(_postgresql_storage(postgresql_url))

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


_OTHER_CONNECTIONS = (
    "SELECT count(*) FROM pg_stat_activity "
    "WHERE datname = current_database() AND pid <> pg_backend_pid()"
)


def test_stopping_a_postgresql_warehouse_closes_its_connections(postgresql_url: str) -> None:
    # Arrange
    warehouse = build_warehouse(_postgresql_storage(postgresql_url))
    warehouse.projects.create(ProjectModel(name="acme"))
    held = asyncio.run(_count_other_connections(postgresql_url))

    # Act
    warehouse.stop()

    # Assert
    assert held > 0
    assert asyncio.run(_count_other_connections(postgresql_url)) == 0


def test_stopping_the_async_postgresql_form_closes_its_connections(postgresql_url: str) -> None:
    # Arrange
    warehouse = build_async_warehouse(_postgresql_storage(postgresql_url))

    async def create_then_count() -> int:
        await warehouse.projects.create(ProjectModel(name="acme"))
        return await _count_other_connections(postgresql_url)

    async def stop_then_count() -> int:
        await warehouse.stop()
        return await _count_other_connections(postgresql_url)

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
        warehouse = build_async_warehouse(_postgresql_storage(postgresql_url))
        try:
            await warehouse.projects.create(ProjectModel(name="acme"))
            return await warehouse.projects.exists("acme")
        finally:
            await warehouse.stop()

    # Act
    is_created = asyncio.run(build_then_create())

    # Assert
    assert is_created


def test_the_run_store_opens_the_configured_jobs_database(tmp_path: Path) -> None:
    # Arrange
    storage = _storage(tmp_path, WarehouseKind.NON_VERSIONED)

    # Act
    store = build_run_store(storage)

    # Assert
    assert isinstance(store, SqliteRunStore)
    assert (tmp_path / "state" / "jobs.sqlite").is_file()


def _submit_through_the_sync_form(storage: StorageConfig) -> str:
    return build_run_store(storage).submit(RunRequest()).run_id


def _submit_through_the_async_form(storage: StorageConfig) -> str:
    return asyncio.run(build_async_run_store(storage).submit(RunRequest())).run_id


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
        warehouse_url=postgresql_url,
        root_path=str(tmp_path),
    )

    # Act
    run_id = submit(storage)

    # Assert
    assert [row.run_id for row in read_postgresql(postgresql_url, _RUN_IDS)] == [run_id]
    assert not (tmp_path / "state" / "jobs.sqlite").exists()


_RUN_IDS = "SELECT run_id FROM runs"


@pytest.fixture
def _restore_the_git_on_the_path() -> Iterator[None]:
    yield
    _git.configure_git(None)


@pytest.mark.usefixtures("_restore_the_git_on_the_path")
def test_a_git_path_that_names_no_git_is_refused(tmp_path: Path) -> None:
    # Arrange
    missing = tmp_path / "bundled" / "git"
    storage = StorageConfig(root_path=str(tmp_path / "root"), git_path=str(missing))

    # Act
    with pytest.raises(GitNotInstalledError) as raised:
        build_warehouse(storage)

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
    storage = StorageConfig(root_path=str(tmp_path / "root"), git_path=str(stand_in))

    # Act
    warehouse = build_warehouse(storage)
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
    storage = StorageConfig(root_path=str(tmp_path / "root"), git_path="bundled/git")

    # Act
    warehouse = build_warehouse(storage)
    warehouse.projects.create(ProjectModel(name="acme"))

    # Assert
    assert calls.read_text(encoding="utf-8").split()


@pytest.mark.parametrize("kind", [WarehouseKind.NON_VERSIONED, WarehouseKind.POSTGRESQL])
def test_a_git_path_is_refused_for_a_warehouse_without_git(
    tmp_path: Path, kind: WarehouseKind
) -> None:
    # Arrange
    url = "postgresql+asyncpg://localhost/composer" if kind is WarehouseKind.POSTGRESQL else None

    # Act
    with pytest.raises(ValidationError, match="git_path"):
        StorageConfig(
            root_path=str(tmp_path), warehouse_kind=kind, warehouse_url=url, git_path="/opt/git"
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
