from __future__ import annotations

import importlib
import types
from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_models import StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_testing.workflow_steps import build_network_ref
from tz_ps_workflow import (
    Branch,
    FunctionBody,
    LoopBody,
    LoopInput,
    MissingArgumentError,
    NotGeneratedCodeError,
    Output,
    ReservedNameError,
    StepValueKind,
    TypeMismatchError,
    UnknownArgumentError,
    UnsupportedLoopTypeError,
    Var,
    VariableNotFoundError,
    Workflow,
    WorkflowError,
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
from tz_ps_workflow.steps import Add, load, save, solve, update_component

from tz_ps_conductor import Network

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


def _build_typed_workflow(steps: types.ModuleType) -> Workflow:
    return (
        Workflow("typed")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_function("add-twice", _build_add_twice(steps))
    )


def test_a_call_to_a_function_the_workflow_does_not_define_is_refused(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = Workflow("missing").add_variable("start", float)

    # Act
    with pytest.raises(UnknownFunctionError, match="'nowhere'") as refusal:
        workflow.add_call("lost", "nowhere")

    # Assert
    assert refusal.value.step_id == "lost"


def test_a_call_that_leaves_out_a_parameter_with_no_default_is_refused(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_typed_workflow(steps)

    # Act
    with pytest.raises(MissingArgumentError, match="'path'") as refusal:
        workflow.add_call("head", "add-twice", value=Var("start"))

    # Assert
    assert (refusal.value.step_id, refusal.value.parameter) == ("head", "path")


def test_a_call_that_gives_a_name_the_function_does_not_take_is_refused(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_typed_workflow(steps)

    # Act
    with pytest.raises(UnknownArgumentError, match="'speed'") as refusal:
        workflow.add_call("head", "add-twice", value=Var("start"), path=Var("path"), speed=2.0)

    # Assert
    assert (refusal.value.step_id, refusal.value.parameter) == ("head", "speed")


def test_a_call_whose_argument_has_another_type_than_its_parameter_is_refused(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_typed_workflow(steps)

    # Act / Assert
    with pytest.raises(TypeMismatchError, match="argument 'value'"):
        workflow.add_call("head", "add-twice", value=Var("path"), path=Var("path"))


def test_a_call_refusal_names_the_call_and_its_argument(steps: types.ModuleType) -> None:
    # Arrange
    workflow = _build_typed_workflow(steps)

    # Act
    with pytest.raises(TypeMismatchError) as refusal:
        workflow.add_call("head", "add-twice", value=Var("path"), path=Var("path"))

    # Assert
    assert (refusal.value.step_id, refusal.value.parameter) == ("head", "value")


def test_a_step_of_a_function_that_reads_a_variable_of_the_workflow_is_refused(
    steps: types.ModuleType,
) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("path", str)
        .add_step("read-start", steps.add, Var("start"), 1.0, path=Var("path"))
        .set_result(Output("read-start"))
    )
    workflow = Workflow("outer").add_variable("start", float)

    # Act / Assert
    with pytest.raises(VariableNotFoundError, match="'start'"):
        workflow.add_function("reads-outer", body)


def test_a_refusal_inside_a_function_names_its_own_step(steps: types.ModuleType) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("path", str)
        .add_step("lost-read", steps.add, Output("nowhere"), 1.0, path=Var("path"))
        .set_result(Output("lost-read"))
    )

    # Act
    with pytest.raises(WorkflowError) as refusal:
        Workflow("outer").add_function("reads-nowhere", body)

    # Assert
    assert refusal.value.step_id == "lost-read"


def test_a_function_that_calls_itself_is_refused(steps: types.ModuleType) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("value", float)
        .add_call("again", "loops", value=Var("value"))
        .set_result(Output("again"))
    )

    # Act / Assert
    with pytest.raises(RecursiveFunctionError, match="calls itself"):
        Workflow("recursive").add_function("loops", body)


def test_a_function_may_call_one_added_before_it(steps: types.ModuleType) -> None:
    # Arrange
    outer = (
        FunctionBody()
        .add_parameter("value", float)
        .add_parameter("path", str)
        .add_call("inner-use", "add-twice", value=Var("value"), path=Var("path"))
        .set_result(Output("inner-use"))
    )
    workflow = _build_typed_workflow(steps)

    # Act
    accepted = workflow.add_function("add-four-times", outer).add_call(
        "head", "add-four-times", value=Var("start"), path=Var("path")
    )

    # Assert
    assert accepted is workflow


def test_a_step_id_of_a_function_that_the_workflow_also_holds_is_refused(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = Workflow("clash").add_variable("start", float).add_variable("path", str)
    workflow.add_step("first-add", steps.add, Var("start"), 1.0, path=Var("path"))

    # Act / Assert
    with pytest.raises(DuplicateStepError, match="'first-add'"):
        workflow.add_function("add-twice", _build_add_twice(steps))


@pytest.mark.parametrize("step_id", ["recorded", "output"])
def test_a_function_step_may_not_take_a_name_a_call_keeps_its_objects_under(
    steps: types.ModuleType, step_id: str
) -> None:
    # Arrange
    body = FunctionBody().add_parameter("value", float).add_parameter("path", str)
    workflow = Workflow("top").add_variable("start", float).add_variable("path", str)

    # Act
    with pytest.raises(ReservedNameError) as refusal:
        body.add_step(step_id, steps.add, Var("value"), 1.0, path=Var("path"))
    workflow.add_step(step_id, steps.add, Var("start"), 1.0, path=Var("path"))

    # Assert
    assert refusal.value.step_id == step_id


def _write(workflow: Workflow, folder: Path) -> str:
    path = folder / "written.py"
    workflow.write(path)
    return path.read_text(encoding="utf-8")


def _read_back(text: str, folder: Path) -> str:
    path = folder / "read.py"
    path.write_text(text, encoding="utf-8")
    return _write(Workflow.load_module(path), folder)


def test_a_function_is_written_after_the_workflow_and_read_back_into_the_same_text(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    workflow = _build_workflow(steps)

    # Act
    text = _write(workflow, tmp_path)

    # Assert
    assert "def add_twice(value: float, path: str, amount: float = 1.0) -> float:" in text
    assert text.index("def twice(") < text.index("def grow_pass(") < text.index("def add_twice(")
    assert 'head_output = run_function(add_twice, value=start, path=path, id="head")' in text
    assert _read_back(text, tmp_path) == text


def test_a_workflow_with_no_function_imports_no_run_function(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Act
    text = _write(Workflow("plain").add_variable("start", float), tmp_path)

    # Assert
    assert "run_function" not in text


def test_a_module_whose_function_another_function_calls_before_it_is_defined_is_refused(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    add_four = (
        FunctionBody()
        .add_parameter("value", float)
        .add_parameter("path", str)
        .add_call("first-twice", "add-twice", value=Var("value"), path=Var("path"))
        .add_call("second-twice", "add-twice", value=Output("first-twice"), path=Var("path"))
        .set_result(Output("second-twice"))
    )
    workflow = _build_typed_workflow(steps).add_function("add-four", add_four)
    text = _write(workflow, tmp_path)
    callee = text.index("def add_twice(")
    caller = text.index("def add_four(")
    swapped = (
        text[:callee]
        + text[caller:].rstrip("\n")
        + "\n\n\n"
        + text[callee:caller].rstrip("\n")
        + "\n"
    )
    parse_generated_text(text)

    # Act / Assert
    with pytest.raises(NotGeneratedCodeError, match="no function before it defines"):
        parse_generated_text(swapped)


def test_a_loop_inside_a_function_passes_the_function_parameters_it_reads(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("grow-add", steps.add, LoopInput(), Var("amount"), path=Var("path"))
        .set_finished_when(Output("grow-add") > 100.0, value=Output("grow-add"))
    )
    grow = (
        FunctionBody()
        .add_parameter("value", float)
        .add_parameter("path", str)
        .add_parameter("amount", float)
        .add_step("seed-add", steps.add, Var("value"), 0.0, path=Var("path"))
        .add_loop_until("grow-loop", body=body, max_passes=3)
        .set_result(Output("grow-loop"))
    )
    workflow = (
        Workflow("grows")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_function("grow", grow)
        .add_call("head", "grow", value=Var("start"), path=Var("path"), amount=2.0)
    )

    # Act
    text = _write(workflow, tmp_path)

    # Assert
    assert (
        "def grow_loop_pass(\n    loop_input: float,\n    path: str,\n    amount: float,\n)" in text
    )
    assert "        path=path,\n        amount=amount,\n    )" in text
    assert _read_back(text, tmp_path) == text


def test_a_call_with_a_network_input_passes_it_by_position(tmp_path: Path) -> None:
    # Arrange
    add_gas = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("mw", float)
        .add_step(
            "add-gas-change",
            update_component,
            component_type="Generator",
            name="gas",
            p_nom=Add(Var("mw")),
        )
        .set_result(Output("add-gas-change"))
    )
    workflow = (
        Workflow("top-up-gas")
        .add_network_variable("base", framework="pypsa")
        .add_function("add-gas", add_gas)
        .add_step("load", load, Var("base"))
        .add_call("head-start", "add-gas", mw=10.0)
    )

    # Act
    text = _write(workflow, tmp_path)

    # Assert
    assert 'run_function(add_gas, load_output, mw=10.0, id="head-start")' in text
    assert _read_back(text, tmp_path) == text


def _run(steps: types.ModuleType, calls: Path, up_to: str | None = None) -> WorkflowRun:
    run = _build_workflow(steps).run(project=RUN_PROJECT, start=1.0, path=str(calls), up_to=up_to)
    return get_finished_run(run)


def _read_calls(calls: Path) -> list[str]:
    return calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []


def _list_node_statuses(run: WorkflowRun) -> dict[str, NodeStatus]:
    return {state.step_key: state.status for state in run.list_node_statuses()}


def _list_step_statuses(run: WorkflowRun) -> dict[str, StepStatus]:
    return {record.step_key: record.status for record in run.list_step_statuses()}


def test_each_step_of_a_function_runs_under_the_key_of_its_call(
    steps: types.ModuleType, calls: Path
) -> None:
    # Act
    run = _run(steps, calls)

    # Assert
    assert {
        "head",
        "head/first-add",
        "head/second-add",
        "grow/1/again",
        "grow/1/again/first-add",
        "grow/2/again/second-add",
    } <= set(_list_step_statuses(run))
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
    records = _list_step_statuses(run)
    assert records["head/first-add"] is StepStatus.SUCCEEDED
    assert records["head"] is StepStatus.STOPPED
    assert "head/second-add" not in records
    assert _read_calls(calls) == ["add 1.0"]


def test_a_run_up_to_a_key_that_names_no_step_of_the_function_is_refused(
    steps: types.ModuleType, calls: Path
) -> None:
    # Act / Assert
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
    records = _list_step_statuses(again)
    assert records["head"] is StepStatus.REUSED
    assert records["grow/1"] is StepStatus.REUSED
    assert records["grow/2/again/first-add"] is StepStatus.REUSED
    assert again.get_step_output("grow/2/again/second-add") == 43.0


def test_a_function_called_twice_keeps_each_use_apart(steps: types.ModuleType, calls: Path) -> None:
    # Arrange
    earlier = _run(steps, calls)
    before = len(_read_calls(calls))

    # Act
    again = get_finished_run(_build_workflow(steps).run_from(earlier, "grow/2/again/second-add"))

    # Assert
    assert earlier.get_step_output("head/first-add") == 2.0
    assert earlier.get_step_output("grow/2/again/first-add") == 33.0
    nodes = _list_node_statuses(again)
    assert nodes["head/first-add"] is NodeStatus.REUSED
    assert nodes["head/second-add"] is NodeStatus.REUSED
    assert nodes["grow/2/again/second-add"] is NodeStatus.SUCCEEDED
    assert [line for line in _read_calls(calls)[before:] if line.startswith("add")] == ["add 10.0"]


def test_a_start_key_with_a_call_level_names_only_passes_as_passes(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run(steps, calls)
    workflow = _build_workflow(steps)

    # Act
    inside_a_pass = get_finished_run(workflow.run_from(earlier, "grow/2/again/first-add"))
    inside_the_head = get_finished_run(workflow.run_from(earlier, "head/second-add"))

    # Assert
    assert inside_a_pass.get_status().status is earlier.get_status().status
    assert inside_the_head.get_status().status is earlier.get_status().status
    with pytest.raises(StepKeyNotFoundError, match="ends after pass 2"):
        workflow.run_from(earlier, "grow/3/again/first-add")


def test_a_call_writes_the_preview_of_its_result(steps: types.ModuleType, calls: Path) -> None:
    # Act
    run = _run(steps, calls)

    # Assert
    assert run.get_step_preview("head").value == 3.0


def test_a_call_inside_a_condition_reads_the_branch_input(
    steps: types.ModuleType, calls: Path, tmp_path: Path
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
    text = _write(workflow, tmp_path)
    assert _read_back(text, tmp_path) == text


def test_a_call_in_the_branch_not_taken_shows_its_steps_skipped(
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
            then=Branch(),
            otherwise=Branch().add_call(
                "grow", "add-twice", value=Output("seed"), path=Var("path")
            ),
        )
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(calls)))

    # Assert
    nodes = _list_node_statuses(run)
    assert nodes["grow"] is NodeStatus.SKIPPED
    assert nodes["grow/first-add"] is NodeStatus.SKIPPED


def test_a_division_by_zero_inside_a_call_names_the_call(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    divides = (
        FunctionBody()
        .add_parameter("value", float)
        .add_parameter("path", str)
        .add_parameter("zero", float, default=0.0)
        .add_step("seed-add", steps.add, Var("value"), 0.0, path=Var("path"))
        .add_condition(
            "if-high",
            Output("seed-add") / Var("zero") > 1.0,
            then=Branch(),
            otherwise=Branch(),
        )
        .set_result(Output("if-high"))
    )
    workflow = (
        Workflow("divides")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_function("divide", divides)
        .add_call("head", "divide", value=Var("start"), path=Var("path"))
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(calls)))

    # Assert
    assert str(run.get_status()) == (
        "failed, the condition 'if-high' divides by zero in the call 'head'"
    )


def test_a_function_signature_gives_its_parameters_and_result_type(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_typed_workflow(steps)

    # Act
    (signature,) = workflow.list_function_signatures()

    # Assert
    assert signature.name == "add-twice"
    assert [(held.name, held.is_required) for held in signature.parameters] == [
        ("value", True),
        ("path", True),
        ("amount", False),
    ]
    assert (signature.parameters[2].has_default, signature.parameters[2].default) == (True, 1.0)
    assert signature.output.kind is StepValueKind.NUMBER


def test_a_signature_reads_a_result_field_of_a_model() -> None:
    # Arrange
    solved = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("solve-it", solve)
        .set_result(Output("solve-it").network)
    )
    workflow = Workflow("solves").add_function("solve-once", solved)

    # Act
    (signature,) = workflow.list_function_signatures()

    # Assert
    assert signature.output.kind is StepValueKind.NETWORK


def test_a_call_whose_function_takes_no_network_first_reads_back_after_a_step(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    workflow = (
        Workflow("after-a-step")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_function("add-twice", _build_add_twice(steps))
        .add_step("seed", steps.add, Var("start"), 0.0, path=Var("path"))
        .add_call("head", "add-twice", value=Var("start"), path=Var("path"))
    )

    # Act
    text = _write(workflow, tmp_path)

    # Assert
    assert _read_back(text, tmp_path) == text


@pytest.mark.parametrize("name", ["plus_one_output", "loop_input", "add", "adds", "run_function"])
def test_a_parameter_may_not_take_a_name_the_module_gives_another_thing(
    steps: types.ModuleType, name: str
) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter(name, float)
        .add_parameter("path", str)
        .add_step("plus-one", steps.add, Var(name), 1.0, path=Var("path"))
        .set_result(Output("plus-one"))
    )
    workflow = _build_typed_workflow(steps).add_call(
        "head", "add-twice", value=Var("start"), path=Var("path")
    )

    # Act / Assert
    with pytest.raises(ReservedNameError, match=repr(name)):
        workflow.add_function("adds", body)


def _build_stuck(steps: types.ModuleType) -> FunctionBody:
    body = (
        LoopBody()
        .add_step("tick", steps.add, LoopInput(), 1.0, path=Var("path"))
        .set_finished_when(Output("tick") > 1000.0, value=Output("tick"))
    )
    return (
        FunctionBody()
        .add_parameter("value", float)
        .add_parameter("path", str)
        .add_step("seed-add", steps.add, Var("value"), 0.0, path=Var("path"))
        .add_loop_until("tick-loop", body=body, max_passes=2)
        .add_condition(
            "if-done",
            Output("tick-loop") > 0.0,
            then=Branch().add_step(
                "done-add", steps.add, Output("tick-loop"), 1.0, path=Var("path")
            ),
            otherwise=Branch(),
        )
        .set_result(Output("tick-loop"))
    )


def test_a_loop_that_stops_the_run_inside_a_call_leaves_each_later_step_not_started(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_call("stuck-call", "stuck", value=LoopInput(), path=Var("path"))
        .add_condition(
            "if-after",
            Output("stuck-call") > 0.0,
            then=Branch().add_step(
                "late-add", steps.add, Output("stuck-call"), 1.0, path=Var("path")
            ),
            otherwise=Branch(),
        )
        .set_finished_when(Output("stuck-call") > 0.0, value=Output("stuck-call"))
    )
    workflow = (
        Workflow("stops")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_function("stuck", _build_stuck(steps))
        .add_step("seed", steps.add, Var("start"), 0.0, path=Var("path"))
        .add_loop_until("outer", body=body, max_passes=2)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(calls)))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.NOT_CONVERGED
    nodes = _list_node_statuses(run)
    assert nodes["outer/1/stuck-call/tick-loop"] is NodeStatus.NOT_CONVERGED
    assert nodes["outer/1/stuck-call/if-done"] is NodeStatus.NOT_STARTED
    assert nodes["outer/1/if-after"] is NodeStatus.NOT_STARTED


def test_a_function_whose_result_may_be_none_reads_back_into_the_same_text(
    tmp_path: Path,
) -> None:
    # Arrange
    solved = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("solve-it", solve)
        .set_result(Output("solve-it").objective)
    )
    workflow = Workflow("objective").add_function("solve-once", solved)

    # Act
    text = _write(workflow, tmp_path)

    # Assert
    assert "def solve_once(net: Network) -> float | None:" in text
    assert _read_back(text, tmp_path) == text


def test_a_function_that_answers_the_version_it_saved_reads_back_into_the_same_text(
    tmp_path: Path,
) -> None:
    # Arrange
    saved = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("ref", build_network_ref)
        .add_step("write", save, Var("net"), as_new_version_of=Output("ref"))
        .set_result(Output("write").version_id)
    )
    workflow = Workflow("saves").add_function("save-once", saved)

    # Act
    text = _write(workflow, tmp_path)

    # Assert
    assert "def save_once(net: Network) -> VersionId | None:" in text
    assert _read_back(text, tmp_path) == text


_TAG_STEPS = """\
from fn_tags.tags import Tag
from tz_ps_workflow import step


@step(name="fn.tag", version=1)
def tag(value: float) -> Tag:
    return Tag(str(value))
"""


def test_a_function_whose_result_is_a_class_the_module_cannot_import_is_refused(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    modules = {"fn_tags.tags": "class Tag(str): ...\n", "fn_tags.steps": _TAG_STEPS}
    install_step_package("fn-tags", modules, {"fn": "fn_tags.steps"})
    steps = importlib.import_module("fn_tags.steps")
    tagged = (
        FunctionBody().add_parameter("value", float).add_step("tag-it", steps.tag, Var("value"))
    )
    workflow = Workflow("tags")

    # Act
    with pytest.raises(UnsupportedLoopTypeError, match="'tag-once'.*Tag") as refusal:
        workflow.add_function("tag-once", tagged.set_result(Output("tag-it")))

    # Assert
    assert "cannot name that type" in str(refusal.value)


def test_a_first_condition_whose_branches_call_a_function_of_no_network_needs_no_step_before(
    steps: types.ModuleType, calls: Path, tmp_path: Path
) -> None:
    # Arrange
    workflow = _build_typed_workflow(steps).add_condition(
        "is-positive",
        Var("start") > 0.0,
        then=Branch().add_call("grow", "add-twice", value=Var("start"), path=Var("path")),
        otherwise=Branch().add_call("shrink", "add-twice", value=Var("start"), path=Var("path")),
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(calls)))

    # Assert
    assert run.get_step_output("grow") == 3.0
    text = _write(workflow, tmp_path)
    assert _read_back(text, tmp_path) == text


def _build_looping_workflow(steps: types.ModuleType) -> Workflow:
    def build_once(step_id: str) -> LoopBody:
        return (
            LoopBody()
            .add_step(step_id, steps.add, LoopInput(), 0.0, path=Var("path"))
            .set_finished_when(Output(step_id) > 0.0, value=Output(step_id))
        )

    grow_body = (
        LoopBody()
        .add_step("grow-add", steps.add, LoopInput(), Var("amount"), path=Var("path"))
        .set_finished_when(Output("grow-add") > 4.0, value=Output("grow-add"))
    )
    grow = (
        FunctionBody()
        .add_parameter("value", float)
        .add_parameter("path", str)
        .add_parameter("amount", float)
        .add_step("seed-add", steps.add, Var("value"), 0.0, path=Var("path"))
        .add_loop_until("grow-loop", body=grow_body, max_passes=3)
        .set_result(Output("grow-loop"))
    )
    return (
        Workflow("loops-in-calls")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_function("grow", grow)
        .add_step("seed", steps.add, Var("start"), 0.0, path=Var("path"))
        .add_loop_until("early", body=build_once("early-add"), max_passes=2)
        .add_call("head", "grow", value=Var("start"), path=Var("path"), amount=2.0)
        .add_loop_until("late", body=build_once("late-add"), max_passes=2)
    )


def test_a_loop_inside_a_call_lists_its_passes_at_the_call_in_graph_order(
    steps: types.ModuleType, calls: Path
) -> None:
    # Act
    run = get_finished_run(
        _build_looping_workflow(steps).run(project=RUN_PROJECT, start=1.0, path=str(calls))
    )

    # Assert
    assert [(state.loop_key, state.passes) for state in run.list_pass_statuses()] == [
        ("early", (1,)),
        ("head/grow-loop", (1,)),
        ("head/grow-loop", (2,)),
        ("late", (1,)),
    ]


def test_a_run_from_a_pass_of_a_loop_inside_a_call_reuses_the_passes_before_it(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    workflow = _build_looping_workflow(steps)
    earlier = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(calls)))
    before = len(_read_calls(calls))

    # Act
    again = get_finished_run(workflow.run_from(earlier, "head/grow-loop/2/grow-add"))

    # Assert
    assert again.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _read_calls(calls)[before:] == ["add 2.0", "add 0.0"]
    records = _list_step_statuses(again)
    assert records["head/seed-add"] is StepStatus.REUSED
    assert records["head/grow-loop/1"] is StepStatus.REUSED
    assert records["head/grow-loop/2/grow-add"] is StepStatus.SUCCEEDED
    assert again.get_step_output("head") == 5.0
