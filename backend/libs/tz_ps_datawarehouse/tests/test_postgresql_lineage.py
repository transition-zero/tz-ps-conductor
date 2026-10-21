"""The lineage tests of design section 12, against a real PostgreSQL server: what each
version reads back, and the rows each save writes, counted in the database itself."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    StorageConfig,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ParameterType,
    ProjectModel,
    SeriesSupport,
    ValueType,
)

FRAMEWORK = "lineage_fw"
KEY = NetworkKey(project="acme", name="baseline")
GAS = ComponentKey(name="gas", component_type="Generator")
WIND = ComponentKey(name="wind", component_type="Generator")
OUTPUT = "p_nom_opt"


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.NONE,
        display_name=name,
        is_output_field=is_output,
    )


class _LineageFramework(Framework):
    """A generator with one input and one output, and a load with neither."""

    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        generator = ComponentType(
            name="Generator",
            framework_name=FRAMEWORK,
            url_token="generators",
            parameter_types=(
                _parameter_type("p_nom", is_output=False),
                _parameter_type(OUTPUT, is_output=True),
            ),
        )
        load = ComponentType(
            name="Load", framework_name=FRAMEWORK, url_token="loads", parameter_types=()
        )
        return (generator, load)

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_LineageFramework())


@pytest.fixture()
def warehouse(postgresql_url: str) -> Iterator[Warehouse]:
    built = build_warehouse(
        StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=postgresql_url)
    )
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        yield built
    finally:
        built.stop()


def _network(
    *, gas_p_nom: float = 100.0, has_city: bool = True, name: str = KEY.name
) -> NetworkModel:
    network = NetworkModel(project_name=KEY.project, name=name, framework_name=FRAMEWORK)
    bodies = [
        {"name": "gas", "component_type": "Generator", "p_nom": gas_p_nom, "carrier": "gas"},
        {"name": "wind", "component_type": "Generator", "p_nom": 50.0},
    ]
    if has_city:
        bodies.append({"name": "city", "component_type": "Load", "p_set": 10.0})
    for body in bodies:
        network.add_or_replace(ComponentModel.model_validate(body))
    return network


def _solved(network: NetworkModel) -> NetworkModel:
    """The status and the outputs go on last: adding a component clears the results."""
    for key, optimum in ((GAS, 150.0), (WIND, 60.0)):
        held = network.find_component(key)
        assert held is not None
        setattr(held, OUTPUT, optimum)
    network.status = NetworkStatus.SUCCEEDED
    return network


def _run_sql(url: str, statement: str, parameters: dict[str, Any] | None = None) -> list[Any]:
    async def run() -> list[Any]:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                return list((await connection.execute(text(statement), parameters or {})).all())
        finally:
            await engine.dispose()

    return asyncio.run(run())


def _save_nothing_more(warehouse: Warehouse) -> None:
    return None


_LIVE_ROWS = """
SELECT x.row_id FROM {table} x
JOIN network n ON n.network_id = x.network_id
JOIN version v ON v.network_id = n.network_id AND v.version_number = n.current_version_number
WHERE x.added_in = ANY(v.ancestors)
  AND NOT EXISTS (
    SELECT 1 FROM {table}_removal r WHERE r.row_id = x.row_id AND r.removed_in = ANY(v.ancestors)
  )
"""

_KEYFRAME_ROWS = """
SELECT s.snapshot_id, k.row_id FROM snapshot s JOIN snapshot_{table} k USING (snapshot_id)
"""

_KEYFRAME_LINEAGE_ROWS = """
SELECT s.snapshot_id, x.row_id FROM snapshot s
JOIN version v ON v.network_id = s.network_id AND v.version_number = s.version_number
JOIN {table} x ON x.network_id = s.network_id
WHERE x.added_in = ANY(v.ancestors)
  AND NOT EXISTS (
    SELECT 1 FROM {table}_removal r WHERE r.row_id = x.row_id AND r.removed_in = ANY(v.ancestors)
  )
"""


def _read_rows(url: str, statement: str, table: str) -> set[tuple[int, ...]]:
    return {tuple(row) for row in _run_sql(url, statement.format(table=table))}


def _read_row_ids(url: str, statement: str, table: str) -> set[int]:
    return {row[0] for row in _run_sql(url, statement.format(table=table))}


@pytest.mark.parametrize(
    "save",
    [_save_nothing_more],
)
def test_every_keyframe_is_the_lineage_read_of_its_version(
    warehouse: Warehouse, postgresql_url: str, save: Callable[[Warehouse], None]
) -> None:
    # Arrange
    warehouse.networks.add(_solved(_network()), "create network")

    # Act
    save(warehouse)

    # Assert
    for table in ("component", "value"):
        lineage = _read_rows(postgresql_url, _KEYFRAME_LINEAGE_ROWS, table)
        assert _read_rows(postgresql_url, _KEYFRAME_ROWS, table) == lineage


def test_the_first_keyframe_lists_every_live_row_of_the_first_version(
    warehouse: Warehouse, postgresql_url: str
) -> None:
    # Act
    warehouse.networks.add(_solved(_network()), "create network")

    # Assert
    for table in ("component", "value"):
        live = _read_row_ids(postgresql_url, _LIVE_ROWS, table)
        keyframe = {row_id for _, row_id in _read_rows(postgresql_url, _KEYFRAME_ROWS, table)}
        assert keyframe == live != set()


def test_a_record_counts_each_typed_component_its_version_holds(warehouse: Warehouse) -> None:
    # Arrange
    network = _network()
    network.add_or_replace(ComponentModel(name="untyped", component_type=""))

    # Act
    warehouse.networks.add(network, "create network")

    # Assert
    counts = {"Generator": 2, "Load": 1}
    assert warehouse.networks.get_record(KEY).component_counts == counts
    assert [each.component_counts for each in warehouse.networks.list_records()] == [counts]
