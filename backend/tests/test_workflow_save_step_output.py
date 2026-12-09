from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path
from typing import Final

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import NetworkAlreadyExistsError, SavedStepOutputFilter
from tz_ps_models import AuthoringStep, ComponentKey, NetworkRef, ObjectKey, SavedStepOutput
from tz_ps_testing.workflow_runs import NO_DELETIONS, RUN_PROJECT, get_finished_run
from tz_ps_testing.workflow_steps import append_solve_result
from tz_ps_workflow import (
    LoopBody,
    LoopInput,
    OnLimit,
    Output,
    Var,
    Workflow,
    WorkflowRun,
)
from tz_ps_workflow._durable_runs import WorkflowEngine
from tz_ps_workflow.errors import (
    NetworkNotInOutputError,
    SaveTargetError,
    StepOutputExpiredError,
    StepOutputNotKeptError,
)
from tz_ps_workflow.steps import Add, load, save, solve, update_component

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor import get_object_store
from tz_ps_conductor.dependencies import get_workflow_run_store
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_SAVED: Final = "data-centre-160"

_ONE_SECOND: Final = timedelta(seconds=1)

_HOURS: Final = 24

_GAS: Final = ComponentKey(component_type="Generator", name="gas")

_UNREACHABLE_MW: Final = 1_000_000.0

_RAISED_MW: Final = 10.0


def _save_one_bus() -> NetworkRef:
    Project.create("Demo")
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[60.0] * _HOURS)
    network.add_component("Generator", "gas", bus="bus", p_nom=200.0, marginal_cost=50.0)
    network.save(title="v1")
    return NetworkRef(project="Demo", name="one-bus")


def _run_solve(tmp_path: Path, workflow_name: str = "one-solve") -> WorkflowRun:
    workflow = (
        Workflow(workflow_name)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_variable("kept", str)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("keep", append_solve_result, path=Var("kept"))
    )
    return get_finished_run(
        workflow.run(
            project=RUN_PROJECT,
            base=NetworkRef(project="Demo", name="one-bus"),
            kept=str(tmp_path / "kept.jsonl"),
        ),
        seconds=TIMEOUT_SECONDS,
    )


def _run_solve_and_save(tmp_path: Path) -> WorkflowRun:
    workflow = (
        Workflow("save-the-solve")
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step(
            "keep",
            save,
            Output("solve").network,
            as_new_network=NetworkRef(project="Demo", name=_SAVED),
        )
    )
    return get_finished_run(
        workflow.run(project=RUN_PROJECT, base=NetworkRef(project="Demo", name="one-bus")),
        seconds=TIMEOUT_SECONDS,
    )


def _new_network() -> NetworkRef:
    return NetworkRef(project="Demo", name=_SAVED)


def _list_saves(run_id: str) -> list[SavedStepOutput]:
    return get_workflow_run_store().list_saved_step_outputs(
        SavedStepOutputFilter(workflow_run_id=run_id)
    )


def _discard_the_network_of(run: WorkflowRun, step_key: str) -> None:
    """What the end of a run deleted before this release."""
    prefix = ObjectKey(f"workflow-run/{run.run_id}/{step_key}/recorded/value")
    for key in list(get_object_store().iterate_keys_under(prefix)):
        get_object_store().discard(key)


def _expire_the_outputs(run_id: str) -> None:
    store = get_workflow_run_store()
    used_at = store.get(run_id).outputs_used_at
    assert used_at is not None
    engine = WorkflowEngine(store, get_object_store(), NO_DELETIONS)
    engine.discard_unused_outputs(used_at + _ONE_SECOND)


def test_a_save_as_a_new_network_records_the_run_and_the_step(tmp_path: Path) -> None:
    _save_one_bus()
    run = _run_solve(tmp_path)

    saved = run.save_step_output("solve", as_new_network=_new_network())

    assert saved.name == _SAVED
    info = Project.get("Demo").get_network(_SAVED).version_info
    assert info is not None
    assert info.authoring_step == AuthoringStep(workflow_run_id=run.run_id, step_key="solve")


def test_a_second_save_of_one_output_to_one_name_answers_the_first_version(
    tmp_path: Path,
) -> None:
    _save_one_bus()
    run = _run_solve(tmp_path)
    first = run.save_step_output("solve", as_new_network=_new_network())

    second = run.save_step_output("solve", as_new_network=_new_network())

    assert second == first


def test_a_save_to_a_name_another_run_holds_raises(tmp_path: Path) -> None:
    _save_one_bus()
    _run_solve(tmp_path).save_step_output("solve", as_new_network=_new_network())

    with pytest.raises(NetworkAlreadyExistsError):
        _run_solve(tmp_path, "another").save_step_output("solve", as_new_network=_new_network())


def test_a_save_as_a_new_version_of_an_unpinned_reference_becomes_the_current_version(
    tmp_path: Path,
) -> None:
    base = _save_one_bus()
    run = _run_solve(tmp_path)

    saved = run.save_step_output("solve", as_new_version_of=base)

    assert saved.version_id is not None
    assert Project.get("Demo").get_network("one-bus").version == saved.version_id


def test_a_save_of_an_output_that_holds_no_network_raises(tmp_path: Path) -> None:
    _save_one_bus()
    run = _run_solve(tmp_path)

    with pytest.raises(NetworkNotInOutputError, match="'keep'"):
        run.save_step_output("keep", as_new_network=_new_network())


def test_a_save_of_the_output_of_a_step_that_is_not_a_solve_writes_a_version(
    tmp_path: Path,
) -> None:
    _save_one_bus()
    run = _run_solve(tmp_path)

    saved = run.save_step_output("load", as_new_network=_new_network())

    assert saved.name == _SAVED


def test_a_save_of_an_output_whose_network_is_gone_raises(tmp_path: Path) -> None:
    """A run of a release before this one kept only the network of a solve once it ended."""
    _save_one_bus()
    run = _run_solve(tmp_path)
    _discard_the_network_of(run, "load")

    with pytest.raises(StepOutputNotKeptError, match="is gone"):
        run.save_step_output("load", as_new_network=_new_network())


def test_a_save_names_exactly_one_target(tmp_path: Path) -> None:
    _save_one_bus()
    run = _run_solve(tmp_path)

    with pytest.raises(SaveTargetError, match="exactly one"):
        run.save_step_output("solve")


def test_a_save_of_an_expired_output_raises_step_output_expired(tmp_path: Path) -> None:
    _save_one_bus()
    run = _run_solve(tmp_path)
    _expire_the_outputs(run.run_id)

    with pytest.raises(StepOutputExpiredError, match="were deleted"):
        run.save_step_output("solve", as_new_network=_new_network())


def test_a_save_by_the_handle_is_recorded_in_the_workflow_run_store(tmp_path: Path) -> None:
    _save_one_bus()
    run = _run_solve(tmp_path)

    saved = run.save_step_output("solve", as_new_network=_new_network())

    (recorded,) = _list_saves(run.run_id)
    assert recorded.step_key == "solve"
    assert recorded.network == saved
    assert recorded.workflow_name == "one-solve"
    assert isinstance(recorded.saved_at, datetime)


def test_a_save_by_the_save_step_is_recorded_in_the_workflow_run_store(tmp_path: Path) -> None:
    _save_one_bus()
    run = _run_solve_and_save(tmp_path)

    (recorded,) = _list_saves(run.run_id)

    assert recorded.step_key == "keep"
    assert recorded.network.name == _SAVED
    assert recorded.workflow_name == "save-the-solve"


def _run_a_loop_that_continues_at_its_limit() -> WorkflowRun:
    """Each pass raises the capacity of the gas generator, and the stop condition never
    holds, so the loop reaches its limit and answers a ``LoopResult`` that holds the
    network of its last pass."""
    body = (
        LoopBody()
        .add_step("raise", update_component, LoopInput(), "Generator", "gas", p_nom=Add(_RAISED_MW))
        .set_finished_when(Var("stop_mw") > _UNREACHABLE_MW, value=Output("raise"))
    )
    workflow = (
        Workflow("raise-the-gas")
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_variable("stop_mw", float, default=0.0)
        .add_step("load", load, Var("base"))
        .add_loop_until("raise-loop", body=body, max_passes=2, on_limit=OnLimit.CONTINUE)
    )
    return get_finished_run(
        workflow.run(project=RUN_PROJECT, base=NetworkRef(project="Demo", name="one-bus")),
        seconds=TIMEOUT_SECONDS,
    )


def test_a_save_of_a_loop_that_continues_at_its_limit_takes_the_network_of_its_result() -> None:
    # Arrange
    _save_one_bus()
    run = _run_a_loop_that_continues_at_its_limit()

    # Act
    saved = run.save_step_output("raise-loop", as_new_network=_new_network())

    # Assert
    assert saved.name == _SAVED
    network = Project.get("Demo").get_network(_SAVED)
    assert network.model.find_value(_GAS, "p_nom") == 220.0
