"""Series as value rows (design sections 4.2 and 6), counted in the database itself."""

from __future__ import annotations

import math
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    StorageConfig,
    TimestepsChange,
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
    Parameter,
    ParameterType,
    ProjectModel,
    SeriesIdentity,
    SeriesSupport,
    ValueType,
)

FRAMEWORK = "series_rows_fw"
KEY = NetworkKey(project="acme", name="baseline")
GAS = ComponentKey(name="gas", component_type="Generator")
WIND = ComponentKey(name="wind", component_type="Generator")
CAPABLE = frozenset({"p", "p_max_pu"})
LINEAGE_TABLES = ("version", "component", "component_removal", "value", "value_removal")


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=is_output,
    )


class _SeriesFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="Generator",
                framework_name=FRAMEWORK,
                url_token="generators",
                parameter_types=(
                    _parameter_type("p", is_output=True),
                    _parameter_type("p_max_pu", is_output=False),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_SeriesFramework())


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
        yield built
    finally:
        built.stop()


def _network(gas: tuple[float, ...] = (0.5, -1.0, 2.0)) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=("t0", "t1", "t2"),
    )
    for key, values in ((GAS, gas), (WIND, (0.1, 0.2, 0.3))):
        generator = ComponentModel(name=key.name, component_type=key.component_type)
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p_max_pu", values=values), capable=CAPABLE)
    return network


def _solved_network() -> NetworkModel:
    """The status goes on last: adding a component clears the results."""
    network = _network()
    held = network.find_component(GAS)
    assert held is not None
    held.set_parameter(Parameter(attribute="p", values=(1.0, 2.0, 3.0)), capable=CAPABLE)
    network.status = NetworkStatus.SUCCEEDED
    return network


def _series_of(warehouse: Warehouse, key: ComponentKey, attribute: str) -> Any:
    held = warehouse.networks.get_version(KEY).network.find_component(key)
    assert held is not None
    return {each.attribute: each.values for each in held.parameters}.get(attribute)


def _count_rows(read_postgresql: Callable[..., list[Any]], url: str) -> dict[str, int]:
    return {
        table: read_postgresql(url, f"SELECT count(*) FROM {table}")[0][0]
        for table in LINEAGE_TABLES
    }


def _count_written(
    read_postgresql: Callable[..., list[Any]], url: str, save: Callable[[], Any]
) -> dict[str, int]:
    before = _count_rows(read_postgresql, url)
    save()
    after = _count_rows(read_postgresql, url)
    return {table: after[table] - before[table] for table in LINEAGE_TABLES}


class TestASeriesRowSummarisesItsNumbers:
    def test_it_holds_the_sum_the_lowest_and_the_highest(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Act
        warehouse.networks.add(_network(), "create network")

        # Assert
        rows = read_postgresql(
            postgresql_url,
            "SELECT total, minimum, maximum FROM value WHERE component_name = 'gas'",
        )
        assert [tuple(row) for row in rows] == [(1.5, -1.0, 2.0)]

    def test_a_scalar_row_holds_none_of_them(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        network = _network()
        held = network.find_component(GAS)
        assert held is not None
        held.p_nom = 100.0

        # Act
        warehouse.networks.add(network, "create network")

        # Assert
        rows = read_postgresql(
            postgresql_url, "SELECT total, minimum, maximum FROM value WHERE attribute = 'p_nom'"
        )
        assert [tuple(row) for row in rows] == [(None, None, None)]


class TestAVersionWritesOnlyWhatChanged:
    def test_an_unedited_copy_of_a_version_holding_output_series_writes_one_version_row(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        warehouse.networks.add(_solved_network(), "create network")

        # Act
        written = _count_written(
            read_postgresql,
            postgresql_url,
            lambda: warehouse.networks.update(KEY, _solved_network(), "copy"),
        )

        # Assert
        assert (written["version"], written["value"], written["value_removal"]) == (1, 0, 0)
        assert _series_of(warehouse, GAS, "p") == (1.0, 2.0, 3.0)

    def test_a_series_holding_a_nan_is_not_written_again(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        warehouse.networks.add(_network((math.nan, 1.0, 2.0)), "create network")
        copy = warehouse.networks.get_version(KEY).network

        # Act
        written = _count_written(
            read_postgresql, postgresql_url, lambda: warehouse.networks.update(KEY, copy, "copy")
        )

        # Assert
        assert (written["value"], written["value_removal"]) == (0, 0)


def _slice(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, TimestepsChange((0, 2)), "slice timesteps")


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


@pytest.mark.parametrize("save", [_slice])
def test_every_keyframe_is_the_lineage_read_after_each_series_save(
    warehouse: Warehouse,
    postgresql_url: str,
    read_postgresql: Callable[..., list[Any]],
    save: Callable[[Warehouse], None],
) -> None:
    # Arrange
    warehouse.networks.add(_network(), "create network")

    # Act
    save(warehouse)

    # Assert
    for table in ("component", "value"):
        lineage = read_postgresql(postgresql_url, _KEYFRAME_LINEAGE_ROWS.format(table=table))
        listed = read_postgresql(postgresql_url, _KEYFRAME_ROWS.format(table=table))
        assert {tuple(row) for row in listed} == {tuple(row) for row in lineage}


class TestASliceCutsEachInputSeries:
    @pytest.fixture()
    def sliced(self, warehouse: Warehouse) -> Warehouse:
        warehouse.networks.add(_solved_network(), "create network")
        warehouse.networks.update(KEY, TimestepsChange((0, 2)), "slice timesteps")
        return warehouse

    def test_each_input_keeps_the_numbers_at_the_kept_timesteps(self, sliced: Warehouse) -> None:
        # Act
        read = sliced.networks.get_version(KEY).network

        # Assert
        assert read.timesteps == ("t0", "t2")
        assert [_series_of(sliced, key, "p_max_pu") for key in (GAS, WIND)] == [
            (0.5, 2.0),
            (0.1, 0.3),
        ]

    def test_the_outputs_are_dropped(
        self, sliced: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        """Counted in the rows, because a model read as never run drops its outputs itself."""
        # Act
        outputs = read_postgresql(
            postgresql_url, _LIVE_ROWS.format(table="value") + "AND is_output"
        )

        # Assert
        assert sliced.networks.get_record(KEY).version.status is NetworkStatus.NOT_RUN
        assert outputs == []

    def test_each_cut_series_is_summarised_again(
        self, sliced: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Act
        rows = read_postgresql(
            postgresql_url,
            "SELECT total, minimum, maximum FROM value WHERE component_name = 'gas' "
            "AND attribute = 'p_max_pu' AND added_in = 2",
        )

        # Assert
        assert [tuple(row) for row in rows] == [(2.5, 0.5, 2.0)]


def test_the_index_lists_each_input_series_with_its_length(warehouse: Warehouse) -> None:
    # Arrange
    warehouse.networks.add(_solved_network(), "create network")

    # Act
    index = warehouse.networks.get_series_index(KEY)

    # Assert
    assert sorted(index.series) == [
        (SeriesIdentity("Generator", "gas", "p_max_pu"), 3),
        (SeriesIdentity("Generator", "wind", "p_max_pu"), 3),
    ]


def _save_no_content(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, None, "invalid", status=NetworkStatus.INVALID)


def _list_the_input_series(warehouse: Warehouse) -> None:
    warehouse.networks.get_series_index(KEY)


@pytest.mark.parametrize("save", [_slice, _save_no_content, _list_the_input_series])
def test_no_number_becomes_a_python_object(
    warehouse: Warehouse, answered_numbers: list[str], save: Callable[[Warehouse], None]
) -> None:
    # Arrange
    warehouse.networks.add(_solved_network(), "create network")
    answered_numbers.clear()

    # Act
    save(warehouse)

    # Assert
    assert answered_numbers == []


def test_the_listener_sees_a_read_that_answers_numbers(
    warehouse: Warehouse, answered_numbers: list[str]
) -> None:
    """Guards the test above, which a listener that never fired would also pass."""
    # Arrange
    warehouse.networks.add(_solved_network(), "create network")

    # Act
    warehouse.networks.get_version(KEY)

    # Assert
    assert answered_numbers != []
