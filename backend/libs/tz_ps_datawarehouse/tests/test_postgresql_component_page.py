"""A page of components reads its own rows from PostgreSQL, not every row of the network."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import StorageConfig, Warehouse, WarehouseKind, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import (
    ColumnSelection,
    ComponentModel,
    ComponentSelection,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    TypeColumns,
    ValueKind,
)
from tz_ps_testing.warehouses import build_warehouse_dependencies

KEY = NetworkKey(project="acme", name="baseline")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def warehouse(postgresql_url: str, tmp_path: Path) -> Iterator[Warehouse]:
    built = build_warehouse(
        build_warehouse_dependencies(
            StorageConfig(
                warehouse_kind=WarehouseKind.POSTGRESQL,
                warehouse_settings=PostgresqlSettings(url=postgresql_url),
                root_path=str(tmp_path),
            )
        )
    )
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        built.networks.add(_network(), "create network")
        yield built
    finally:
        built.stop()


def _network() -> NetworkModel:
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    for component_type, name in (
        ("Bus", "zone_1"),
        ("Bus", "zone_2"),
        ("Generator", "gas"),
        ("Generator", "solar"),
        ("Generator", "wind"),
    ):
        component = ComponentModel(name=name, component_type=component_type)
        network.add_or_replace(component)
        component.set_parameter(
            Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=(1.0,)),
            check_capability=False,
        )
    return network


def test_a_page_fetches_no_row_of_another_type_and_no_value_of_a_component_off_it(
    warehouse: Warehouse, fetched_rows: list[dict[str, Any]]
) -> None:
    # Arrange
    fetched_rows.clear()

    # Act
    page = warehouse.networks.get_document(
        KEY, components=ComponentSelection("Generator", limit=1, offset=1)
    )

    # Assert
    assert [component["name"] for component in page.document["components"]] == ["solar"]
    assert {row["component_type"] for row in fetched_rows} == {"Generator"}
    assert {row["component_name"] for row in fetched_rows if "component_name" in row} == {"solar"}


def test_the_listener_sees_the_rows_of_a_whole_read(
    warehouse: Warehouse, fetched_rows: list[dict[str, Any]]
) -> None:
    """Guards the test above, which a listener that never fired would also pass."""
    # Arrange
    fetched_rows.clear()

    # Act
    warehouse.networks.get_document(KEY)

    # Assert
    assert {row["component_type"] for row in fetched_rows} == {"Bus", "Generator"}


def test_a_column_read_fetches_no_value_of_an_attribute_it_does_not_select(
    warehouse: Warehouse, fetched_rows: list[dict[str, Any]]
) -> None:
    # Arrange
    network = warehouse.networks.get_version(KEY).network
    for name in ("zone_1", "zone_2"):
        body: dict[str, Any] = {"name": name, "component_type": "Bus", "x": 5.0, "v_nom": 380.0}
        network.add_or_replace(ComponentModel(**body))
    warehouse.networks.update(KEY, network, "add coordinates")
    fetched_rows.clear()

    # Act
    read = warehouse.networks.get_document(
        KEY, components=ColumnSelection((TypeColumns("Bus", frozenset({"x"})),))
    )

    # Assert
    assert [component.get("x") for component in read.document["components"]] == [5.0, 5.0]
    assert {row["component_type"] for row in fetched_rows} == {"Bus"}
    assert {
        attribute for row in fetched_rows for attribute in _list_attributes(row.get("attribute"))
    } == {"x"}


def _list_attributes(held: object) -> list[object]:
    """A scalar row holds its component's attributes as one array."""
    if held is None:
        return []
    return list(held) if isinstance(held, list) else [held]
