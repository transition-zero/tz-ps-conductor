"""The output series a solve wrote, read from a version against each adapter.

The framework here declares one output attribute and one input attribute, which is all
the warehouse needs to tell a version's results from its inputs.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Any, NamedTuple

import pytest
from tz_ps_datawarehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
    SolveResult,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    HeldSeries,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    RunAttempt,
    SeriesIdentity,
    SeriesSelection,
    SeriesSupport,
    ValueType,
    VersionId,
    VersionInfo,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import NetworkHandover, StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

FRAMEWORK = "output_reading_fw"

KEY = NetworkKey(project="acme", name="baseline")

RUN = "run-1"

GAS_P = SeriesIdentity("Generator", "gas", "p")

COAL_P = SeriesIdentity("Generator", "coal", "p")

GAS_MAX = SeriesIdentity("Generator", "gas", "p_max_pu")

COAL_MAX = SeriesIdentity("Generator", "coal", "p_max_pu")

CAPABLE = frozenset({"p", "p_max_pu"})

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


class _OutputReadingFramework(Framework):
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

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


pytestmark = pytest.mark.usefixtures("needs_series")


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    """A registry of this module's own, so no test depends on what another module's
    import left behind."""
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_OutputReadingFramework())


def _build_values(length: int, scale: float) -> tuple[float, ...]:
    return tuple(scale * index for index in range(length))


def _build_inputs(length: int) -> dict[SeriesIdentity, tuple[float, ...]]:
    return {GAS_MAX: _build_values(length, 0.001), COAL_MAX: _build_values(length, 0.002)}


def _build_outputs(length: int) -> dict[SeriesIdentity, tuple[float, ...]]:
    """The gas output holds each kind of non-finite number a solve can leave."""
    gas = (math.nan, math.inf, -math.inf, *_build_values(length - 3, 3.0))
    return {GAS_P: gas, COAL_P: _build_values(length, 5.0)}


def _input_network(length: int) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(length)),
    )
    for identity, values in _build_inputs(length).items():
        component = network.find_component(
            ComponentModel(name=identity.component_name, component_type="Generator").component_key
        )
        if component is None:
            component = ComponentModel(name=identity.component_name, component_type="Generator")
            network.add_or_replace(component)
        component.set_parameter(
            Parameter(attribute=identity.attribute, values=values), capable=CAPABLE
        )
    return network


class _Solved(NamedTuple):
    networks: NetworkWarehouse
    solved: VersionInfo


@pytest.fixture(params=[LONG, 3], ids=["held-apart", "inline"])
def length(request: pytest.FixtureRequest) -> int:
    value: int = request.param
    return value


@pytest.fixture()
def solved(
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    record_run: Callable[[str], None],
    length: int,
) -> _Solved:
    """A network whose current version is a solve's, authored from an input version."""
    projects.create(ProjectModel(name=KEY.project))
    parent = networks.add(_input_network(length), "create network")
    record_run(RUN)
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("handover/job-1/0/output/topology.json"),
        series=ObjectKey("handover/job-1/0/output/series.parquet"),
    )
    write_solved_handover(
        handover,
        status=NetworkStatus.SUCCEEDED,
        timesteps=tuple(f"t{index}" for index in range(length)),
        series=_build_outputs(length),
    )
    info = networks.update(
        KEY,
        SolveResult(RunAttempt(run_id=RUN, attempt_id="job-1"), handover),
        "results",
        parent_version_id=parent.version_id,
    )
    return _Solved(networks, info)


def _build_target() -> StoredObject:
    return StoredObject(InMemoryObjectStore(), ObjectKey("export/series.parquet"))


def _read_series(target: StoredObject) -> dict[SeriesIdentity, list[str]]:
    """Each value spelled with ``repr``, so a NaN compares equal to a NaN."""
    import duckdb

    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=target))
        rows = connection.execute(
            f"SELECT component_type, component_name, attribute, value FROM "
            f"read_parquet('{SERIES_URL}') ORDER BY component_type, component_name, attribute, "
            "timestep_index"
        ).fetchall()
    found: dict[SeriesIdentity, list[str]] = {}
    for component_type, component_name, attribute, value in rows:
        found.setdefault(SeriesIdentity(component_type, component_name, attribute), []).append(
            repr(float(value))
        )
    return found


def _spell(series: dict[SeriesIdentity, tuple[float, ...]]) -> dict[SeriesIdentity, list[str]]:
    return {identity: [repr(value) for value in values] for identity, values in series.items()}


class TestTheOutputRead:
    def test_it_holds_every_output_series_of_a_solved_version(
        self, solved: _Solved, length: int
    ) -> None:
        # Arrange
        target = _build_target()

        # Act
        solved.networks.write_output_series(KEY, target)

        # Assert
        assert _read_series(target) == _spell(_build_outputs(length))

    def test_it_keeps_only_the_series_its_selection_keeps(self, solved: _Solved) -> None:
        # Arrange
        target = _build_target()

        # Act
        solved.networks.write_output_series(
            KEY, target, selection=SeriesSelection(component_names=frozenset({"coal"}))
        )

        # Assert
        assert list(_read_series(target)) == [COAL_P]

    def test_it_reads_the_version_it_names(
        self, solved: _Solved, length: int, keeps_every_version: bool
    ) -> None:
        # Arrange
        solved.networks.update(KEY, _input_network(length), "an edit drops the results")
        target = _build_target()

        # Act
        if not keeps_every_version:
            with pytest.raises(VersionNotFoundError):
                solved.networks.write_output_series(
                    KEY, target, version_id=solved.solved.version_id
                )
            return
        index = solved.networks.write_output_series(
            KEY, target, version_id=solved.solved.version_id
        )

        # Assert
        assert _read_series(target) == _spell(_build_outputs(length))
        assert index.record.version.version_id == solved.solved.version_id

    def test_a_version_with_no_results_writes_no_series(self, solved: _Solved, length: int) -> None:
        # Arrange
        edited = solved.networks.update(KEY, _input_network(length), "an edit drops the results")
        target = _build_target()

        # Act
        index = solved.networks.write_output_series(KEY, target)

        # Assert
        assert _read_series(target) == {}
        assert index.record.version.version_id == edited.version_id

    def test_an_absent_version_is_refused(self, solved: _Solved) -> None:
        with pytest.raises(VersionNotFoundError):
            solved.networks.write_output_series(KEY, _build_target(), version_id=VersionId("9999"))


class TestTheOutputIndex:
    def test_it_lists_every_output_series_of_a_solved_version_with_its_length(
        self, solved: _Solved, length: int
    ) -> None:
        # Act
        index = solved.networks.get_output_series_index(KEY)

        # Assert
        assert sorted(index.series) == [HeldSeries(COAL_P, length), HeldSeries(GAS_P, length)]
        assert index.record.version.version_id == solved.solved.version_id

    def test_a_version_with_no_results_lists_none(self, solved: _Solved, length: int) -> None:
        # Arrange
        edited = solved.networks.update(KEY, _input_network(length), "an edit drops the results")

        # Act
        index = solved.networks.get_output_series_index(KEY)

        # Assert
        assert index.series == ()
        assert index.record.version.version_id == edited.version_id

    def test_an_absent_version_is_refused(self, solved: _Solved) -> None:
        with pytest.raises(VersionNotFoundError):
            solved.networks.get_output_series_index(KEY, version_id=VersionId("9999"))


class TestTheInputReadOfASolvedVersion:
    def test_it_holds_no_output_series(self, solved: _Solved, length: int) -> None:
        # Arrange
        target = _build_target()

        # Act
        solved.networks.write_input_series(KEY, target)

        # Assert
        assert _read_series(target) == _spell(_build_inputs(length))

    def test_a_name_holding_the_nul_character_keeps_no_series(self, solved: _Solved) -> None:
        """No stored name holds the NUL character, and PostgreSQL refuses it as a bound
        value, so such a read keeps no series rather than failing."""
        # Arrange
        target = _build_target()

        # Act
        solved.networks.write_input_series(
            KEY, target, selection=SeriesSelection(component_names=frozenset({"gas\x00"}))
        )

        # Assert
        assert _read_series(target) == {}

    def test_its_index_lists_no_output_series(self, solved: _Solved, length: int) -> None:
        # Act
        index = solved.networks.get_series_index(KEY)

        # Assert
        assert sorted(index.series) == [HeldSeries(COAL_MAX, length), HeldSeries(GAS_MAX, length)]
