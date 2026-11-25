from __future__ import annotations

import importlib
import types
from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_models import StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import (
    Branch,
    FunctionBody,
    LoopBody,
    LoopInput,
    MissingArgumentError,
    NotGeneratedCodeError,
    Output,
    TypeMismatchError,
    UnknownArgumentError,
    Var,
    VariableNotFoundError,
    Workflow,
    WorkflowRun,
)
from tz_ps_workflow._module_parser import parse_generated_text
from tz_ps_workflow.errors import (
    DuplicateStepError,
    RecursiveFunctionError,
    StepKeyNotFoundError,
    UnknownFunctionError,
)
from tz_ps_workflow.graph import NodeStatus

_STEPS = """\
from pathlib import Path

from tz_ps_workflow import step


@step(name="fn.add", version=1)
def add(value: float, amount: float, path: str) -> float:
    with Path(path).open("a", encoding="utf-8") as calls:
        calls.write(f"add {amount}\\n")
    return value + amount
"""


@pytest.fixture
def steps(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package("fn-steps", {"fn_steps.steps": _STEPS}, {"fn": "fn_steps.steps"})
    return importlib.import_module("fn_steps.steps")


@pytest.fixture
def calls(tmp_path: Path) -> Path:
    return tmp_path / "calls.txt"


def _build_add_twice(steps: types.ModuleType) -> FunctionBody:
    return (
        FunctionBody()
        .add_parameter("value", float)
        .add_parameter("path", str)
        .add_parameter("amount", float, default=1.0)
        .add_step("first-add", steps.add, Var("value"), Var("amount"), path=Var("path"))
        .add_step("second-add", steps.add, Output("first-add"), Var("amount"), path=Var("path"))
        .set_result(Output("second-add"))
    )


def _build_workflow(steps: types.ModuleType) -> Workflow:
    body = (
        LoopBody()
        .add_call("again", "add-twice", value=LoopInput(), path=Var("path"), amount=10.0)
        .set_finished_when(Output("again") > 1000.0, value=Output("again"))
    )
    return (
        Workflow("twice")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_function("add-twice", _build_add_twice(steps))
        .add_call("head", "add-twice", value=Var("start"), path=Var("path"))
        .add_loop_until("grow", body=body, max_passes=2)
    )


def _run(steps: types.ModuleType, calls: Path, up_to: str | None = None) -> WorkflowRun:
    run = _build_workflow(steps).run(project=RUN_PROJECT, start=1.0, path=str(calls), up_to=up_to)
    return get_finished_run(run)


def _read_calls(calls: Path) -> list[str]:
    return calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []


def test_a_function_is_written_after_the_workflow_and_read_back_into_the_same_text(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_workflow(steps)

    # Act
    text = workflow.build_module()

    # Assert
    assert "def add_twice(value: float, path: str, amount: float = 1.0) -> float:" in text
    assert 'head_output = run_function(add_twice, value=start, path=path, id="head")' in text
    assert Workflow._build_around(parse_generated_text(text)).build_module() == text  # noqa: SLF001


def test_a_workflow_with_no_function_imports_no_run_function(steps: types.ModuleType) -> None:
    # Act
    text = Workflow("plain").add_variable("start", float).build_module()

    # Assert
    assert "run_function" not in text


def test_a_call_to_a_function_the_workflow_does_not_define_is_refused(
    steps: types.ModuleType,
) -> None:
    with pytest.raises(UnknownFunctionError, match="'nowhere'"):
        Workflow("missing").add_variable("start", float).add_call("lost", "nowhere")


def test_a_call_that_leaves_out_a_parameter_with_no_default_is_refused(
    steps: types.ModuleType,
) -> None:
    workflow = Workflow("short").add_variable("start", float)
    workflow.add_function("add-twice", _build_add_twice(steps))

    with pytest.raises(MissingArgumentError, match="'path'"):
        workflow.add_call("head", "add-twice", value=Var("start"))


def test_a_call_that_gives_a_name_the_function_does_not_take_is_refused(
    steps: types.ModuleType,
) -> None:
    workflow = Workflow("extra").add_variable("start", float).add_variable("path", str)
    workflow.add_function("add-twice", _build_add_twice(steps))

    with pytest.raises(UnknownArgumentError, match="'speed'"):
        workflow.add_call("head", "add-twice", value=Var("start"), path=Var("path"), speed=2.0)


def test_a_call_whose_argument_has_another_type_than_its_parameter_is_refused(
    steps: types.ModuleType,
) -> None:
    workflow = Workflow("typed").add_variable("start", float).add_variable("path", str)
    workflow.add_function("add-twice", _build_add_twice(steps))

    with pytest.raises(TypeMismatchError, match="argument 'value'"):
        workflow.add_call("head", "add-twice", value=Var("path"), path=Var("path"))


def test_a_step_of_a_function_that_reads_a_variable_of_the_workflow_is_refused(
    steps: types.ModuleType,
) -> None:
    body = (
        FunctionBody()
        .add_parameter("path", str)
        .add_step("read-start", steps.add, Var("start"), 1.0, path=Var("path"))
        .set_result(Output("read-start"))
    )

    with pytest.raises(VariableNotFoundError, match="'start'"):
        Workflow("outer").add_variable("start", float).add_function("reads-outer", body)


def test_a_function_that_calls_itself_is_refused(steps: types.ModuleType) -> None:
    body = (
        FunctionBody()
        .add_parameter("value", float)
        .add_call("again", "loops", value=Var("value"))
        .set_result(Output("again"))
    )

    with pytest.raises(RecursiveFunctionError, match="calls itself"):
        Workflow("recursive").add_function("loops", body)


def test_a_step_id_of_a_function_that_the_workflow_also_holds_is_refused(
    steps: types.ModuleType,
) -> None:
    workflow = Workflow("clash").add_variable("start", float).add_variable("path", str)
    workflow.add_step("first-add", steps.add, Var("start"), 1.0, path=Var("path"))

    with pytest.raises(DuplicateStepError, match="'first-add'"):
        workflow.add_function("add-twice", _build_add_twice(steps))


def test_a_module_whose_function_another_function_calls_before_it_is_defined_is_refused(
    steps: types.ModuleType,
) -> None:
    text = _build_workflow(steps).build_module().replace("add_twice(", "add_thrice(", 1)

    with pytest.raises(NotGeneratedCodeError):
        parse_generated_text(text)


def test_each_step_of_a_function_runs_under_the_key_of_its_call(
    steps: types.ModuleType, calls: Path
) -> None:
    # Act
    run = _run(steps, calls)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.NOT_CONVERGED or (
        run.get_status().status is WorkflowRunStatus.SUCCEEDED
    )
    keys = [record.step_key for record in run.list_step_statuses()]
    assert {
        "head",
        "head/first-add",
        "head/second-add",
        "grow/1/again",
        "grow/1/again/first-add",
        "grow/2/again/second-add",
    } <= set(keys)
    assert run.get_step_output("head") == 3.0
    assert run.get_step_output("grow/2/again/second-add") == 43.0


def test_a_call_node_reads_its_own_row_and_each_of_its_steps_reads_its_use(
    steps: types.ModuleType, calls: Path
) -> None:
    # Act
    run = _run(steps, calls)

    # Assert
    states = {state.step_key: state for state in run.list_node_statuses()}
    assert states["head"].status is NodeStatus.SUCCEEDED
    assert states["head/second-add"].status is NodeStatus.SUCCEEDED
    assert states["grow/2/again/first-add"].passes == (2,)
    assert [state.loop_key for state in run.list_pass_statuses()] == ["grow", "grow"]


def test_a_run_up_to_a_step_inside_a_call_stops_after_that_step(
    steps: types.ModuleType, calls: Path
) -> None:
    # Act
    run = _run(steps, calls, up_to="head/first-add")

    # Assert
    assert run.get_status().status is WorkflowRunStatus.STOPPED
    records = {record.step_key: record.status for record in run.list_step_statuses()}
    assert records["head/first-add"] is StepStatus.SUCCEEDED
    assert records["head"] is StepStatus.STOPPED
    assert "head/second-add" not in records
    assert _read_calls(calls) == ["add 1.0"]


def test_a_run_up_to_a_key_that_names_no_step_of_the_function_is_refused(
    steps: types.ModuleType, calls: Path
) -> None:
    with pytest.raises(StepKeyNotFoundError, match="'head/nowhere'"):
        _run(steps, calls, up_to="head/nowhere")


def test_a_run_from_a_step_inside_a_call_reuses_each_step_before_it(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run(steps, calls)
    before = len(_read_calls(calls))

    # Act
    again = get_finished_run(_build_workflow(steps).run_from(earlier, "grow/2/again/second-add"))

    # Assert
    assert _read_calls(calls)[before:] == ["add 10.0"]
    records = {record.step_key: record.status for record in again.list_step_statuses()}
    assert records["head"] is StepStatus.REUSED
    assert records["grow/1"] is StepStatus.REUSED
    assert records["grow/2/again/first-add"] is StepStatus.REUSED
    assert again.get_step_output("grow/2/again/second-add") == 43.0


def test_a_call_inside_a_condition_reads_the_branch_input(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    workflow = (
        Workflow("branching")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_function("add-twice", _build_add_twice(steps))
        .add_step("seed", steps.add, Var("start"), 0.0, path=Var("path"))
        .add_condition(
            "is-small",
            Output("seed") < 5.0,
            then=Branch().add_call("grow", "add-twice", value=Output("seed"), path=Var("path")),
            otherwise=Branch(),
        )
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(calls)))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert run.get_step_output("grow") == 3.0
    text = workflow.build_module()
    assert Workflow._build_around(parse_generated_text(text)).build_module() == text  # noqa: SLF001
