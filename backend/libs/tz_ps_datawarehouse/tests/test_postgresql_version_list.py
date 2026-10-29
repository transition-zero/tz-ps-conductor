"""A list of versions reads from PostgreSQL only the columns a ``VersionInfo`` holds."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import event
from sqlalchemy.engine import Engine
from tz_ps_datawarehouse import StorageConfig, Warehouse, WarehouseKind, build_warehouse
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel

KEY = NetworkKey(project="acme", name="baseline")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def warehouse(postgresql_url: str, tmp_path: Path) -> Iterator[Warehouse]:
    built = build_warehouse(
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_url=postgresql_url,
            root_path=str(tmp_path),
        )
    )
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
        built.networks.add(network, "create network")
        yield built
    finally:
        built.stop()


@pytest.fixture()
def answered_columns() -> Iterator[set[str]]:
    """The name of every column that a statement answered."""
    columns: set[str] = set()

    def record(connection: Any, cursor: Any, statement: str, *args: Any) -> None:
        columns.update(column[0] for column in cursor.description or ())

    event.listen(Engine, "after_cursor_execute", record)
    try:
        yield columns
    finally:
        event.remove(Engine, "after_cursor_execute", record)


def test_a_list_of_versions_reads_no_timesteps_and_no_ancestors(
    warehouse: Warehouse, answered_columns: set[str]
) -> None:
    # Arrange
    answered_columns.clear()

    # Act
    versions = warehouse.networks.list_versions(KEY)

    # Assert
    assert [version.version_number for version in versions] == [1]
    assert "version_number" in answered_columns
    assert not answered_columns & {"timesteps", "ancestors"}
