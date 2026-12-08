from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import NetworkWarehouse, StorageConfig, WarehouseKind, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import NetworkKey, NetworkModel, NetworkStatus, ProjectModel
from tz_ps_testing.warehouses import build_warehouse_dependencies

KEY = NetworkKey(project="acme", name="baseline")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def networks(postgresql_url: str, tmp_path: Path) -> Iterator[NetworkWarehouse]:
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=postgresql_url),
        root_path=str(tmp_path),
    )
    warehouse = build_warehouse(build_warehouse_dependencies(storage))
    warehouse.projects.create(ProjectModel(name=KEY.project))
    warehouse.networks.add(
        NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa"),
        "create network",
    )
    yield warehouse.networks
    warehouse.stop()


def test_a_deleted_version_leaves_no_answer_row_behind(
    networks: NetworkWarehouse,
    postgresql_url: str,
    read_postgresql: Callable[..., list[Any]],
) -> None:
    # Arrange
    root = networks.get_record(KEY).version.version_id
    networks.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=root)
    branch = networks.get_record(KEY).version.version_id
    networks.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=root)
    networks.write_query_answers(KEY, {"abc": "1"}, version_id=branch)
    kept = networks.get_record(KEY).version.version_id
    networks.write_query_answers(KEY, {"abc": "2"}, version_id=kept)

    # Act
    networks.delete_version(KEY, branch)

    # Assert
    rows = read_postgresql(postgresql_url, "SELECT answer FROM version_query_answer")
    assert [row.answer for row in rows] == ["2"]
