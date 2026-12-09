"""A save sends the component and value rows it adds in one ``COPY`` for each table, not in one
``INSERT`` for each row, which costs the server a statement for each row."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, event
from tz_ps_datawarehouse import StorageConfig, Warehouse, WarehouseKind, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, ProjectModel
from tz_ps_testing.warehouses import build_warehouse_dependencies

KEY = NetworkKey(project="acme", name="baseline")
GENERATOR_COUNT = 20
ROW_TABLES = ("component", "value")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def warehouse(postgresql_url: str) -> Iterator[Warehouse]:
    built = build_warehouse(
        build_warehouse_dependencies(
            StorageConfig(
                warehouse_kind=WarehouseKind.POSTGRESQL,
                warehouse_settings=PostgresqlSettings(url=postgresql_url),
            )
        )
    )
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        yield built
    finally:
        built.stop()


@pytest.fixture()
def row_inserts() -> Iterator[list[str]]:
    """Each statement SQLAlchemy sends that inserts rows into ``component`` or ``value``."""
    sent: list[str] = []

    def record(_: Any, __: Any, statement: str, *___: Any) -> None:
        if any(statement.startswith(f"INSERT INTO {table} ") for table in ROW_TABLES):
            sent.append(statement)

    event.listen(Engine, "before_cursor_execute", record)
    try:
        yield sent
    finally:
        event.remove(Engine, "before_cursor_execute", record)


def _build_network() -> NetworkModel:
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    for index in range(GENERATOR_COUNT):
        body = {"name": f"gen_{index}", "component_type": "Generator", "carrier": "gas"}
        network.add_or_replace(ComponentModel.model_validate({**body, "p_nom": float(index)}))
    return network


def test_a_save_sends_its_component_and_value_rows_without_an_insert(
    warehouse: Warehouse, row_inserts: list[str]
) -> None:
    # Arrange
    network = _build_network()

    # Act
    warehouse.networks.add(network, "create network")

    # Assert
    assert row_inserts == []
    assert warehouse.networks.get_version(KEY).network.components == network.components
