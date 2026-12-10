"""A run's inputs change, alone or beside its results, against each adapter.

600 timesteps is past the 512 values a stored version keeps in its document, so the long
network's series sit in parquet and the short network's in the document.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import duckdb
import pytest
from tz_ps_datawarehouse import InputsChange, NetworkWarehouse, ProjectWarehouse, SolveResult
from tz_ps_datawarehouse.adapters.outbound._handover_codec import read_topology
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
    SeriesSupport,
    ValueKind,
    ValueType,
    VersionId,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

FRAMEWORK = "inputs_fw"

KEY = NetworkKey(project="acme", name="baseline")

RUN = "run-1"

ATTEMPT = "job-1"

CAPABLE = frozenset({"p", "p_max_pu", "p_nom", "p_nom_opt"})

LONG = 600


def _parameter_type(name: str, *, is_output: bool, support: SeriesSupport) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=support,
        display_name=name,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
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
                parameter_types=(
                    _parameter_type("p", is_output=True, support=SeriesSupport.OPTIONAL),
                    _parameter_type("p_nom_opt", is_output=True, support=SeriesSupport.NONE),
                    _parameter_type("p_max_pu", is_output=False, support=SeriesSupport.OPTIONAL),
                    _parameter_type("p_nom", is_output=False, support=SeriesSupport.NONE),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_GeneratorOnlyFramework())


def _ramp(count: int, scale: float) -> tuple[float, ...]:
    return tuple(scale * index for index in range(count))


def _solved_network(count: int) -> NetworkModel:
    """Two generators, each with an input series, a constant and one solve's outputs. The
    status and the metadata go on last: adding a component clears them."""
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
            Parameter(attribute="p_max_pu", values=_ramp(count, 1.0)), capable=CAPABLE
        )
        generator.set_parameter(
            Parameter(attribute="p_nom", values=(50.0,), value_kind=ValueKind.CONSTANT),
            capable=CAPABLE,
        )
        generator.set_parameter(
            Parameter(attribute="p_nom_opt", values=(70.0,), value_kind=ValueKind.CONSTANT),
            capable=CAPABLE,
        )
        generator.set_parameter(
            Parameter(attribute="p", values=_ramp(count, -1.0)), capable=CAPABLE
        )
    network.status = NetworkStatus.SUCCEEDED
    network.metadata = {"objective": 1234.5}
    return network


def _constant(component: str, attribute: str, value: float) -> dict[str, Any]:
    parameter = Parameter(attribute=attribute, values=(value,), value_kind=ValueKind.CONSTANT)
    return {
        "component_type": "Generator",
        "component_name": component,
        **parameter.model_dump(mode="json"),
    }


@pytest.fixture(params=[3, LONG], ids=["inline", "parquet"])
def count(request: pytest.FixtureRequest) -> int:
    held: int = request.param
    return held


@pytest.fixture()
def warehouse(
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    record_run: Callable[[str], None],
    count: int,
) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_solved_network(count), "create network")
    record_run(RUN)
    return networks


def _change(
    warehouse: NetworkWarehouse,
    build_solved_handover: Callable[..., Any],
    count: int,
    *,
    attempt: str = ATTEMPT,
) -> VersionId:
    """What a fix method's solve writes: two changed inputs of ``gas``, beside an output
    series and an output constant that the change must not take."""
    solved = build_solved_handover(
        {"p_max_pu": _ramp(count, 0.5), "p": _ramp(count, 9.0)},
        framework_name=FRAMEWORK,
        status=NetworkStatus.SUCCEEDED,
        metadata={"objective": 1.0},
        statics=[_constant("gas", "p_nom", 80.0), _constant("gas", "p_nom_opt", 99.0)],
        prefix=f"handover/{attempt}/output",
    )
    parent = warehouse.get_record(KEY).version.version_id
    info = warehouse.update(
        KEY,
        InputsChange(RunAttempt(run_id=RUN, attempt_id=attempt), solved.handover),
        "fixed by run",
        parent_version_id=parent,
    )
    return info.version_id


def _find_generator(network: NetworkModel, component: str) -> ComponentModel:
    held = network.find_component(
        ComponentModel(name=component, component_type="Generator").component_key
    )
    assert held is not None
    return held


def _values_of(network: NetworkModel, component: str) -> dict[str, tuple[float, ...]]:
    """Each parameter, and each number its component holds as a field."""
    held = _find_generator(network, component)
    fields = {
        attribute: (float(value),)
        for attribute, value in held.metadata.items()
        if isinstance(value, (int, float))
    }
    return {
        **fields,
        **{parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters},
    }


@pytest.mark.usefixtures("needs_series")
class TestAnInputsChange:
    def test_the_version_holds_the_changed_inputs(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Act
        version_id = _change(warehouse, build_solved_handover, count)

        # Assert
        changed = _values_of(warehouse.get_version(KEY, version_id=version_id).network, "gas")
        assert changed["p_max_pu"] == _ramp(count, 0.5)
        assert changed["p_nom"] == (80.0,)

    def test_a_changed_constant_is_a_field_of_its_component(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Act
        version_id = _change(warehouse, build_solved_handover, count)

        # Assert
        gas = _find_generator(warehouse.get_version(KEY, version_id=version_id).network, "gas")
        assert gas.metadata["p_nom"] == 80.0
        assert "p_nom" not in {parameter.attribute for parameter in gas.parameters}

    def test_an_input_the_solve_did_not_write_is_the_parents(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Act
        version_id = _change(warehouse, build_solved_handover, count)

        # Assert
        kept = _values_of(warehouse.get_version(KEY, version_id=version_id).network, "wind")
        assert kept == {"p_max_pu": _ramp(count, 1.0), "p_nom": (50.0,)}

    def test_the_version_holds_no_results(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Act
        version_id = _change(warehouse, build_solved_handover, count)

        # Assert
        network = warehouse.get_version(KEY, version_id=version_id).network
        assert network.status is NetworkStatus.NOT_RUN
        assert network.metadata == {}
        assert set(_values_of(network, "gas")) == {"p_max_pu", "p_nom"}

    def test_the_version_names_the_run_that_wrote_it(
        self,
        warehouse: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        count: int,
        keeps_every_version: bool,
    ) -> None:
        # Act
        version_id = _change(warehouse, build_solved_handover, count)

        # Assert
        record = warehouse.get_record(KEY, version_id=version_id)
        assert record.version.authoring_run_id == (RUN if keeps_every_version else None)
        assert record.version.status is NetworkStatus.NOT_RUN

    def test_a_replayed_publish_answers_the_version_it_wrote(
        self,
        warehouse: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        count: int,
        keeps_every_version: bool,
    ) -> None:
        # Arrange
        first = _change(warehouse, build_solved_handover, count)

        # Act
        replayed = _change(warehouse, build_solved_handover, count)

        # Assert
        if not keeps_every_version:
            assert len(warehouse.list_versions(KEY)) == 1
            return
        assert replayed == first
        assert len(warehouse.list_versions(KEY, run_id=RUN)) == 1

    def test_it_must_name_the_parent_its_run_read(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        solved = build_solved_handover(framework_name=FRAMEWORK)

        # Act
        with pytest.raises(ValueError, match="parent_version_id"):
            warehouse.update(
                KEY, InputsChange(RunAttempt(run_id=RUN, attempt_id=ATTEMPT), solved.handover), "x"
            )

        # Assert
        assert len(warehouse.list_versions(KEY)) == 1

    def test_an_output_of_a_solve_naming_no_framework_reaches_no_later_handover(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Arrange
        solved = build_solved_handover(
            {"p": _ramp(count, 9.0)},
            framework_name="",
            statics=[_constant("gas", "p_nom", 80.0), _constant("gas", "p_nom_opt", 99.0)],
        )
        parent = warehouse.get_record(KEY).version.version_id
        written = warehouse.update(
            KEY,
            InputsChange(RunAttempt(run_id=RUN, attempt_id=ATTEMPT), solved.handover),
            "fixed by run",
            parent_version_id=parent,
        )
        target = NetworkHandover(
            InMemoryObjectStore(),
            topology=ObjectKey("later/topology.json"),
            series=ObjectKey("later/series.parquet"),
        )

        # Act
        warehouse.write_handover(KEY, target, written.version_id)

        # Assert
        assert {
            (parameter["component_name"], parameter["attribute"])
            for parameter in read_topology(target)["parameters"]
            if parameter["attribute"] in {"p", "p_nom_opt"}
        } == set()
        assert ("gas", "p") not in _read_series_names(target)


def _solve(
    warehouse: NetworkWarehouse,
    build_solved_handover: Callable[..., Any],
    count: int,
    *,
    takes_changed_inputs: bool,
    framework_name: str = FRAMEWORK,
) -> VersionId:
    """What a solve that fixed its optima writes: two changed inputs of ``gas`` beside its
    results, an output series and an output constant."""
    solved = build_solved_handover(
        {"p_max_pu": _ramp(count, 0.5), "p": _ramp(count, 9.0)},
        framework_name=framework_name,
        status=NetworkStatus.SUCCEEDED,
        metadata={"objective": 1.0},
        statics=[_constant("gas", "p_nom", 80.0), _constant("gas", "p_nom_opt", 99.0)],
        prefix=f"handover/{ATTEMPT}/output",
    )
    parent = warehouse.get_record(KEY).version.version_id
    info = warehouse.update(
        KEY,
        SolveResult(
            RunAttempt(run_id=RUN, attempt_id=ATTEMPT),
            solved.handover,
            takes_changed_inputs=takes_changed_inputs,
        ),
        "results and fixed inputs",
        parent_version_id=parent,
    )
    return info.version_id


@pytest.mark.usefixtures("needs_series")
class TestASolveTakingItsChangedInputs:
    def test_the_version_holds_the_changed_inputs_beside_the_results(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Act
        version_id = _solve(warehouse, build_solved_handover, count, takes_changed_inputs=True)

        # Assert
        network = warehouse.get_version(KEY, version_id=version_id).network
        assert _values_of(network, "gas") == {
            "p_max_pu": _ramp(count, 0.5),
            "p_nom": (80.0,),
            "p_nom_opt": (99.0,),
            "p": _ramp(count, 9.0),
        }

    def test_the_version_holds_the_solve_s_status_and_metadata(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Act
        version_id = _solve(warehouse, build_solved_handover, count, takes_changed_inputs=True)

        # Assert
        network = warehouse.get_version(KEY, version_id=version_id).network
        assert (network.status, network.metadata) == (NetworkStatus.SUCCEEDED, {"objective": 1.0})

    def test_a_changed_constant_is_a_field_of_its_component(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Act
        version_id = _solve(warehouse, build_solved_handover, count, takes_changed_inputs=True)

        # Assert
        gas = _find_generator(warehouse.get_version(KEY, version_id=version_id).network, "gas")
        assert gas.metadata["p_nom"] == 80.0
        assert "p_nom" not in {parameter.attribute for parameter in gas.parameters}

    def test_an_input_the_solve_did_not_write_is_the_parents(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Act
        version_id = _solve(warehouse, build_solved_handover, count, takes_changed_inputs=True)

        # Assert
        kept = _values_of(warehouse.get_version(KEY, version_id=version_id).network, "wind")
        assert kept == {"p_max_pu": _ramp(count, 1.0), "p_nom": (50.0,)}

    def test_a_solve_naming_no_framework_keeps_its_output_constant_beside_its_inputs(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Act
        version_id = _solve(
            warehouse, build_solved_handover, count, takes_changed_inputs=True, framework_name=""
        )

        # Assert
        gas = _values_of(warehouse.get_version(KEY, version_id=version_id).network, "gas")
        assert (gas["p_nom"], gas["p_nom_opt"]) == ((80.0,), (99.0,))

    def test_without_the_flag_a_changed_constant_input_is_not_taken(
        self, warehouse: NetworkWarehouse, build_solved_handover: Callable[..., Any], count: int
    ) -> None:
        # Act
        version_id = _solve(warehouse, build_solved_handover, count, takes_changed_inputs=False)

        # Assert
        gas = _values_of(warehouse.get_version(KEY, version_id=version_id).network, "gas")
        assert (gas["p_nom"], gas["p_nom_opt"]) == ((50.0,), (99.0,))


def _read_series_names(handover: NetworkHandover) -> set[tuple[str, str]]:
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        found = connection.execute(
            f"SELECT DISTINCT component_name, attribute FROM read_parquet('{SERIES_URL}')"
        ).fetchall()
    return {(str(name), str(attribute)) for name, attribute in found}
