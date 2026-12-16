"""The two operations that put a solve's numbers through an object store: the input
handover the warehouse writes, and the version it authors from the output one.

The framework here declares one output attribute and one input attribute, which is the
only thing the warehouse needs to tell a parent version's results from its inputs.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import SolveResult
from tz_ps_datawarehouse.adapters.outbound._handover_codec import read_topology
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import json_network_warehouse
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_datawarehouse.errors import NetworkNotFoundError, VersionNotFoundError
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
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
    SeriesIdentity,
    SeriesSupport,
    ValueType,
    VersionId,
    VersionInfo,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import NetworkHandover, ObjectNotFoundError
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

FRAMEWORK = "solving_fw"

KEY = NetworkKey(project="acme", name="baseline")

RUN = "run-1"

ATTEMPT = "job-1"

CAPABLE = frozenset({"p", "p_max_pu"})

_GAS_P = SeriesIdentity("generator", "gas", "p")

_GHOST = SeriesIdentity("widget", "thing", "p")


def _solved_handover(series: dict[SeriesIdentity, tuple[float, ...]]) -> NetworkHandover:
    prefix = "handover/job-1/0/output"
    return write_solved_handover(_handover(InMemoryObjectStore(), prefix), series=series)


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


class _SolvingFramework(Framework):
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


@pytest.fixture()
def framework() -> Framework:
    return Framework.register(_SolvingFramework())


@pytest.fixture()
def networks(tmp_path: Path) -> JsonNetworkWarehouse:
    return JsonNetworkWarehouse(tmp_path)


@pytest.fixture()
def stored(networks: JsonNetworkWarehouse, tmp_path: Path) -> JsonNetworkWarehouse:
    JsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    networks.add(_input_network(), "create network")
    return networks


def _input_network(inputs: tuple[float, ...] = (0.1, 0.2)) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(len(inputs))),
    )
    generator = ComponentModel(name="gas", component_type="generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p_max_pu", values=inputs), capable=CAPABLE)
    return network


def _handover(
    store: InMemoryObjectStore, prefix: str = "handover/job-1/0/input"
) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey(f"{prefix}/topology.json"),
        series=ObjectKey(f"{prefix}/series.parquet"),
    )


def _published(
    stored: JsonNetworkWarehouse,
    handover: NetworkHandover,
    parent: VersionId,
    attempt: str = ATTEMPT,
) -> VersionInfo:
    return stored.update(
        KEY,
        SolveResult(RunAttempt(run_id=RUN, attempt_id=attempt), handover),
        "results",
        parent_version_id=parent,
    )


def _rewrite_the_status(handover: NetworkHandover, status: str) -> None:
    document = read_topology(handover)
    document["status"] = status
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))


def _series_of(network: NetworkModel, attribute: str) -> tuple[float, ...] | None:
    held = network.find_component(
        ComponentModel(name="gas", component_type="generator").component_key
    )
    assert held is not None
    found = {parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters}
    return found.get(attribute)


class TestWritingTheInputHandover:
    def test_it_writes_both_objects(
        self, stored: JsonNetworkWarehouse, framework: Framework
    ) -> None:
        store = InMemoryObjectStore()
        handover = _handover(store)

        stored.write_handover(KEY, handover, version_id=VersionId.LATEST)

        assert store.exists(ObjectKey("handover/job-1/0/input/topology.json"))
        assert store.exists(ObjectKey("handover/job-1/0/input/series.parquet"))

    def test_the_topology_keeps_the_structure_and_loses_the_series(
        self, stored: JsonNetworkWarehouse, framework: Framework
    ) -> None:
        handover = _handover(InMemoryObjectStore())

        stored.write_handover(KEY, handover, version_id=VersionId.LATEST)

        document = read_topology(handover)
        assert [component["name"] for component in document["components"]] == ["gas"]
        assert "values" not in document["parameters"][0]

    @pytest.mark.parametrize(
        "length",
        [DEFAULT_MAX_INLINE_SERIES_LENGTH + 1, 2],
        ids=["the version keeps it as parquet", "the version keeps it inline"],
    )
    def test_every_input_number_reaches_the_handover(
        self, stored: JsonNetworkWarehouse, framework: Framework, length: int
    ) -> None:
        values = tuple(float(index) for index in range(length))
        stored.update(KEY, _input_network(values), "the input the solve reads")
        handover = _handover(InMemoryObjectStore())

        stored.write_handover(KEY, handover, version_id=VersionId.LATEST)

        assert _handover_values(handover) == list(values)

    def test_an_unknown_network_is_refused(
        self, networks: JsonNetworkWarehouse, framework: Framework
    ) -> None:
        with pytest.raises(NetworkNotFoundError):
            networks.write_handover(
                KEY, _handover(InMemoryObjectStore()), version_id=VersionId.LATEST
            )

    def test_an_unknown_version_is_refused(
        self, stored: JsonNetworkWarehouse, framework: Framework
    ) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.write_handover(
                KEY, _handover(InMemoryObjectStore()), version_id=VersionId("nope")
            )

    def test_a_write_that_raises_leaves_no_object_behind(
        self, stored: JsonNetworkWarehouse, framework: Framework, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A write through the handover commits when its stream closes, so the object
        this leaves behind would otherwise read as a whole one."""
        store = InMemoryObjectStore()
        handover = _handover(store)

        def _fail_once_the_topology_is_written(
            written: NetworkHandover, *args: Any, **kwargs: Any
        ) -> None:
            with written.open_topology_for_write() as stream:
                stream.write(b'{"half": "a document"}')
            raise RuntimeError("the disk went away")

        monkeypatch.setattr(
            json_network_warehouse, "write_both_objects", _fail_once_the_topology_is_written
        )

        with pytest.raises(RuntimeError):
            stored.write_handover(KEY, handover, version_id=VersionId.LATEST)

        assert not store.exists(ObjectKey("handover/job-1/0/input/topology.json"))
        assert not store.exists(ObjectKey("handover/job-1/0/input/series.parquet"))


class TestAuthoringTheVersionASolveProduced:
    def test_the_solved_series_reads_back_whole(
        self,
        stored: JsonNetworkWarehouse,
        framework: Framework,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        parent = stored.get_version(KEY).version.version_id
        solved = build_solved_handover(
            {"p": (5.0, 6.0)}, component="gas", component_type="generator"
        )

        info = _published(stored, solved.handover, parent)

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert _series_of(read, "p") == (5.0, 6.0)

    def test_the_input_series_survives(
        self,
        stored: JsonNetworkWarehouse,
        framework: Framework,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        parent = stored.get_version(KEY).version.version_id
        solved = build_solved_handover(
            {"p": (5.0, 6.0)}, component="gas", component_type="generator"
        )

        info = _published(stored, solved.handover, parent)

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert _series_of(read, "p_max_pu") == (0.1, 0.2)

    def test_it_does_not_hold_the_outputs_of_the_parent_version(
        self,
        stored: JsonNetworkWarehouse,
        framework: Framework,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        """The parent already carries a previous solve's ``p``. Left in place the
        document would hold that attribute twice, and the older numbers would win."""
        first = build_solved_handover(
            {"p": (1.0, 2.0)}, component="gas", component_type="generator"
        )
        _published(stored, first.handover, stored.get_version(KEY).version.version_id)
        second = build_solved_handover(
            {"p": (5.0, 6.0)},
            component="gas",
            component_type="generator",
            prefix="handover/job-2/0/output",
        )

        info = _published(
            stored, second.handover, stored.get_version(KEY).version.version_id, attempt="job-2"
        )

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert _series_of(read, "p") == (5.0, 6.0)

    def test_the_status_comes_from_the_handover(
        self,
        stored: JsonNetworkWarehouse,
        framework: Framework,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        solved = build_solved_handover(status=NetworkStatus.INFEASIBLE)

        info = _published(stored, solved.handover, stored.get_version(KEY).version.version_id)

        assert info.status is NetworkStatus.INFEASIBLE

    def test_the_network_level_metadata_comes_from_the_handover(
        self,
        stored: JsonNetworkWarehouse,
        framework: Framework,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        solved = build_solved_handover(metadata={"objective": 1234.5})

        info = _published(stored, solved.handover, stored.get_version(KEY).version.version_id)

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert read.metadata == {"objective": 1234.5}

    def test_a_status_the_handover_invented_is_refused_before_anything_is_written(
        self,
        stored: JsonNetworkWarehouse,
        framework: Framework,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # The stored version is replaced and the parent's series swept before the status
        # would otherwise be read, so an unknown one must not get that far.
        solved = build_solved_handover()
        _rewrite_the_status(solved.handover, "a status no enum holds")
        current = stored.get_version(KEY).version.version_id

        with pytest.raises(ValueError):
            _published(stored, solved.handover, current)

        assert stored.get_version(KEY).version.version_id == current

    def test_an_output_for_a_component_the_parent_dropped_is_not_published(
        self,
        stored: JsonNetworkWarehouse,
        framework: Framework,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # An edit can remove a component while the solve runs, so the handover names one
        # the parent has not got. _add_parameters raises on such a parameter, so
        # publishing it makes every later read of the version fail.
        stale = {
            "component_type": "generator",
            "component_name": "a_generator_that_went_away",
            "attribute": "p",
            "values": [7.0],
            "form": "inline",
        }
        solved = build_solved_handover(statics=[stale], framework_name=FRAMEWORK)

        info = _published(stored, solved.handover, stored.get_version(KEY).version.version_id)

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert read.find_component_type("generator") is not None
        assert [component.name for component in read.components] == ["gas"]

    def test_a_failed_publish_leaves_the_handover_where_it_was(
        self,
        stored: JsonNetworkWarehouse,
        framework: Framework,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        """A publish that failed is retried, and a fork publishes what the first solve
        wrote without solving again."""
        solved = build_solved_handover(
            {"p": (5.0, 6.0)}, component="gas", component_type="generator"
        )
        parent = stored.get_version(KEY).version.version_id
        with pytest.raises(NetworkNotFoundError):
            stored.update(
                NetworkKey(project="acme", name="gone"),
                SolveResult(RunAttempt(run_id=RUN, attempt_id=ATTEMPT), solved.handover),
                "results",
                parent_version_id=parent,
            )

        info = _published(stored, solved.handover, parent)

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert _series_of(read, "p") == (5.0, 6.0)

    def test_a_series_for_a_component_the_network_does_not_hold_is_left_out(
        self, stored: JsonNetworkWarehouse, framework: Framework
    ) -> None:
        """Kept, the version would name a component it does not hold, and every later
        read of the network would refuse to build a model from it."""
        solved = _solved_handover({_GHOST: (5.0, 6.0)})
        parent = stored.get_version(KEY).version.version_id

        info = _published(stored, solved, parent)

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert [component.name for component in read.components] == ["gas"]

    def test_the_series_of_the_components_it_does_hold_still_arrive(
        self, stored: JsonNetworkWarehouse, framework: Framework
    ) -> None:
        """Guards the test above, which a handover dropped whole would also satisfy."""
        solved = _solved_handover({_GHOST: (9.0, 9.0), _GAS_P: (5.0, 6.0)})
        parent = stored.get_version(KEY).version.version_id

        info = _published(stored, solved, parent)

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert _series_of(read, "p") == (5.0, 6.0)

    def test_a_handover_with_no_topology_is_refused(
        self, stored: JsonNetworkWarehouse, framework: Framework
    ) -> None:
        parent = stored.get_version(KEY).version.version_id

        with pytest.raises(ObjectNotFoundError):
            _published(stored, _handover(InMemoryObjectStore()), parent)


def _handover_values(handover: NetworkHandover) -> list[float]:
    import duckdb

    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        found = connection.execute(
            f"SELECT value FROM read_parquet('{SERIES_URL}') ORDER BY timestep_index"
        ).fetchall()
    return [float(row[0]) for row in found]


class TestAParentThatKeepsItsNumbersInParquet:
    """A stored document holds none of a long list's numbers. The version authored from
    it must copy them across, because the write then discards the parent's parquet."""

    LONG = tuple(float(index) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))

    @pytest.fixture()
    def parent(self, stored: JsonNetworkWarehouse, framework: Framework) -> JsonNetworkWarehouse:
        stored.update(KEY, _input_network(self.LONG), "a long input")
        return stored

    def _current(self, stored: JsonNetworkWarehouse) -> VersionId:
        return stored.get_record(KEY).version.version_id

    def test_the_input_handover_says_the_series_is_in_parquet(
        self, parent: JsonNetworkWarehouse
    ) -> None:
        handover = _handover(InMemoryObjectStore())

        parent.write_handover(KEY, handover, version_id=VersionId.LATEST)

        held = read_topology(handover)["parameters"][0]
        assert held["form"] == "parquet"
        assert held["length"] == len(self.LONG)

    def test_the_version_a_run_writes_keeps_every_input_number(
        self, parent: JsonNetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        solved = build_solved_handover(
            {"p": (5.0, 6.0)}, component="gas", component_type="generator"
        )

        info = _published(parent, solved.handover, self._current(parent))

        read = parent.get_version(KEY, version_id=info.version_id).network
        assert _series_of(read, "p_max_pu") == self.LONG

    def test_a_name_the_handover_also_supplies_is_held_once(
        self, parent: JsonNetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        """Both the parent and the handover hold p_max_pu. Kept from both, the version
        would hold twice the numbers its document claims."""
        supplied = tuple(value * 2 for value in self.LONG)
        solved = build_solved_handover(
            {"p_max_pu": supplied}, component="gas", component_type="generator"
        )

        info = _published(parent, solved.handover, self._current(parent))

        read = parent.get_version(KEY, version_id=info.version_id).network
        assert _series_of(read, "p_max_pu") == supplied

    def test_no_carried_number_becomes_a_python_object(
        self,
        parent: JsonNetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        written: dict[str, Any] = {}
        original = StoredSeries.write

        def _capture(
            dataset: StoredSeries,
            rows: Any,
            copy_from_update: Any = None,
            copy_from_previous_version: Any = None,
            group_plan: Any = None,
        ) -> None:
            written["rows"] = list(rows)
            written["copy_from_previous_version"] = copy_from_previous_version
            original(dataset, rows, copy_from_update, copy_from_previous_version, group_plan)

        monkeypatch.setattr(StoredSeries, "write", _capture)
        solved = build_solved_handover(
            {"p": (5.0, 6.0)}, component="gas", component_type="generator"
        )

        _published(parent, solved.handover, self._current(parent))

        assert written["rows"] == []
        assert written["copy_from_previous_version"].series == [("generator", "gas", "p_max_pu")]
