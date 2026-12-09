"""A run whose method writes inputs publishes a version of changed inputs and no results,
and a solve that fixed its optima publishes its changed inputs beside its results, proven
with a stub method through the real runner and publish."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

import pytest
import tz_ps_models.framework as framework_registry
from tz_ps_datawarehouse import (
    RunRequest,
    StorageConfig,
    WarehouseKind,
    build_solved_network_writer,
)
from tz_ps_models import (
    OBJECTIVE,
    RESULTS_RUN_ID,
    ComponentModel,
    ComponentType,
    Framework,
    MethodWrites,
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NetworkStatus,
    NewVersionTarget,
    Outcome,
    Parameter,
    ParameterType,
    RunMethod,
    SeriesIdentity,
    SeriesSupport,
    SolveOption,
    SolveOptions,
    SolveOptionType,
    StoredVersionInput,
    ValueKind,
    ValueType,
    build_fix_applied_key,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.values import MetadataValue
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import (
    FailureReason,
    HandoverSpace,
    RunHasNoResultsError,
    Runner,
    RunWroteNoResultsError,
    SolveError,
    SolverRegistry,
)
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_warehouse
from tz_ps_conductor.measures_backfill import MeasuresBackfill
from tz_ps_conductor.project import Project

_FRAMEWORK = "inputs-fw"

KEY = NetworkKey(project="acme", name="baseline")

TIMESTEPS = ("t0", "t1", "t2")

_CAPABLE = frozenset({"p", "p_max_pu", "p_nom"})


def _build_fix_option(name: str, *, default: bool = False) -> SolveOption:
    return SolveOption(
        name=name,
        value_type=SolveOptionType.BOOLEAN,
        default=default,
        description="Fixes once the solve succeeds.",
        writes_inputs=True,
    )


_SOLVE_OPTIONS = SolveOptions(
    options=(
        _build_fix_option("fix_capacities"),
        _build_fix_option("fix_dispatch"),
        _build_fix_option("fix_nothing"),
        _build_fix_option("fix_flagged"),
        _build_fix_option("fix_unnamed"),
        _build_fix_option("fix_blank"),
        _build_fix_option("fix_broken"),
        _build_fix_option("fix_nul"),
        _build_fix_option("fix_padded"),
        SolveOption(
            name="record_unticked",
            value_type=SolveOptionType.BOOLEAN,
            description="Records the dispatch fixed while its fix is not ticked.",
        ),
        SolveOption(
            name="note",
            value_type=SolveOptionType.BOOLEAN,
            description="Records a fix under an option that writes no inputs.",
        ),
        SolveOption(
            name="infeasible",
            value_type=SolveOptionType.BOOLEAN,
            description="Fails the solve.",
        ),
    )
)

_FIXED_BY_OPTION: dict[str, MetadataValue] = {
    "fix_capacities": "capacities",
    "fix_dispatch": "dispatch",
    "note": "notes",
    "fix_flagged": True,
    "fix_unnamed": "",
    "fix_blank": "   ",
    "fix_broken": "capacities\nand more",
    "fix_nul": "capa\x00cities",
    "fix_padded": " dispatch\n",
}
"""What the solver records it fixed for each option ticked, by default or by name;
``fix_nothing`` changed nothing, so it records nothing, and ``fix_flagged``,
``fix_unnamed``, ``fix_blank``, ``fix_broken`` and ``fix_nul`` record no noun a title
can carry."""

_METHODS = (
    RunMethod(
        name="solve", label="Solve", description="Solves the network.", options=_SOLVE_OPTIONS
    ),
    RunMethod(
        name="plan",
        label="Plan",
        description="Solves the network and fixes its capacities unless told not to.",
        options=SolveOptions(options=(_build_fix_option("fix_capacities", default=True),)),
    ),
    RunMethod(
        name="fix",
        label="Fix capacities",
        description="Fixes the capacities.",
        writes=MethodWrites.INPUTS,
        has_objective=False,
    ),
)


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=_FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
    )


class _FixingFramework(Framework):
    @property
    def name(self) -> str:
        return _FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="Generator",
                framework_name=_FRAMEWORK,
                url_token="generators",
                parameter_types=(
                    _parameter_type("p", is_output=True),
                    _parameter_type("p_max_pu", is_output=False),
                    _parameter_type("p_nom", is_output=False),
                ),
            ),
        )

    @property
    def methods(self) -> tuple[RunMethod, ...]:
        return _METHODS

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("a stub framework imports nothing")


def _build_constant(attribute: str, value: float) -> dict[str, Any]:
    constant = Parameter(attribute=attribute, values=(value,), value_kind=ValueKind.CONSTANT)
    return {
        "component_type": "Generator",
        "component_name": "gas",
        **constant.model_dump(mode="json"),
    }


class _FixingSolver:
    """``fix`` writes two changed inputs, and an output as a series and as a constant, which
    the version must not take; any other method writes results beside a changed ``p_nom``,
    and records a fix for each option of ``_FIXED_BY_OPTION`` ticked; ``plan`` records its
    capacities fixed whatever it is told. Its topology names no framework, as a solver's
    need not."""

    framework = _FRAMEWORK

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        if request.params.get("infeasible"):
            raise SolveError(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        if request.method != "fix":
            declared = {
                option.name: option.default
                for method in _METHODS
                if method.name == request.method
                for option in method.options.options
            }
            recorded = {
                build_fix_applied_key(option): fixed
                for option, fixed in _FIXED_BY_OPTION.items()
                if request.params.get(option, declared.get(option))
            }
            if request.method == "plan":
                recorded[build_fix_applied_key("fix_capacities")] = "capacities"
            if request.params.get("record_unticked"):
                recorded[build_fix_applied_key("fix_dispatch")] = "dispatch"
            return write_solved_handover(
                request.output_handover,
                metadata={OBJECTIVE: 1.0, **recorded},
                statics=[_build_constant("p_nom", 80.0)],
                series={SeriesIdentity("Generator", "gas", "p"): (1.0, 2.0, 3.0)},
            )
        return write_solved_handover(
            request.output_handover,
            statics=[_build_constant("p_nom", 80.0), _build_constant("p", 9.0)],
            series={
                SeriesIdentity("Generator", "gas", "p_max_pu"): (0.5, 0.5, 0.5),
                SeriesIdentity("Generator", "gas", "p"): (9.0, 9.0, 9.0),
            },
        )


@pytest.fixture(
    params=[WarehouseKind.GIT, WarehouseKind.NON_VERSIONED], ids=lambda kind: kind.value
)
def warehouse_kind(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> WarehouseKind:
    kind: WarehouseKind = request.param
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"warehouse_kind": kind.value}}))
    clear_dependencies()
    return kind


@pytest.fixture(autouse=True)
def fixing_framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    framework = _FixingFramework()
    monkeypatch.setitem(framework_registry._frameworks, framework.normalised_name, framework)
    return framework


@pytest.fixture
def runner(warehouse_kind: WarehouseKind, build_durable_runner: BuildDurableRunner) -> Runner:
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solvers.add_solver(_FixingSolver())
    return build_durable_runner(solvers)


def _store() -> NetworkRef:
    Project.create(KEY.project)
    network = NetworkModel(
        project_name=KEY.project, name=KEY.name, framework_name=_FRAMEWORK, timesteps=TIMESTEPS
    )
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=(1.0, 1.0, 1.0)), capable=_CAPABLE
    )
    generator.set_parameter(
        Parameter(attribute="p_nom", values=(50.0,), value_kind=ValueKind.CONSTANT),
        capable=_CAPABLE,
    )
    version = get_warehouse().networks.add(network, "create network")
    return NetworkRef(project=KEY.project, name=KEY.name, version_id=version.version_id)


def _run(
    runner: Runner, network: NetworkRef, method: str, params: dict[str, Any] | None = None
) -> str:
    run_id = runner.solve(
        RunRequest(
            method=method,
            input=StoredVersionInput(network=network),
            target=NewVersionTarget(),
            solve_params=params or {},
        )
    )
    runner.build_attempt_completion(run_id).future.result(timeout=TIMEOUT_SECONDS)
    return run_id


@pytest.fixture
def fix_run(runner: Runner) -> str:
    return _run(runner, _store(), "fix")


def _values_of(network: NetworkModel) -> dict[str, tuple[float, ...]]:
    """Each parameter, and each number the component holds as a field."""
    held = network.find_component(
        ComponentModel(name="gas", component_type="Generator").component_key
    )
    assert held is not None
    fields = {
        attribute: (float(value),)
        for attribute, value in held.metadata.items()
        if isinstance(value, (int, float))
    }
    return {
        **fields,
        **{parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters},
    }


def test_a_fix_run_writes_a_version_of_changed_inputs_and_no_results(
    runner: Runner, fix_run: str
) -> None:
    # Arrange
    run = runner.get_run(fix_run)
    assert runner.get_latest_job(fix_run).outcome == Outcome.build_success()
    assert run.output_version_id is not None

    # Act
    written = get_warehouse().networks.get_version(KEY, version_id=run.output_version_id)

    # Assert
    assert _values_of(written.network) == {"p_max_pu": (0.5, 0.5, 0.5), "p_nom": (80.0,)}
    assert written.network.status is NetworkStatus.NOT_RUN
    assert RESULTS_RUN_ID not in written.network.metadata
    assert (run.objective, run.solve_seconds) == (None, None)


@pytest.mark.parametrize(
    ("method", "title"), [("fix", "Fix capacities run of v1"), ("solve", "Solve run of v1")]
)
def test_a_run_s_version_is_titled_for_its_method_and_the_version_it_ran_and_names_the_run(
    runner: Runner, warehouse_kind: WarehouseKind, method: str, title: str
) -> None:
    # Arrange
    run_id = _run(runner, _store(), method)
    run = runner.get_run(run_id)
    assert run.output_version_id is not None

    # Act
    version = get_warehouse().networks.get_record(KEY, version_id=run.output_version_id).version

    # Assert
    if warehouse_kind is WarehouseKind.NON_VERSIONED:
        assert (version.title, version.authoring_run_id) == ("", None)
        return
    assert (version.title, version.description, version.authoring_run_id) == (
        title,
        f"Run {run_id}",
        run_id,
    )


def test_a_run_of_a_method_writing_results_still_writes_results(runner: Runner) -> None:
    # Act
    run_id = _run(runner, _store(), "solve")

    # Assert
    assert runner.get_result(run_id).attribute(OBJECTIVE) == 1.0


def test_reading_a_fix_run_s_results_raises_that_it_wrote_none(
    runner: Runner, fix_run: str
) -> None:
    # Act
    with pytest.raises(RunWroteNoResultsError) as refused:
        runner.get_result(fix_run)

    # Assert
    assert isinstance(refused.value, RunHasNoResultsError)
    assert refused.value.run_id == fix_run


@pytest.fixture
def backfill(runner: Runner, tmp_path: Path) -> MeasuresBackfill:
    writer = build_solved_network_writer(StorageConfig(root_path=str(tmp_path)))
    return MeasuresBackfill(runner, runner.solvers, HandoverSpace(InMemoryObjectStore(), writer))


def test_the_backfill_skips_a_fix_run(backfill: MeasuresBackfill, fix_run: str) -> None:
    # Act
    written = backfill.write_missing_measures(fix_run)

    # Assert
    assert (written.measures, written.failure) == ((), None)


def test_the_backfill_lists_no_fix_run_and_warns_of_none(
    backfill: MeasuresBackfill, fix_run: str, caplog: pytest.LogCaptureFixture
) -> None:
    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_conductor.measures_backfill"):
        listed = backfill.list_runs_missing_measures()

    # Assert
    assert listed == []
    assert not [record for record in caplog.records if fix_run in record.getMessage()]


def _read_output_version(runner: Runner, run_id: str) -> NetworkModel:
    run = runner.get_run(run_id)
    assert run.output_version_id is not None
    return get_warehouse().networks.get_version(KEY, version_id=run.output_version_id).network


def test_a_solve_that_fixed_its_capacities_writes_its_changed_inputs_beside_its_results(
    runner: Runner,
) -> None:
    # Act
    run_id = _run(runner, _store(), "solve", {"fix_capacities": True})

    # Assert
    written = _read_output_version(runner, run_id)
    assert _values_of(written) == {
        "p_max_pu": (1.0, 1.0, 1.0),
        "p_nom": (80.0,),
        "p": (1.0, 2.0, 3.0),
    }
    assert written.status is NetworkStatus.SUCCEEDED
    assert written.metadata[RESULTS_RUN_ID] == run_id


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"fix_nothing": True},
        {"note": True},
        {"fix_flagged": True},
        {"fix_unnamed": True},
        {"fix_blank": True},
        {"fix_broken": True},
        {"record_unticked": True},
    ],
    ids=[
        "unticked",
        "a-fix-that-changed-nothing",
        "a-record-of-no-fix-option",
        "a-record-that-is-not-text",
        "an-empty-record",
        "a-blank-record",
        "a-record-across-two-lines",
        "a-record-of-an-unticked-fix",
    ],
)
def test_a_solve_writes_only_its_results_unless_its_solver_recorded_a_fix_of_a_fix_option(
    runner: Runner, params: dict[str, Any]
) -> None:
    # Act
    run_id = _run(runner, _store(), "solve", params)

    # Assert
    assert _values_of(_read_output_version(runner, run_id)) == {
        "p_max_pu": (1.0, 1.0, 1.0),
        "p_nom": (50.0,),
        "p": (1.0, 2.0, 3.0),
    }


@pytest.mark.parametrize(
    ("params", "title"),
    [
        ({"fix_capacities": True}, "Solve run of v1, capacities fixed"),
        (
            {"fix_capacities": True, "fix_dispatch": True},
            "Solve run of v1, capacities and dispatch fixed",
        ),
        ({"fix_capacities": True, "fix_nothing": True}, "Solve run of v1, capacities fixed"),
        ({"fix_nothing": True}, "Solve run of v1"),
        ({"fix_capacities": True, "infeasible": True}, "Solve run of v1"),
        ({"fix_capacities": True, "fix_flagged": True}, "Solve run of v1, capacities fixed"),
        ({"fix_unnamed": True}, "Solve run of v1"),
        ({"fix_broken": True}, "Solve run of v1"),
        ({"fix_nul": True}, "Solve run of v1"),
        ({"fix_padded": True}, "Solve run of v1, dispatch fixed"),
        (
            {"fix_capacities": True, "record_unticked": True},
            "Solve run of v1, capacities fixed",
        ),
    ],
    ids=[
        "one-fix",
        "two-fixes",
        "a-fix-that-changed-nothing",
        "no-fix",
        "a-failed-run",
        "a-record-that-is-not-text",
        "an-empty-record",
        "a-record-across-two-lines",
        "a-record-holding-a-nul",
        "a-record-with-spaces-around-it",
        "a-record-of-an-unticked-fix",
    ],
)
def test_a_solve_s_version_is_titled_with_the_fixes_its_solver_recorded(
    runner: Runner, warehouse_kind: WarehouseKind, params: dict[str, Any], title: str
) -> None:
    # Act
    run_id = _run(runner, _store(), "solve", params)

    # Assert
    run = runner.get_run(run_id)
    assert run.output_version_id is not None
    version = get_warehouse().networks.get_record(KEY, version_id=run.output_version_id).version
    assert version.title == ("" if warehouse_kind is WarehouseKind.NON_VERSIONED else title)


def test_a_failed_solve_with_a_fix_ticked_takes_no_input(runner: Runner) -> None:
    # Act
    run_id = _run(runner, _store(), "solve", {"fix_capacities": True, "infeasible": True})

    # Assert
    written = _read_output_version(runner, run_id)
    assert (written.status, _values_of(written)) == (
        NetworkStatus.INFEASIBLE,
        {"p_max_pu": (1.0, 1.0, 1.0), "p_nom": (50.0,)},
    )


def test_a_fix_ticked_by_default_writes_its_changed_inputs_and_names_its_fix(
    runner: Runner, warehouse_kind: WarehouseKind
) -> None:
    # Act
    run_id = _run(runner, _store(), "plan")

    # Assert
    run = runner.get_run(run_id)
    assert run.output_version_id is not None
    version = get_warehouse().networks.get_record(KEY, version_id=run.output_version_id).version
    expected = (
        "" if warehouse_kind is WarehouseKind.NON_VERSIONED else "Plan run of v1, capacities fixed"
    )
    assert (_values_of(_read_output_version(runner, run_id))["p_nom"], version.title) == (
        (80.0,),
        expected,
    )


def test_a_fix_left_unticked_over_its_default_takes_no_input_and_names_no_fix(
    runner: Runner, warehouse_kind: WarehouseKind
) -> None:
    # Act
    run_id = _run(runner, _store(), "plan", {"fix_capacities": False})

    # Assert
    run = runner.get_run(run_id)
    assert run.output_version_id is not None
    version = get_warehouse().networks.get_record(KEY, version_id=run.output_version_id).version
    expected = "" if warehouse_kind is WarehouseKind.NON_VERSIONED else "Plan run of v1"
    assert (_values_of(_read_output_version(runner, run_id))["p_nom"], version.title) == (
        (50.0,),
        expected,
    )
