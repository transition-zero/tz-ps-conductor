"""The searches of design section 9, across networks, branches and versions, against a
real PostgreSQL server, and the refusal every other backend answers with."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    SearchNotSupportedError,
    SolveResult,
    StorageConfig,
    VersionNotFoundError,
    Warehouse,
    WarehouseKind,
    build_async_warehouse,
    build_warehouse,
)
from tz_ps_models import (
    Comparison,
    ComponentKey,
    ComponentModel,
    ComponentType,
    Edge,
    EdgeQuery,
    Framework,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ParameterType,
    ProjectModel,
    RunAttempt,
    SeriesCondition,
    SeriesMeasure,
    SeriesSupport,
    TimeSpan,
    ValueCondition,
    ValueType,
    VersionId,
    VersionMatch,
    VersionQuery,
)

FRAMEWORK = "search_fw"
OTHER_FRAMEWORK = "other_fw"
ACME = "acme"
ZENITH = "zenith"
BASELINE = NetworkKey(project=ACME, name="baseline")
OTHER = NetworkKey(project=ACME, name="other")
ELSEWHERE = NetworkKey(project=ZENITH, name="elsewhere")
NORTH, SOUTH, EAST = "north", "south", "east"
YEAR_2030 = ("2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T02:00")
YEAR_2040 = ("2040-01-01T00:00", "2040-01-01T01:00", "2040-01-01T02:00")
OUTPUT = "p_nom_opt"


def _parameter_type(name: str, *, is_output: bool, support: SeriesSupport) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=support,
        display_name=name,
        is_output_field=is_output,
    )


class _SearchFramework(Framework):
    """Buses, lines between them, a generator with one output and a load with a series."""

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
                _parameter_type("p_nom", is_output=False, support=SeriesSupport.NONE),
                _parameter_type(OUTPUT, is_output=True, support=SeriesSupport.NONE),
            ),
        )
        load = ComponentType(
            name="Load",
            framework_name=FRAMEWORK,
            url_token="loads",
            parameter_types=(
                _parameter_type("p_set", is_output=False, support=SeriesSupport.OPTIONAL),
            ),
        )
        bus = ComponentType(name="Bus", framework_name=FRAMEWORK, url_token="buses")
        line = ComponentType(name="Line", framework_name=FRAMEWORK, url_token="lines")
        return (generator, load, bus, line)

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_SearchFramework())


@pytest.fixture()
def warehouse(postgresql_url: str) -> Iterator[Warehouse]:
    built = build_warehouse(
        StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=postgresql_url)
    )
    try:
        for project in (ACME, ZENITH):
            built.projects.create(ProjectModel(name=project))
        yield built
    finally:
        built.stop()


@dataclass(frozen=True)
class _Content:
    """What one version of a test network holds."""

    gas_p_nom: float = 100.0
    gas_carrier: str = "gas"
    gas_optimum: float | None = None
    """Set, the version is a solved one holding this output."""
    city_p_set: tuple[float, ...] = (1.0, 10.0, 2.0)
    buses: tuple[str, ...] = (NORTH, SOUTH)
    lines: tuple[tuple[str, str, str], ...] = (("north-south", NORTH, SOUTH),)
    unmapped_carrier: str | None = None
    """Set, a coal generator holds this carrier in its ``unmapped``, not as an attribute."""
    timesteps: tuple[str, ...] = YEAR_2030
    framework_name: str = FRAMEWORK


def _build_network(key: NetworkKey, content: _Content) -> NetworkModel:
    network = NetworkModel(
        project_name=key.project,
        name=key.name,
        framework_name=content.framework_name,
        timesteps=content.timesteps,
    )
    for body in _list_bodies(content):
        network.add_or_replace(ComponentModel.model_validate(body))
    city = network.find_component(ComponentKey(name="city", component_type="Load"))
    assert city is not None
    city.set_parameter(
        Parameter(attribute="p_set", values=content.city_p_set), capable=frozenset({"p_set"})
    )
    return _solve(network, content.gas_optimum)


def _list_bodies(content: _Content) -> list[dict[str, Any]]:
    gas = {"p_nom": content.gas_p_nom, "carrier": content.gas_carrier}
    bodies: list[dict[str, Any]] = [
        {"component_type": "Generator", "name": "gas", **gas},
        {"component_type": "Load", "name": "city"},
        *({"component_type": "Bus", "name": bus} for bus in content.buses),
        *(
            {"component_type": "Line", "name": name, "bus0": bus0, "bus1": bus1}
            for name, bus0, bus1 in content.lines
        ),
    ]
    if content.unmapped_carrier is not None:
        unmapped = {"carrier": content.unmapped_carrier}
        bodies.append({"component_type": "Generator", "name": "coal", "unmapped": unmapped})
    return bodies


def _solve(network: NetworkModel, optimum: float | None) -> NetworkModel:
    """The output and the status go on last: an edit clears the results."""
    if optimum is None:
        return network
    gas = network.find_component(ComponentKey(name="gas", component_type="Generator"))
    assert gas is not None
    setattr(gas, OUTPUT, optimum)
    network.status = NetworkStatus.SUCCEEDED
    return network


def _save(
    warehouse: Warehouse, key: NetworkKey, content: _Content, parent: int | None = None
) -> int:
    """Version 1 when the network is new; otherwise a child of ``parent``, or of the
    current version."""
    network = _build_network(key, content)
    if not warehouse.networks.exists(key):
        return warehouse.networks.add(network, "create network").version_number
    parent_id = VersionId.LATEST if parent is None else VersionId(str(parent))
    written = warehouse.networks.update(key, network, "edit", parent_version_id=parent_id)
    return written.version_number


def _list_found(matches: list[VersionMatch]) -> list[tuple[str, int]]:
    return [(match.key.name, match.version.version_number) for match in matches]


def _search(warehouse: Warehouse, query: VersionQuery) -> list[tuple[str, int]]:
    return _list_found(warehouse.search.list_matching_versions(query))


class TestAValuePredicate:
    def test_a_number_answers_each_version_that_holds_a_match_on_every_branch(
        self, warehouse: Warehouse
    ) -> None:
        """Version 1 of both networks share a number, and only one holds the match."""
        # Arrange
        root = _save(warehouse, BASELINE, _Content())
        raised = _save(warehouse, BASELINE, _Content(gas_p_nom=600.0))
        _save(warehouse, BASELINE, _Content(gas_carrier="biogas"), parent=root)
        _save(warehouse, BASELINE, _Content(gas_p_nom=100.0), parent=raised)
        _save(warehouse, BASELINE, _Content(gas_p_nom=600.0, gas_carrier="biogas"), parent=raised)
        _save(warehouse, OTHER, _Content(gas_p_nom=700.0))
        _save(warehouse, OTHER, _Content(gas_p_nom=100.0))
        query = VersionQuery(
            conditions=(
                ValueCondition("p_nom", Comparison.GREATER, 500.0, component_type="Generator"),
            )
        )

        # Act
        found = _search(warehouse, query)

        # Assert
        assert found == [("baseline", 2), ("baseline", 5), ("other", 1)]

    @pytest.mark.parametrize(
        ("comparison", "expected"),
        [
            (Comparison.EQUAL, [2]),
            (Comparison.LESS, [1]),
            (Comparison.LESS_OR_EQUAL, [1, 2]),
            (Comparison.GREATER, [3]),
            (Comparison.GREATER_OR_EQUAL, [2, 3]),
        ],
    )
    def test_each_comparison_compares_as_its_name_says(
        self, warehouse: Warehouse, comparison: Comparison, expected: list[int]
    ) -> None:
        # Arrange
        for p_nom in (100.0, 200.0, 300.0):
            _save(warehouse, BASELINE, _Content(gas_p_nom=p_nom))
        query = VersionQuery(conditions=(ValueCondition("p_nom", comparison, 200.0),))

        # Act
        found = _search(warehouse, query)

        # Assert
        assert [number for _, number in found] == expected

    def test_a_text_answers_the_versions_that_hold_it(self, warehouse: Warehouse) -> None:
        # Arrange
        _save(warehouse, BASELINE, _Content())
        _save(warehouse, BASELINE, _Content(gas_carrier="biogas"))
        _save(warehouse, BASELINE, _Content())
        query = VersionQuery(conditions=(ValueCondition("carrier", Comparison.EQUAL, "gas"),))

        # Act
        found = _search(warehouse, query)

        # Assert
        assert found == [("baseline", 1), ("baseline", 3)]

    def test_an_entry_of_unmapped_never_matches(self, warehouse: Warehouse) -> None:
        # Arrange
        _save(warehouse, BASELINE, _Content(gas_carrier="biogas", unmapped_carrier="coal"))
        _save(warehouse, OTHER, _Content(gas_carrier="coal"))
        query = VersionQuery(conditions=(ValueCondition("carrier", Comparison.EQUAL, "coal"),))

        # Act
        found = _search(warehouse, query)

        # Assert
        assert found == [("other", 1)]

    def test_an_output_matches_only_in_the_versions_that_hold_the_results(
        self, warehouse: Warehouse
    ) -> None:
        """The edit after the solve clears its results, so it holds no output to match."""
        # Arrange
        _save(warehouse, BASELINE, _Content())
        _save(warehouse, BASELINE, _Content(gas_optimum=150.0))
        _save(warehouse, BASELINE, _Content(gas_p_nom=200.0))
        query = VersionQuery(conditions=(ValueCondition(OUTPUT, Comparison.GREATER, 140.0),))

        # Act
        found = _search(warehouse, query)

        # Assert
        assert found == [("baseline", 2)]

    def test_two_conditions_answer_the_versions_that_match_both(self, warehouse: Warehouse) -> None:
        # Arrange
        _save(warehouse, BASELINE, _Content(gas_p_nom=600.0))
        _save(warehouse, BASELINE, _Content(gas_p_nom=600.0, gas_carrier="biogas"))
        _save(warehouse, BASELINE, _Content(gas_p_nom=100.0))
        query = VersionQuery(
            conditions=(
                ValueCondition("p_nom", Comparison.GREATER, 500.0),
                ValueCondition("carrier", Comparison.EQUAL, "gas"),
            )
        )

        # Act
        found = _search(warehouse, query)

        # Assert
        assert found == [("baseline", 1)]


class TestASeriesThreshold:
    @pytest.mark.parametrize(
        ("measure", "number", "expected"),
        [
            (SeriesMeasure.MAXIMUM, 50.0, [("baseline", 1)]),
            (SeriesMeasure.MINIMUM, 20.0, [("baseline", 2)]),
            (SeriesMeasure.TOTAL, 100.0, [("baseline", 1), ("baseline", 2)]),
        ],
    )
    def test_each_measure_answers_the_versions_whose_series_passes_it(
        self,
        warehouse: Warehouse,
        measure: SeriesMeasure,
        number: float,
        expected: list[tuple[str, int]],
    ) -> None:
        """Version 1 peaks highest, version 2 has the highest floor, and version 3, a child
        of version 2, passes no threshold."""
        # Arrange
        root = _save(warehouse, BASELINE, _Content(city_p_set=(1.0, 100.0, 2.0)))
        _save(warehouse, BASELINE, _Content(city_p_set=(30.0, 40.0, 35.0)), parent=root)
        _save(warehouse, BASELINE, _Content(city_p_set=(1.0, 5.0, 2.0)))
        _save(warehouse, OTHER, _Content(city_p_set=(1.0, 5.0, 2.0)))
        condition = SeriesCondition(
            "p_set", measure, Comparison.GREATER, number, component_type="Load"
        )

        # Act
        found = _search(warehouse, VersionQuery(conditions=(condition,)))

        # Assert
        assert found == expected


class TestAnExactBusSet:
    def test_only_versions_holding_exactly_those_buses_match(self, warehouse: Warehouse) -> None:
        # Arrange
        _save(warehouse, BASELINE, _Content())
        _save(warehouse, BASELINE, _Content(buses=(NORTH, SOUTH, EAST)))
        _save(warehouse, OTHER, _Content(buses=(SOUTH, NORTH)))
        _save(warehouse, ELSEWHERE, _Content(buses=(NORTH,)))

        # Act
        found = _search(warehouse, VersionQuery(bus_names=frozenset({NORTH, SOUTH})))

        # Assert
        assert found == [("baseline", 1), ("other", 1)]

    def test_a_run_s_version_holds_the_buses_of_its_parent(self, warehouse: Warehouse) -> None:
        # Arrange
        _save(warehouse, BASELINE, _Content())
        parent = _save(warehouse, BASELINE, _Content(buses=(NORTH, SOUTH, EAST)))
        warehouse.networks.update(
            BASELINE,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1")),
            "a failed attempt",
            status=NetworkStatus.FAILED,
            parent_version_id=VersionId(str(parent)),
        )

        # Act
        found = _search(warehouse, VersionQuery(bus_names=frozenset({NORTH, SOUTH, EAST})))

        # Assert
        assert found == [("baseline", 2), ("baseline", 3)]


class TestTheMetadataOfAVersion:
    def test_a_project_answers_its_own_networks_alone(self, warehouse: Warehouse) -> None:
        # Arrange
        _save(warehouse, BASELINE, _Content())
        _save(warehouse, ELSEWHERE, _Content())
        _save(warehouse, ELSEWHERE, _Content(gas_p_nom=200.0))

        # Act
        found = _search(warehouse, VersionQuery(project=ZENITH))

        # Assert
        assert found == [("elsewhere", 1), ("elsewhere", 2)]

    def test_a_framework_answers_the_versions_written_in_it(self, warehouse: Warehouse) -> None:
        # Arrange
        _save(warehouse, BASELINE, _Content())
        _save(warehouse, OTHER, _Content(framework_name=OTHER_FRAMEWORK))

        # Act
        found = _search(warehouse, VersionQuery(framework_name=OTHER_FRAMEWORK))

        # Assert
        assert found == [("other", 1)]

    def test_a_time_span_answers_the_versions_holding_a_timestep_inside_it(
        self, warehouse: Warehouse
    ) -> None:
        """Version 2 of the baseline holds one 2040 timestep among its 2030 ones."""
        # Arrange
        _save(warehouse, BASELINE, _Content())
        _save(warehouse, BASELINE, _Content(timesteps=(*YEAR_2030[:2], YEAR_2040[0])))
        _save(warehouse, OTHER, _Content(timesteps=YEAR_2040))
        span = TimeSpan(start="2040-01-01T00:00", end="2040-12-31T23:00")

        # Act
        found = _search(warehouse, VersionQuery(time_span=span))

        # Assert
        assert found == [("baseline", 2), ("other", 1)]

    def test_every_field_given_narrows_the_answer(self, warehouse: Warehouse) -> None:
        # Arrange
        _save(warehouse, BASELINE, _Content(gas_p_nom=600.0))
        _save(warehouse, ELSEWHERE, _Content(gas_p_nom=600.0))
        _save(warehouse, ELSEWHERE, _Content(gas_p_nom=600.0, buses=(NORTH,)))
        _save(warehouse, ELSEWHERE, _Content(gas_p_nom=100.0))
        query = VersionQuery(
            project=ZENITH,
            bus_names=frozenset({NORTH, SOUTH}),
            conditions=(ValueCondition("p_nom", Comparison.GREATER, 500.0),),
        )

        # Act
        found = _search(warehouse, query)

        # Assert
        assert found == [("elsewhere", 1)]


TRIANGLE = (
    ("north-south", NORTH, SOUTH),
    ("south-east", SOUTH, EAST),
    ("north-east", NORTH, EAST),
)


def _edge(name: str, bus0: str, bus1: str) -> Edge:
    return Edge(component_type="Line", name=name, bus0=bus0, bus1=bus1)


class TestTheEdgesBetweenBuses:
    def test_an_edge_matches_when_both_its_buses_are_given(self, warehouse: Warehouse) -> None:
        # Arrange
        _save(warehouse, BASELINE, _Content(buses=(NORTH, SOUTH, EAST), lines=TRIANGLE))
        _save(warehouse, OTHER, _Content(lines=(("other-line", NORTH, SOUTH),)))

        # Act
        edges = warehouse.search.list_edges(EdgeQuery(BASELINE, frozenset({NORTH, SOUTH})))

        # Assert
        assert edges == [_edge("north-south", NORTH, SOUTH)]

    def test_each_version_answers_the_edges_it_holds(self, warehouse: Warehouse) -> None:
        """Version 2 moves the north-south line to the east, and version 3, on a branch of
        version 1, removes the north-east line."""
        # Arrange
        triangle = _Content(buses=(NORTH, SOUTH, EAST), lines=TRIANGLE)
        root = _save(warehouse, BASELINE, triangle)
        moved = ("north-south", NORTH, EAST)
        _save(warehouse, BASELINE, replace(triangle, lines=(moved, *TRIANGLE[1:])))
        _save(warehouse, BASELINE, replace(triangle, lines=TRIANGLE[:2]), parent=root)
        buses = frozenset({NORTH, SOUTH, EAST})

        # Act
        edges = {
            number: warehouse.search.list_edges(EdgeQuery(BASELINE, buses, VersionId(str(number))))
            for number in (1, 2, 3)
        }
        current = warehouse.search.list_edges(EdgeQuery(BASELINE, buses))

        # Assert
        assert [edge.name for edge in edges[1]] == ["north-east", "north-south", "south-east"]
        assert edges[2] == [
            _edge("north-east", NORTH, EAST),
            _edge("north-south", NORTH, EAST),
            _edge("south-east", SOUTH, EAST),
        ]
        assert [edge.name for edge in edges[3]] == ["north-south", "south-east"]
        assert current == edges[3]

    def test_a_network_that_does_not_exist_raises(self, warehouse: Warehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            warehouse.search.list_edges(EdgeQuery(BASELINE, frozenset({NORTH})))

    def test_a_version_that_does_not_exist_raises(self, warehouse: Warehouse) -> None:
        # Arrange
        _save(warehouse, BASELINE, _Content())

        # Act and Assert
        with pytest.raises(VersionNotFoundError):
            warehouse.search.list_edges(EdgeQuery(BASELINE, frozenset({NORTH}), VersionId("9")))


def test_the_async_form_answers_a_search(postgresql_url: str) -> None:
    # Arrange
    warehouse = build_async_warehouse(
        StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=postgresql_url)
    )
    network = _build_network(BASELINE, _Content())

    async def save_then_search() -> list[VersionMatch]:
        try:
            await warehouse.projects.create(ProjectModel(name=ACME))
            await warehouse.networks.add(network, "create network")
            return await warehouse.search.list_matching_versions(VersionQuery(project=ACME))
        finally:
            await warehouse.stop()

    # Act
    found = asyncio.run(save_then_search())

    # Assert
    assert _list_found(found) == [("baseline", 1)]


@pytest.mark.parametrize("kind", [WarehouseKind.GIT, WarehouseKind.NON_VERSIONED])
class TestABackendWithoutSql:
    def test_each_search_raises(self, tmp_path: Path, kind: WarehouseKind) -> None:
        # Arrange
        search = build_warehouse(StorageConfig(root_path=str(tmp_path), warehouse_kind=kind)).search

        # Act and Assert
        with pytest.raises(SearchNotSupportedError):
            search.list_matching_versions(VersionQuery())
        with pytest.raises(SearchNotSupportedError):
            search.list_edges(EdgeQuery(BASELINE, frozenset()))

    def test_each_search_of_the_async_form_raises(
        self, tmp_path: Path, kind: WarehouseKind
    ) -> None:
        # Arrange
        storage = StorageConfig(root_path=str(tmp_path), warehouse_kind=kind)
        search = build_async_warehouse(storage).search

        async def search_both() -> list[type[BaseException]]:
            raised: list[type[BaseException]] = []
            for call in (
                search.list_matching_versions(VersionQuery()),
                search.list_edges(EdgeQuery(BASELINE, frozenset())),
            ):
                with pytest.raises(SearchNotSupportedError) as caught:
                    await call
                raised.append(caught.type)
            return raised

        # Act
        raised = asyncio.run(search_both())

        # Assert
        assert raised == [SearchNotSupportedError, SearchNotSupportedError]
