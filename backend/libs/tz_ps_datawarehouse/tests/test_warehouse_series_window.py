"""A read that keeps a window of the time axis, against each adapter.

Each test below runs over a short axis and over one of 513 timesteps, so a window that
keeps most of a series and one that keeps a small part of a long series both run.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, NamedTuple

import pytest
from tz_ps_datawarehouse import NetworkWarehouse, ProjectWarehouse
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    HeldSeries,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    SeriesIdentity,
    SeriesSelection,
    SeriesSupport,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

FRAMEWORK = "series_window_fw"

KEY = NetworkKey(project="acme", name="baseline")

CAPABLE = frozenset({"p_max_pu", "p_min_pu"})

GAS_MAX = SeriesIdentity("Generator", "gas", "p_max_pu")

GAS_MIN = SeriesIdentity("Generator", "gas", "p_min_pu")

WIND_MAX = SeriesIdentity("Generator", "wind", "p_max_pu")

LONG = 513
"""More values than a test can read at a glance, so a write that reorders or truncates one
shows up. A version keeps every series apart from its document, whatever its length."""

SHORT = 2
"""``gas.p_min_pu`` is this long whatever the axis, so a window that starts here leaves
that series with no row and the longer series with one."""


class _Row(NamedTuple):
    identity: SeriesIdentity
    timestep_index: int
    value: float


def _parameter_type(name: str) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=False,
        kind=AttributeKind.INPUT,
    )


class _GeneratorOnlyFramework(Framework):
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
                parameter_types=(_parameter_type("p_max_pu"), _parameter_type("p_min_pu")),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


pytestmark = pytest.mark.usefixtures("needs_series")


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_GeneratorOnlyFramework())


def _windowed_network(count: int) -> NetworkModel:
    """Each value is its own timestep index, so a row says where it came from. ``gas`` holds
    two attributes and ``wind`` one, and ``gas.p_min_pu`` is always ``SHORT`` values long."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(count)),
    )
    for name in ("gas", "wind"):
        generator = ComponentModel(name=name, component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(
            Parameter(attribute="p_max_pu", values=tuple(float(index) for index in range(count))),
            capable=CAPABLE,
        )
    network.components[0].set_parameter(
        Parameter(attribute="p_min_pu", values=tuple(float(index) for index in range(SHORT))),
        capable=CAPABLE,
    )
    return network


@pytest.fixture(params=[SHORT + 1, LONG], ids=["short", "long"])
def count(request: pytest.FixtureRequest) -> int:
    held: int = request.param
    return held


@pytest.fixture()
def warehouse(
    networks: NetworkWarehouse, projects: ProjectWarehouse, count: int
) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_windowed_network(count), "create network")
    return networks


class _Staged(NamedTuple):
    rows: list[_Row]
    series: tuple[HeldSeries, ...]


def _read_staged(warehouse: NetworkWarehouse, selection: SeriesSelection | None) -> _Staged:
    target = StoredObject(InMemoryObjectStore(), ObjectKey("staged/series.parquet"))
    index = warehouse.write_input_series(KEY, target, selection=selection)
    return _Staged(_read_rows(target), index.series)


def _read_rows(target: StoredObject) -> list[_Row]:
    import duckdb

    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=target))
        rows = connection.execute(
            "SELECT component_type, component_name, attribute, timestep_index, value "
            f"FROM read_parquet('{SERIES_URL}') ORDER BY ALL"
        ).fetchall()
    return [
        _Row(SeriesIdentity(component_type, component_name, attribute), int(index), float(value))
        for component_type, component_name, attribute, index, value in rows
    ]


def test_no_window_writes_every_timestep(warehouse: NetworkWarehouse, count: int) -> None:
    # Act
    staged = _read_staged(warehouse, None)

    # Assert: each index once for each series, so a skipped one paired with a repeat shows.
    assert len(staged.rows) == 2 * count + SHORT
    held: dict[SeriesIdentity, list[int]] = {}
    for row in staged.rows:
        held.setdefault(row.identity, []).append(row.timestep_index)
    assert held == {
        GAS_MAX: list(range(count)),
        WIND_MAX: list(range(count)),
        GAS_MIN: list(range(SHORT)),
    }


def test_a_window_writes_its_own_timesteps_at_their_own_positions(
    warehouse: NetworkWarehouse,
) -> None:
    # Arrange
    selection = SeriesSelection(component_names=frozenset({"wind"}), start=1, stop=3)

    # Act
    staged = _read_staged(warehouse, selection)

    # Assert
    assert staged.rows == [_Row(WIND_MAX, 1, 1.0), _Row(WIND_MAX, 2, 2.0)]


def test_a_window_with_no_stop_reaches_the_end_of_the_axis(
    warehouse: NetworkWarehouse, count: int
) -> None:
    # Arrange
    selection = SeriesSelection(component_names=frozenset({"wind"}), start=count - 2)

    # Act
    staged = _read_staged(warehouse, selection)

    # Assert
    assert staged.rows == [
        _Row(WIND_MAX, count - 2, float(count - 2)),
        _Row(WIND_MAX, count - 1, float(count - 1)),
    ]


def test_a_window_past_a_series_writes_no_row_but_still_names_it(
    warehouse: NetworkWarehouse, count: int
) -> None:
    # Arrange
    selection = SeriesSelection(component_names=frozenset({"gas"}), start=SHORT, stop=SHORT + 1)

    # Act
    staged = _read_staged(warehouse, selection)

    # Assert
    assert staged.rows == [_Row(GAS_MAX, SHORT, float(SHORT))]
    assert staged.series == (
        HeldSeries(GAS_MAX, count),
        HeldSeries(GAS_MIN, SHORT),
    )


def test_a_window_past_the_whole_axis_writes_no_row(
    warehouse: NetworkWarehouse, count: int
) -> None:
    # Arrange
    selection = SeriesSelection(start=count, stop=count + 10)

    # Act
    staged = _read_staged(warehouse, selection)

    # Assert
    assert staged.rows == []
    assert {held.identity for held in staged.series} == {GAS_MAX, GAS_MIN, WIND_MAX}


def test_the_answer_names_every_series_the_selection_keeps_with_its_own_length(
    warehouse: NetworkWarehouse, count: int
) -> None:
    # Act
    staged = _read_staged(warehouse, SeriesSelection(start=1, stop=2))

    # Assert
    assert staged.series == (
        HeldSeries(GAS_MAX, count),
        HeldSeries(GAS_MIN, SHORT),
        HeldSeries(WIND_MAX, count),
    )


def test_a_window_past_every_array_subscript_writes_no_row(warehouse: NetworkWarehouse) -> None:
    """A PostgreSQL array subscript is a signed 32-bit integer, and a bound above that one
    fails the statement rather than answering an empty array."""
    # Arrange
    selection = SeriesSelection(start=2**31, stop=2**31 + 10)

    # Act
    staged = _read_staged(warehouse, selection)

    # Assert
    assert staged.rows == []
    assert {held.identity for held in staged.series} == {GAS_MAX, GAS_MIN, WIND_MAX}


def test_a_window_with_no_stop_past_every_array_subscript_writes_no_row(
    warehouse: NetworkWarehouse,
) -> None:
    # Act
    staged = _read_staged(warehouse, SeriesSelection(start=2**31))

    # Assert
    assert staged.rows == []


def test_a_window_of_a_series_the_document_holds_keeps_its_own_timesteps(tmp_path: Path) -> None:
    """A store written under an inline limit keeps a short series in the document, and that
    series reaches the staged parquet through Python rather than through a file."""
    # Arrange
    networks = JsonNetworkWarehouse(tmp_path, max_inline_length=LONG)
    JsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    networks.add(_windowed_network(SHORT + 1), "create network")

    # Act
    staged = _read_staged(
        networks, SeriesSelection(component_names=frozenset({"wind"}), start=1, stop=3)
    )

    # Assert
    assert staged.rows == [_Row(WIND_MAX, 1, 1.0), _Row(WIND_MAX, 2, 2.0)]
