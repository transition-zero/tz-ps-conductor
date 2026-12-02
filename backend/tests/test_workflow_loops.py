from __future__ import annotations

import json
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    ComponentKey,
    HandoverKeys,
    NetworkRef,
    NetworkStatus,
    ObjectKey,
    StepRecord,
    StepStatus,
    WorkflowRunStatus,
)
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run, list_step_keys_and_statuses
from tz_ps_workflow import (
    LoopBody,
    LoopInput,
    Output,
    StepOutputNotKeptError,
    StepOutputNotRecordedError,
    Var,
    Workflow,
    WorkflowRun,
)
from tz_ps_workflow._step_outputs import OutputTypes, StepOutputs
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    SolveResult,
    check_predicate,
    load,
    save,
    solve,
    update_component,
)

from tz_ps_conductor.dependencies import get_object_store
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_HOURS = 24

_LOOP_SECONDS = 300.0

_GAS = ComponentKey(component_type="Generator", name="gas")


def _save_short_of_supply() -> None:
    """The proving network: one bus, 24 hours, a load that peaks at 100 MW, and one gas
    generator of 30 MW, so the first solve is infeasible."""
    Project.create("Demo")
    network = Network(name="short-of-supply", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    load_mw = [60.0 + 40.0 * (hour == 18) for hour in range(_HOURS)]
    network.add_component("Load", "demand", bus="bus", p_set=load_mw)
    network.add_component("Generator", "gas", bus="bus", p_nom=30.0, marginal_cost=50.0)
    network.save(title="v1")


def _build_raise_gas() -> Workflow:
    """The design's sample."""
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=20.0)
        .add_variable("max_passes", int, default=10)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_loop_until(
            "raise-loop",
            max_passes=Var("max_passes"),
            body=(
                LoopBody()
                .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
                .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
                .add_step(
                    "raise",
                    update_component,
                    LoopInput(),
                    "Generator",
                    "gas",
                    p_nom=Add(Var("step_mw")),
                )
            ),
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _run_raise_gas(**values: Any) -> WorkflowRun:
    base = NetworkRef(project="Demo", name="short-of-supply")
    return get_finished_run(
        _build_raise_gas().run(project=RUN_PROJECT, base=base, **values), seconds=_LOOP_SECONDS
    )


def _load_solved_pass(run: WorkflowRun, pass_number: int) -> Network:
    return Network.load_handover(_build_pass_handover_keys(run, pass_number))


def _build_pass_handover_keys(run: WorkflowRun, pass_number: int) -> HandoverKeys:
    prefix = f"workflow-run/{run.run_id}/raise-loop/{pass_number}/solve/output"
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"),
        series=ObjectKey(f"{prefix}/series.parquet"),
    )


def _write_record_naming(run: WorkflowRun, step_key: str, named: HandoverKeys) -> None:
    """The record of a step whose output is a network another step wrote."""
    record = json.dumps({"value": {"network": named.model_dump(mode="json")}})
    key = ObjectKey(f"workflow-run/{run.run_id}/{step_key}/recorded/output.json")
    with get_object_store().open_for_write(key) as stream:
        stream.write(record.encode("utf-8"))


def _read_gas_and_status(network: Network) -> tuple[object, NetworkStatus]:
    return network.model.find_value(_GAS, "p_nom"), network.model.status


def _get_step(run: WorkflowRun, step_key: str) -> StepRecord:
    return next(record for record in run.list_step_statuses() if record.step_key == step_key)


def test_the_passes_are_infeasible_at_30_50_70_and_90_mw_then_feasible_at_110_mw() -> None:
    # Arrange
    _save_short_of_supply()

    # Act
    run = _run_raise_gas()

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert [_read_gas_and_status(_load_solved_pass(run, number)) for number in range(1, 6)] == [
        (30.0, NetworkStatus.INFEASIBLE),
        (50.0, NetworkStatus.INFEASIBLE),
        (70.0, NetworkStatus.INFEASIBLE),
        (90.0, NetworkStatus.INFEASIBLE),
        (110.0, NetworkStatus.SUCCEEDED),
    ]
    solves = [step for step in list_step_keys_and_statuses(run) if step[0].endswith("/solve")]
    assert solves == [
        ("raise-loop/1/solve", StepStatus.INFEASIBLE),
        ("raise-loop/2/solve", StepStatus.INFEASIBLE),
        ("raise-loop/3/solve", StepStatus.INFEASIBLE),
        ("raise-loop/4/solve", StepStatus.INFEASIBLE),
        ("raise-loop/5/solve", StepStatus.SUCCEEDED),
    ]
    saved = Project.get("Demo").get_network("short-of-supply")
    assert saved.model.find_value(_GAS, "p_nom") == 110.0


def test_with_a_pass_limit_of_3_the_loop_ends_not_converged_and_keeps_its_last_pass() -> None:
    # Arrange
    _save_short_of_supply()

    # Act
    run = _run_raise_gas(max_passes=3)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.NOT_CONVERGED
    steps = list_step_keys_and_statuses(run)
    assert steps[2:] == [
        ("raise-loop", StepStatus.NOT_CONVERGED),
        ("raise-loop/1", StepStatus.INFEASIBLE),
        ("raise-loop/1/solve", StepStatus.INFEASIBLE),
        ("raise-loop/1/raise", StepStatus.SUCCEEDED),
        ("raise-loop/2", StepStatus.INFEASIBLE),
        ("raise-loop/2/solve", StepStatus.INFEASIBLE),
        ("raise-loop/2/raise", StepStatus.SUCCEEDED),
        ("raise-loop/3", StepStatus.INFEASIBLE),
        ("raise-loop/3/solve", StepStatus.INFEASIBLE),
        ("raise-loop/3/raise", StepStatus.SUCCEEDED),
    ]
    assert _read_gas_and_status(_load_solved_pass(run, 3)) == (70.0, NetworkStatus.INFEASIBLE)
    assert len(Project.get("Demo").list_versions("short-of-supply")) == 1


def test_each_infeasible_pass_keeps_its_reason() -> None:
    _save_short_of_supply()

    run = _run_raise_gas(max_passes=2)

    reasons = [_get_step(run, f"raise-loop/{number}/solve").detail for number in (1, 2)]
    assert all(reason is not None and "infeasible" in reason for reason in reasons)


def test_the_solve_output_of_pass_2_reads_back_as_its_solve_result_with_its_detail() -> None:
    # Arrange
    _save_short_of_supply()

    # Act
    run = _run_raise_gas(max_passes=2)

    # Assert
    output = run.get_step_output("raise-loop/2/solve")
    assert isinstance(output, SolveResult)
    assert output.is_feasible is False
    assert output.detail is not None
    assert output.detail == _get_step(run, "raise-loop/2/solve").detail
    assert _read_gas_and_status(output.network) == (50.0, NetworkStatus.INFEASIBLE)


def test_the_output_of_a_load_is_not_kept_once_the_run_has_ended() -> None:
    """Only a solve keeps its network once a run ends; decision 1 of
    ``docs/specs/2026-11-03-workflow-step-previews-design.md``. The preview stays."""
    _save_short_of_supply()

    run = _run_raise_gas(max_passes=1)

    with pytest.raises(StepOutputNotKeptError, match="only a solve"):
        run.get_step_output("load")
    assert run.get_step_preview("load").tables != ()


def test_a_discard_of_the_loop_leaves_the_network_of_the_solve_in_its_last_pass() -> None:
    """A pass's handover keys start with the loop's own key, so a discard that went by that
    key alone would take them. A loop records no output today, so the record here is written
    by hand; a loop of #1436 that records one must not own the handovers its passes wrote."""
    _save_short_of_supply()
    run = _run_raise_gas(max_passes=2)
    _write_record_naming(run, "raise-loop", _build_pass_handover_keys(run, pass_number=2))

    outputs = StepOutputs(
        run.run_id, get_object_store(), output_types=OutputTypes({"raise-loop": Network}, {})
    )
    outputs.discard_networks("raise-loop")

    output = run.get_step_output("raise-loop/2/solve")
    assert isinstance(output, SolveResult)
    assert _read_gas_and_status(output.network) == (50.0, NetworkStatus.INFEASIBLE)


def test_a_recomputed_change_in_a_pass_keeps_no_output() -> None:
    _save_short_of_supply()

    run = _run_raise_gas(max_passes=1)

    with pytest.raises(StepOutputNotRecordedError, match="'raise-loop/1/raise'"):
        run.get_step_output("raise-loop/1/raise")
