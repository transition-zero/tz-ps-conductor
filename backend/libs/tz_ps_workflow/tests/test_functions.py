from __future__ import annotations

import importlib
import types
from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_workflow import (
    FunctionBody,
    LoopBody,
    LoopInput,
    MissingArgumentError,
    NotGeneratedCodeError,
    Output,
    ReservedNameError,
    TypeMismatchError,
    UnknownArgumentError,
    Var,
    VariableNotFoundError,
    Workflow,
    WorkflowError,
)
from tz_ps_workflow._module_parser import parse_generated_text
from tz_ps_workflow.errors import (
    DuplicateStepError,
    RecursiveFunctionError,
    UnknownFunctionError,
)
from tz_ps_workflow.steps import Add, load, update_component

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
    text = _write(_build_workflow(steps), tmp_path).replace("add_twice(", "add_thrice(", 1)

    # Act / Assert
    with pytest.raises(NotGeneratedCodeError):
        parse_generated_text(text)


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
