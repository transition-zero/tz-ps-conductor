from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_run_store, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
    GitJSONNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_project_warehouse import (
    GitJSONProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel


def _storage(root: Path, kind: WarehouseKind) -> StorageConfig:
    return StorageConfig(root_path=str(root), warehouse_kind=kind)


def test_the_git_kind_builds_the_git_backed_pair(tmp_path: Path) -> None:
    # Arrange
    storage = _storage(tmp_path, WarehouseKind.GIT)

    # Act
    warehouse = build_warehouse(storage)

    # Assert
    assert isinstance(warehouse.networks, GitJSONNetworkWarehouse)
    assert isinstance(warehouse.projects, GitJSONProjectWarehouse)


def test_the_non_versioned_kind_builds_the_json_backed_pair(tmp_path: Path) -> None:
    # Arrange
    storage = _storage(tmp_path, WarehouseKind.NON_VERSIONED)

    # Act
    warehouse = build_warehouse(storage)

    # Assert
    assert isinstance(warehouse.networks, JsonNetworkWarehouse)
    assert isinstance(warehouse.projects, JsonProjectWarehouse)


@pytest.mark.parametrize("kind", list(WarehouseKind))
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


def test_the_run_store_opens_the_configured_jobs_database(tmp_path: Path) -> None:
    # Arrange
    storage = _storage(tmp_path, WarehouseKind.NON_VERSIONED)

    # Act
    store = build_run_store(storage)

    # Assert
    assert isinstance(store, SqliteRunStore)
    assert (tmp_path / "state" / "jobs.sqlite").is_file()


_ADAPTERS_AND_DRIVER_ERRORS = [
    "GitJSONNetworkWarehouse",
    "GitJSONProjectWarehouse",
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
