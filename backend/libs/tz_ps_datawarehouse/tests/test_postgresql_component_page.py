"""A page of components reads its own rows from PostgreSQL, not every row of the network."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import event
from sqlalchemy.engine import Engine
from tz_ps_datawarehouse import StorageConfig, Warehouse, WarehouseKind, build_warehouse
from tz_ps_models import (
    ComponentModel,
    ComponentSelection,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    ValueKind,
)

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
        built.networks.add(_network(), "create network")
        yield built
    finally:
        built.stop()


@pytest.fixture()
def fetched_rows() -> Iterator[list[dict[str, Any]]]:
    """Every row fetched whose statement answered a ``component_type`` column."""
    rows: list[dict[str, Any]] = []

    def record(connection: Any, cursor: Any, statement: str, *args: Any) -> None:
        columns = [column[0] for column in cursor.description or ()]
        if "component_type" in columns:
            # asyncpg's adapted cursor holds every fetched row in `_rows` until it is read.
            rows.extend(dict(zip(columns, fetched, strict=True)) for fetched in cursor._rows)

    event.listen(Engine, "after_cursor_execute", record)
    try:
        yield rows
    finally:
        event.remove(Engine, "after_cursor_execute", record)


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
