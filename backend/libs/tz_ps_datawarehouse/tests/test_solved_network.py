"""A solve written into a handover rather than into a version: the parent network, read
from one handover, and what the solve wrote to another, merged into a third. And a network
held in memory, written into a handover and read back."""

from __future__ import annotations

import io
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import duckdb
import numpy as np
import pytest
from tz_ps_datawarehouse import DuckdbLimits, SolveResult
from tz_ps_datawarehouse.adapters.outbound._handover_codec import read_topology
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.solved_network import (
    SolvedNetworkWriter,
    find_handover_run_values,
    read_handover_metadata,
    read_network_handover,
    write_handover_run_values,
    write_network_handover,
)
from tz_ps_models import (
    OBJECTIVE,
    ComponentKey,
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
    SeriesIdentity,
    SeriesSupport,
    ValueKind,
    ValueType,
    VersionId,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import NetworkHandover, SeekableBinaryStream, WritableBinaryStream
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

FRAMEWORK = "merging_fw"

KEY = NetworkKey(project="acme", name="baseline")

CAPABLE = frozenset({"p", "p_max_pu"})

TIMESTEPS = ("t0", "t1")

_GAS_P = SeriesIdentity("generator", "gas", "p")

_GAS_P_MAX_PU = SeriesIdentity("generator", "gas", "p_max_pu")

_GHOST_P = SeriesIdentity("generator", "ghost", "p")

_COAL_P_MAX_PU = SeriesIdentity("generator", "coal", "p_max_pu")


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


class _MergingFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="generator",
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


@pytest.fixture(autouse=True)
def framework() -> Framework:
    return Framework.register(_MergingFramework())


@pytest.fixture()
def store() -> InMemoryObjectStore:
    return InMemoryObjectStore()


@pytest.fixture()
def limits(tmp_path: Path) -> DuckdbLimits:
    return DuckdbLimits.build_default(tmp_path)


@pytest.fixture()
def writer(tmp_path: Path) -> SolvedNetworkWriter:
    return SolvedNetworkWriter(DuckdbLimits.build_default(tmp_path))


@pytest.fixture()
def networks(tmp_path: Path) -> JsonNetworkWarehouse:
    stored = JsonNetworkWarehouse(tmp_path)
    JsonProjectWarehouse(tmp_path, stored).create(ProjectModel(name=KEY.project))
    stored.add(_input_network(), "create network")
    return stored


def _input_network() -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project, name=KEY.name, framework_name=FRAMEWORK, timesteps=TIMESTEPS
    )
    generator = ComponentModel(name="gas", component_type="generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p_max_pu", values=(0.1, 0.2)), capable=CAPABLE)
    return network


def _handover(store: InMemoryObjectStore, prefix: str) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey(f"{prefix}/topology.json"),
        series=ObjectKey(f"{prefix}/series.parquet"),
    )


@pytest.fixture()
def parent(networks: JsonNetworkWarehouse, store: InMemoryObjectStore) -> NetworkHandover:
    handover = _handover(store, "workflow-run/run-7/load")
    networks.write_handover(KEY, handover, VersionId.LATEST)
    return handover


@pytest.fixture()
def target(store: InMemoryObjectStore) -> NetworkHandover:
    return _handover(store, "workflow-run/run-7/solve")


def _solved(
    store: InMemoryObjectStore, series: dict[SeriesIdentity, tuple[float, ...]]
) -> NetworkHandover:
    return write_solved_handover(
        _handover(store, "handover/job-1/1/output"),
        metadata={OBJECTIVE: 1500.0},
        timesteps=TIMESTEPS,
        series=series,
    )


def _read_rows(handover: NetworkHandover) -> dict[SeriesIdentity, list[float]]:
    from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem

    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        found = connection.execute(
            "SELECT component_type, component_name, attribute, value "
            f"FROM read_parquet('{SERIES_URL}') ORDER BY attribute, timestep_index"
        ).fetchall()
    held: dict[SeriesIdentity, list[float]] = {}
    for component_type, component_name, attribute, value in found:
        held.setdefault(SeriesIdentity(component_type, component_name, attribute), []).append(value)
    return held


def _list_parameters(handover: NetworkHandover) -> dict[str, dict[str, Any]]:
    return {
        parameter["attribute"]: parameter for parameter in read_topology(handover)["parameters"]
    }


def _solve_the_stored_network(
    networks: JsonNetworkWarehouse, store: InMemoryObjectStore, dispatch: tuple[float, ...]
) -> None:
    """Leaves a stored version that already holds results, as a parent may."""
    networks.update(
        KEY,
        SolveResult(
            RunAttempt(run_id="run-1", attempt_id="job-0"), _solved(store, {_GAS_P: dispatch})
        ),
        "results",
        parent_version_id=networks.get_record(KEY).version.version_id,
    )


class TestWritingASolvedNetwork:
    def test_the_target_holds_the_parent_s_inputs_and_the_solved_series(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        writer.write_solved_network(parent, _solved(store, {_GAS_P: (30.0, 40.0)}), target)

        assert _read_rows(target) == {_GAS_P: [30.0, 40.0], _GAS_P_MAX_PU: [0.1, 0.2]}

    def test_the_target_holds_the_parent_s_components(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        writer.write_solved_network(parent, _solved(store, {_GAS_P: (30.0, 40.0)}), target)

        assert [component["name"] for component in read_topology(target)["components"]] == ["gas"]

    def test_the_target_reports_the_solve_s_status_and_metadata(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        writer.write_solved_network(parent, _solved(store, {_GAS_P: (30.0, 40.0)}), target)

        document = read_topology(target)
        assert (document["status"], document["metadata"]) == ("succeeded", {OBJECTIVE: 1500.0})

    def test_every_series_leaves_the_target_s_document_as_in_an_input_handover(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        writer.write_solved_network(parent, _solved(store, {_GAS_P: (30.0, 40.0)}), target)

        tags = {
            attribute: (parameter.get("form"), parameter.get("length"), "values" in parameter)
            for attribute, parameter in _list_parameters(target).items()
        }
        assert tags == {"p": ("parquet", 2, False), "p_max_pu": ("parquet", 2, False)}

    def test_a_solved_series_naming_a_component_the_parent_lacks_is_left_out(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        solved = _solved(store, {_GAS_P: (30.0, 40.0), _GHOST_P: (1.0, 2.0)})

        writer.write_solved_network(parent, solved, target)

        assert _GHOST_P not in _read_rows(target)

    def test_the_parent_s_own_results_give_way_to_the_solve_s(
        self,
        networks: JsonNetworkWarehouse,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        _solve_the_stored_network(networks, store, (5.0, 6.0))
        solved_parent = _handover(store, "workflow-run/run-7/load")
        networks.write_handover(KEY, solved_parent, VersionId.LATEST)

        writer.write_solved_network(solved_parent, _solved(store, {_GAS_P: (30.0, 40.0)}), target)

        assert _read_rows(target)[_GAS_P] == [30.0, 40.0]

    def test_the_target_is_a_parent_a_later_solve_can_read(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        writer.write_solved_network(parent, _solved(store, {_GAS_P: (30.0, 40.0)}), target)
        later = _handover(store, "workflow-run/run-7/solve-again")

        writer.write_solved_network(target, _solved(store, {_GAS_P: (50.0, 60.0)}), later)

        assert _read_rows(later) == {_GAS_P: [50.0, 60.0], _GAS_P_MAX_PU: [0.1, 0.2]}

    def test_a_write_that_fails_leaves_no_target(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        # The parent's series go missing after its topology was read, so the series copy
        # fails once the target's topology is already written.
        parent.series.discard()

        with pytest.raises(duckdb.IOException):
            writer.write_solved_network(parent, _solved(store, {_GAS_P: (30.0, 40.0)}), target)

        assert not store.exists(ObjectKey("workflow-run/run-7/solve/topology.json"))
        assert not store.exists(ObjectKey("workflow-run/run-7/solve/series.parquet"))


def _solved_with_a_changed_input(store: InMemoryObjectStore) -> NetworkHandover:
    """Dispatch as a series, and ``p_max_pu`` fixed to a constant in place of the parent's
    series."""
    changed = Parameter(attribute="p_max_pu", values=(0.7,), value_kind=ValueKind.CONSTANT)
    return write_solved_handover(
        _handover(store, "handover/job-1/1/output"),
        metadata={OBJECTIVE: 1500.0},
        timesteps=TIMESTEPS,
        statics=[
            {
                "component_type": "generator",
                "component_name": "gas",
                **changed.model_dump(mode="json"),
            }
        ],
        series={_GAS_P: (30.0, 40.0)},
    )


class TestWritingASolvedNetworkThatTakesItsChangedInputs:
    def test_the_target_holds_the_changed_input_beside_the_solved_series(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        # Act
        writer.write_solved_network(
            parent, _solved_with_a_changed_input(store), target, takes_changed_inputs=True
        )

        # Assert
        gas = read_topology(target)["components"][0]
        assert (gas["p_max_pu"], _read_rows(target)) == (0.7, {_GAS_P: [30.0, 40.0]})

    def test_the_target_reports_the_solve_s_status_and_metadata(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        # Act
        writer.write_solved_network(
            parent, _solved_with_a_changed_input(store), target, takes_changed_inputs=True
        )

        # Assert
        document = read_topology(target)
        assert (document["status"], document["metadata"]) == ("succeeded", {OBJECTIVE: 1500.0})

    def test_an_output_constant_of_a_solve_naming_no_framework_is_kept(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        # Arrange
        dispatch = Parameter(attribute="p", values=(5.0,), value_kind=ValueKind.CONSTANT)
        solved = write_solved_handover(
            _handover(store, "handover/job-1/1/output"),
            metadata={OBJECTIVE: 1500.0},
            timesteps=TIMESTEPS,
            statics=[
                {
                    "component_type": "generator",
                    "component_name": "gas",
                    **dispatch.model_dump(mode="json"),
                }
            ],
        )

        # Act
        writer.write_solved_network(parent, solved, target, takes_changed_inputs=True)

        # Assert
        assert _list_parameters(target)["p"]["values"] == [5.0]

    def test_without_the_flag_the_target_keeps_the_parent_s_input(
        self,
        parent: NetworkHandover,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        # Act
        writer.write_solved_network(parent, _solved_with_a_changed_input(store), target)

        # Assert
        assert _read_rows(target) == {_GAS_P: [30.0, 40.0], _GAS_P_MAX_PU: [0.1, 0.2]}


class TestWritingANetworkWithoutResults:
    def test_the_target_holds_the_parent_s_inputs(
        self, parent: NetworkHandover, target: NetworkHandover, writer: SolvedNetworkWriter
    ) -> None:
        writer.write_network_without_results(parent, target, NetworkStatus.INFEASIBLE)

        assert _read_rows(target) == {_GAS_P_MAX_PU: [0.1, 0.2]}

    def test_the_target_reports_the_status_it_is_given(
        self, parent: NetworkHandover, target: NetworkHandover, writer: SolvedNetworkWriter
    ) -> None:
        writer.write_network_without_results(parent, target, NetworkStatus.INFEASIBLE)

        assert read_topology(target)["status"] == "infeasible"

    def test_the_parent_s_results_are_dropped(
        self,
        networks: JsonNetworkWarehouse,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        writer: SolvedNetworkWriter,
    ) -> None:
        _solve_the_stored_network(networks, store, (5.0, 6.0))
        solved_parent = _handover(store, "workflow-run/run-7/load")
        networks.write_handover(KEY, solved_parent, VersionId.LATEST)

        writer.write_network_without_results(solved_parent, target, NetworkStatus.INFEASIBLE)

        assert (set(_read_rows(target)), read_topology(target)["metadata"]) == (
            {_GAS_P_MAX_PU},
            {},
        )


def test_the_metadata_of_a_handover_is_read_from_its_topology(
    store: InMemoryObjectStore,
) -> None:
    solved = _solved(store, {_GAS_P: (30.0, 40.0)})

    assert read_handover_metadata(solved) == {OBJECTIVE: 1500.0}


def _network_in_memory() -> NetworkModel:
    """Two components, each with a series, so a read that loses one cannot pass."""
    network = _input_network()
    coal = ComponentModel(name="coal", component_type="generator")
    network.add_or_replace(coal)
    coal.set_parameter(Parameter(attribute="p_max_pu", values=(0.7, 0.8)), capable=CAPABLE)
    return network


class TestWritingANetworkHeldInMemory:
    def test_the_network_reads_back_as_it_was_written(
        self, target: NetworkHandover, limits: DuckdbLimits
    ) -> None:
        write_network_handover(_network_in_memory(), target, limits)

        assert read_network_handover(target, limits) == _network_in_memory()

    def test_every_series_leaves_the_document_as_in_an_input_handover(
        self, target: NetworkHandover, limits: DuckdbLimits
    ) -> None:
        write_network_handover(_network_in_memory(), target, limits)

        assert _read_rows(target) == {_GAS_P_MAX_PU: [0.1, 0.2], _COAL_P_MAX_PU: [0.7, 0.8]}
        assert {
            (parameter["component_name"], parameter.get("form"), "values" in parameter)
            for parameter in read_topology(target)["parameters"]
        } == {("gas", "parquet", False), ("coal", "parquet", False)}

    def test_the_handover_is_a_parent_a_solve_can_read(
        self,
        target: NetworkHandover,
        store: InMemoryObjectStore,
        limits: DuckdbLimits,
        writer: SolvedNetworkWriter,
    ) -> None:
        written = _handover(store, "workflow-run/run-7/raise-loop/1/solve/input")
        write_network_handover(_network_in_memory(), written, limits)

        writer.write_solved_network(written, _solved(store, {_GAS_P: (30.0, 40.0)}), target)

        assert _read_rows(target) == {
            _GAS_P: [30.0, 40.0],
            _GAS_P_MAX_PU: [0.1, 0.2],
            _COAL_P_MAX_PU: [0.7, 0.8],
        }

    def test_a_write_that_fails_leaves_no_objects(
        self, target: NetworkHandover, store: InMemoryObjectStore, tmp_path: Path
    ) -> None:
        # The series write fails once the topology is written: DuckDB cannot make its
        # temporary folder where a file stands.
        blocked = tmp_path / "blocked"
        blocked.write_text("", encoding="utf-8")

        with pytest.raises(OSError):
            write_network_handover(_network_in_memory(), target, DuckdbLimits(2**30, blocked))

        assert not store.exists(ObjectKey("workflow-run/run-7/solve/topology.json"))


def test_a_solved_target_reads_back_with_its_status_metadata_and_results(
    parent: NetworkHandover,
    target: NetworkHandover,
    store: InMemoryObjectStore,
    limits: DuckdbLimits,
    writer: SolvedNetworkWriter,
) -> None:
    writer.write_solved_network(parent, _solved(store, {_GAS_P: (30.0, 40.0)}), target)

    solved = read_network_handover(target, limits)

    assert (solved.status, solved.metadata) == (NetworkStatus.SUCCEEDED, {OBJECTIVE: 1500.0})
    gas = ComponentKey(component_type="generator", name="gas")
    np.testing.assert_array_equal(solved.find_value(gas, "p"), (30.0, 40.0))


class _WindowsLikeObjectStore(InMemoryObjectStore):
    """Refuses to replace an object that a stream still reads, as ``os.replace`` does on
    Windows."""

    def __init__(self) -> None:
        super().__init__()
        self._reads: list[tuple[ObjectKey, io.BytesIO]] = []

    def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream:
        with super().open_for_read_seekable(key) as held:
            stream = io.BytesIO(held.read())
        self._reads.append((key, stream))
        return stream

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        with super().open_for_write(key) as stream:
            yield stream
            if self._is_open_for_read(key):
                raise PermissionError(5, "Access is denied")

    def _is_open_for_read(self, key: ObjectKey) -> bool:
        return any(read == key and not stream.closed for read, stream in self._reads)


_RUN_VALUES = ObjectKey("workflow-run/run-7/solve/run_values.parquet")


def test_run_values_written_back_to_the_handover_they_were_read_from_are_kept(
    limits: DuckdbLimits,
) -> None:
    # Arrange
    store = _WindowsLikeObjectStore()
    handover = NetworkHandover(
        store,
        topology=ObjectKey("workflow-run/run-7/solve/topology.json"),
        series=ObjectKey("workflow-run/run-7/solve/series.parquet"),
        run_values=_RUN_VALUES,
    )
    with store.open_for_write(_RUN_VALUES) as written:
        written.write(b"run values")
    run_values = find_handover_run_values(handover, limits)

    # Act
    write_handover_run_values(run_values, handover)

    # Assert
    with store.open_for_read_seekable(_RUN_VALUES) as stream:
        assert stream.read() == b"run values"
