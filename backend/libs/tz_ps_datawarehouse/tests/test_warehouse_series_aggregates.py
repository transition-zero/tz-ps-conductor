"""The aggregates of a version's input series, read from each adapter.

Each adapter works them out where it keeps the values, so this suite asserts the answers
and not how they are reached. The framework here declares one input attribute that may
carry a series and one output attribute, which is all the warehouse needs to tell a
version's results from its inputs.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectWarehouse,
    SeriesChange,
    SolveResult,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _series_aggregates
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    RunAttempt,
    SeriesAggregate,
    SeriesIdentity,
    SeriesSelection,
    SeriesSupport,
    ValueKind,
    ValueType,
    VersionId,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import NetworkHandover, StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet
from tz_ps_testing.solved_handover import write_solved_handover

FRAMEWORK = "aggregate_reading_fw"

KEY = NetworkKey(project="acme", name="baseline")

RUN = "run-1"

NORTH = SeriesIdentity("Load", "north", "p_set")

SOUTH = SeriesIdentity("Load", "south", "p_set")

EAST = SeriesIdentity("Load", "east", "p_set")

GAS_P = SeriesIdentity("Generator", "gas", "p")

CAPABLE = frozenset({"p_set"})

EVERY_AGGREGATE = (SeriesAggregate.MEAN, SeriesAggregate.MIN, SeriesAggregate.MAX)

LONG = DEFAULT_MAX_INLINE_SERIES_LENGTH + 1
"""One value longer than the limit, so a version keeps each series apart from its
document."""


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
    )


class _AggregateReadingFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="Load",
                framework_name=FRAMEWORK,
                url_token="loads",
                parameter_types=(
                    _parameter_type("p_set", is_output=False),
                    _parameter_type("p_nom", is_output=False),
                ),
            ),
            ComponentType(
                name="Generator",
                framework_name=FRAMEWORK,
                url_token="generators",
                parameter_types=(_parameter_type("p", is_output=True),),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


pytestmark = pytest.mark.usefixtures("needs_series")


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    """A registry of this module's own, so no test depends on what another module's
    import left behind."""
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_AggregateReadingFramework())


def _build_rising(length: int) -> tuple[float, ...]:
    return tuple(float(index) for index in range(length))


def _build_inputs(length: int) -> dict[SeriesIdentity, tuple[float, ...]]:
    """North rises from zero, south is every value NaN, and east is north with its first
    value replaced by a NaN."""
    rising = _build_rising(length)
    return {NORTH: rising, SOUTH: (math.nan,) * length, EAST: (math.nan, *rising[1:])}


def _build_network(series: Mapping[SeriesIdentity, tuple[float, ...]], length: int) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(length)),
    )
    for identity, values in series.items():
        component = ComponentModel(
            name=identity.component_name, component_type=identity.component_type
        )
        network.add_or_replace(component)
        component.set_parameter(
            Parameter(attribute=identity.attribute, values=values), capable=CAPABLE
        )
    return network


@pytest.fixture(params=[LONG, 3], ids=["held-apart", "inline"])
def length(request: pytest.FixtureRequest) -> int:
    value: int = request.param
    return value


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse, length: int) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(_build_inputs(length), length), "create network")
    return networks


def _store_a_solved_version(
    networks: NetworkWarehouse, projects: ProjectWarehouse, record_run: Callable[[str], None]
) -> None:
    projects.create(ProjectModel(name=KEY.project))
    network = _build_network({NORTH: (1.0, 3.0)}, 2)
    # The solve's output series names this component, and a save drops a value whose
    # component the network has not got.
    network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
    parent = networks.add(network, "create network")
    record_run(RUN)
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("handover/job-1/0/output/topology.json"),
        series=ObjectKey("handover/job-1/0/output/series.parquet"),
    )
    write_solved_handover(
        handover,
        status=NetworkStatus.SUCCEEDED,
        timesteps=("t0", "t1"),
        series={GAS_P: (10.0, 20.0)},
    )
    networks.update(
        KEY,
        SolveResult(RunAttempt(run_id=RUN, attempt_id="job-1"), handover),
        "results",
        parent_version_id=parent.version_id,
    )


def _build_series_change(series: dict[SeriesIdentity, tuple[float, ...]]) -> SeriesChange:
    parquet = StoredObject(InMemoryObjectStore(), ObjectKey("upload/a-request/series.parquet"))
    write_series_parquet(parquet, series)
    return SeriesChange(parquet)


def _read_means(networks: NetworkWarehouse) -> dict[SeriesIdentity, float | None]:
    read = networks.read_series_aggregates(KEY, [SeriesAggregate.MEAN])
    return {identity: found[SeriesAggregate.MEAN] for identity, found in read.aggregates.items()}


class TestTheAggregatesOfEveryInputSeries:
    def test_it_answers_the_mean_of_each_one(self, stored: NetworkWarehouse, length: int) -> None:
        # Act
        found = _read_means(stored)

        # Assert
        assert found == {NORTH: (length - 1) / 2, SOUTH: None, EAST: None}

    def test_it_answers_each_aggregate_it_is_asked_for(
        self, stored: NetworkWarehouse, length: int
    ) -> None:
        # Act
        read = stored.read_series_aggregates(KEY, EVERY_AGGREGATE)

        # Assert
        assert read.aggregates[NORTH] == {
            SeriesAggregate.MEAN: (length - 1) / 2,
            SeriesAggregate.MIN: 0.0,
            SeriesAggregate.MAX: float(length - 1),
        }

    def test_it_answers_no_series_when_it_is_asked_for_no_aggregate(
        self, stored: NetworkWarehouse
    ) -> None:
        assert stored.read_series_aggregates(KEY, []).aggregates == {}

    def test_it_answers_the_record_of_the_version_it_read(self, stored: NetworkWarehouse) -> None:
        # Act
        read = stored.read_series_aggregates(KEY, [SeriesAggregate.MEAN])

        # Assert
        assert read.record.key == KEY
        assert read.record.version.version_id == stored.get_record(KEY).version.version_id


class TestTheAggregatesTheWriteStored:
    """The write that produced the partitions works each aggregate out and keeps it, so a
    read answers one row for each series rather than scanning every value (#2801,
    decision 32). A backend that stores none answers from its own query, so these tests
    assert the answer and the suite above holds the numbers."""

    @pytest.fixture
    def refuses_a_partition_read(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """Every read in this suite answers from the stored file alone. A backend that
        keeps the values in its own store reads no parquet either, so this holds for both
        rather than skipping the one that stores no aggregate."""

        def refuse(*args: object, **kwargs: object) -> dict[str, Any]:
            raise AssertionError("the read opened a partition")

        monkeypatch.setattr(_series_aggregates, "_read_parquet_aggregates", refuse)

    @pytest.mark.usefixtures("needs_series", "refuses_a_partition_read")
    def test_a_read_answers_without_the_query_over_the_partitions(
        self, stored: NetworkWarehouse, length: int
    ) -> None:
        # Act
        found = _read_means(stored)

        # Assert
        assert found[NORTH] == (length - 1) / 2

    @pytest.mark.usefixtures("needs_series", "refuses_a_partition_read")
    def test_a_series_write_moves_the_stored_aggregate(
        self, stored: NetworkWarehouse, length: int
    ) -> None:
        """The file is written where the partitions are, so a write that replaces them
        replaces it."""
        # Arrange
        raised = _build_series_change({NORTH: tuple(10.0 for _ in range(length))})

        # Act
        stored.write_series(KEY, raised, "raise the demand")

        # Assert
        assert _read_means(stored)[NORTH] == 10.0


class TestASeriesHoldingANotFiniteNumber:
    def test_a_series_of_every_value_nan_has_no_aggregate(self, stored: NetworkWarehouse) -> None:
        # Act
        read = stored.read_series_aggregates(KEY, EVERY_AGGREGATE)

        # Assert
        assert read.aggregates[SOUTH] == dict.fromkeys(EVERY_AGGREGATE)

    def test_a_nan_is_the_largest_value_of_the_series_that_holds_it(
        self, stored: NetworkWarehouse, length: int
    ) -> None:
        """So the minimum is the series' smallest number, and the maximum is not finite."""
        # Act
        read = stored.read_series_aggregates(KEY, EVERY_AGGREGATE)

        # Assert
        assert read.aggregates[EAST] == {
            SeriesAggregate.MEAN: None,
            SeriesAggregate.MIN: 1.0,
            SeriesAggregate.MAX: None,
        }


class TestTheSelection:
    def test_it_keeps_only_the_series_the_selection_keeps(self, stored: NetworkWarehouse) -> None:
        # Act
        read = stored.read_series_aggregates(
            KEY,
            [SeriesAggregate.MEAN],
            selection=SeriesSelection(component_names=frozenset({"north"})),
        )

        # Assert
        assert list(read.aggregates) == [NORTH]

    def test_a_selection_that_keeps_nothing_answers_no_series(
        self, stored: NetworkWarehouse
    ) -> None:
        # Act
        read = stored.read_series_aggregates(
            KEY,
            [SeriesAggregate.MEAN],
            selection=SeriesSelection(attributes=frozenset({"p_nom"})),
        )

        # Assert
        assert read.aggregates == {}


class TestWhatIsNotAnInputSeries:
    def test_a_constant_and_a_curve_are_not_aggregated(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=KEY.project))
        network = _build_network({NORTH: (1.0, 2.0)}, 2)
        north = network.find_component(
            ComponentModel(name="north", component_type="Load").component_key
        )
        assert north is not None
        north.set_parameter(
            Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=(7.0,)),
            check_capability=False,
        )
        networks.add(network, "create network")

        # Act
        found = _read_means(networks)

        # Assert
        assert found == {NORTH: 1.5}

    def test_the_series_a_solve_wrote_are_not_aggregated_unless_asked_for(
        self,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        record_run: Callable[[str], None],
    ) -> None:
        # Arrange
        _store_a_solved_version(networks, projects, record_run)

        # Act
        found = _read_means(networks)

        # Assert
        assert found == {NORTH: 2.0}

    def test_a_selection_that_includes_results_aggregates_the_output_too(
        self,
        networks: NetworkWarehouse,
        projects: ProjectWarehouse,
        record_run: Callable[[str], None],
    ) -> None:
        # Arrange
        _store_a_solved_version(networks, projects, record_run)

        # Act
        read = networks.read_series_aggregates(
            KEY, [SeriesAggregate.MEAN], selection=SeriesSelection(includes_results=True)
        )

        # Assert
        assert {
            identity: found[SeriesAggregate.MEAN] for identity, found in read.aggregates.items()
        } == {NORTH: 2.0, GAS_P: 15.0}


class TestASeriesOfOneValue:
    def test_it_answers_that_value_for_each_aggregate(
        self, networks: NetworkWarehouse, projects: ProjectWarehouse
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=KEY.project))
        networks.add(_build_network({NORTH: (4.5,)}, 1), "create network")

        # Act
        read = networks.read_series_aggregates(KEY, EVERY_AGGREGATE)

        # Assert
        assert read.aggregates == {NORTH: dict.fromkeys(EVERY_AGGREGATE, 4.5)}


class TestTheVersionItReads:
    def test_it_reads_the_version_it_names(
        self, stored: NetworkWarehouse, length: int, keeps_every_version: bool
    ) -> None:
        # Arrange
        first = stored.get_record(KEY).version.version_id
        stored.update(KEY, _build_network({NORTH: _build_rising(length)}, length), "an edit")

        # Act
        if not keeps_every_version:
            with pytest.raises(VersionNotFoundError):
                stored.read_series_aggregates(KEY, [SeriesAggregate.MEAN], version_id=first)
            return
        read = stored.read_series_aggregates(KEY, [SeriesAggregate.MEAN], version_id=first)

        # Assert
        assert set(read.aggregates) == {NORTH, SOUTH, EAST}
        assert read.record.version.version_id == first

    def test_an_absent_version_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.read_series_aggregates(KEY, [SeriesAggregate.MEAN], version_id=VersionId("9999"))

    def test_an_absent_network_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            stored.read_series_aggregates(
                NetworkKey(project=KEY.project, name="absent"), [SeriesAggregate.MEAN]
            )
