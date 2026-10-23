from __future__ import annotations

import asyncio
import importlib
import types
from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_models import StepStatus, WorkflowRunStatus
from tz_ps_workflow import (
    Branch,
    DuplicateStepNameError,
    LoopBody,
    LoopInput,
    MissingArgumentError,
    Output,
    StepOutsideRunError,
    StepPackageBrokenError,
    TypeMismatchError,
    UnknownStepError,
    UnsupportedWorkflowError,
    Var,
    VariableNotFoundError,
    Workflow,
    WorkflowRun,
    list_steps,
)

_ARITHMETIC_STEPS = """\
import asyncio
from pathlib import Path

from tz_ps_workflow import Recovery, step


@step(name="arithmetic.add_one", version=1, recovery=Recovery.RECOMPUTE)
def add_one(value: float) -> float:
    return value + 1.0


@step(name="arithmetic.double_later", version=1)
async def double_later(value: float) -> float:
    await asyncio.sleep(0)
    return value * 2.0


@step(name="arithmetic.write", version=1)
def write(value: float, path: str) -> None:
    Path(path).write_text(repr(value), encoding="utf-8")


@step(name="arithmetic.fail", version=1)
def fail(value: float) -> float:
    raise RuntimeError("the cost table is missing")


@step(name="arithmetic.is_positive", version=1, recovery=Recovery.RECOMPUTE)
def is_positive(value: float) -> bool:
    return value > 0
"""

_LOOSE_STEPS = """\
from tz_ps_workflow import step


@step(name="loose.add_two", version=1)
def add_two(value: float) -> float:
    return value + 2.0
"""

_BROKEN_STEPS = """\
raise RuntimeError("the cost table is missing")
"""

_OTHER_ARITHMETIC_STEPS = """\
from tz_ps_workflow import step


@step(name="arithmetic.add_one", version=1)
def add_one_again(value: float) -> float:
    return value + 1.0
"""

_RUN_SECONDS = 30.0


@pytest.fixture
def steps(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "arithmetic-steps",
        {"arithmetic_steps.steps": _ARITHMETIC_STEPS},
        {"arithmetic": "arithmetic_steps.steps"},
    )
    return importlib.import_module("arithmetic_steps.steps")


def _wait(run: WorkflowRun) -> WorkflowRun:
    async def wait() -> WorkflowRun:
        return await run

    return asyncio.run(asyncio.wait_for(wait(), timeout=_RUN_SECONDS))


def _start_workflow() -> Workflow:
    return Workflow("arithmetic").add_variable("start", float).add_variable("path", str)


def _list_statuses(run: WorkflowRun) -> list[tuple[str, StepStatus]]:
    return [(record.step_key, record.status) for record in run.list_step_statuses()]


def test_a_step_of_an_installed_package_runs(steps: types.ModuleType, tmp_path: Path) -> None:
    # Arrange
    written = tmp_path / "out.txt"
    workflow = (
        _start_workflow()
        .add_step("add", steps.add_one, Var("start"))
        .add_step("write", steps.write, path=Var("path"))
    )

    # Act
    run = _wait(workflow.run(start=1.0, path=str(written)))

    # Assert
    assert run.get_status() is WorkflowRunStatus.SUCCEEDED
    assert written.read_text(encoding="utf-8") == "2.0"


def test_an_async_step_and_a_sync_step_run_in_one_workflow(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    written = tmp_path / "out.txt"
    workflow = (
        _start_workflow()
        .add_step("add", steps.add_one, Var("start"))
        .add_step("double", steps.double_later)
        .add_step("write", steps.write, path=Var("path"))
    )

    # Act
    run = _wait(workflow.run(start=1.0, path=str(written)))

    # Assert
    assert written.read_text(encoding="utf-8") == "4.0"
    assert _list_statuses(run) == [
        ("add", StepStatus.SUCCEEDED),
        ("double", StepStatus.SUCCEEDED),
        ("write", StepStatus.SUCCEEDED),
    ]


def test_a_step_that_raises_fails_the_run_and_its_status_records_the_error(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    written = tmp_path / "out.txt"
    workflow = (
        _start_workflow()
        .add_step("add", steps.add_one, Var("start"))
        .add_step("fail", steps.fail)
        .add_step("write", steps.write, path=Var("path"))
    )

    # Act
    run = _wait(workflow.run(start=1.0, path=str(written)))

    # Assert
    assert run.get_status() is WorkflowRunStatus.FAILED
    assert _list_statuses(run) == [("add", StepStatus.SUCCEEDED), ("fail", StepStatus.FAILED)]
    failed = run.list_step_statuses()[-1]
    assert (failed.error_type, failed.error_message) == (
        "RuntimeError",
        "the cost table is missing",
    )
    assert not written.exists()


def test_each_step_status_records_when_it_ran(steps: types.ModuleType, tmp_path: Path) -> None:
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    run = _wait(workflow.run(start=1.0, path=str(tmp_path / "out.txt")))

    (record,) = run.list_step_statuses()
    assert record.finished_at is not None
    assert record.started_at <= record.finished_at


def test_a_variable_with_no_value_takes_its_default(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    written = tmp_path / "out.txt"
    workflow = (
        Workflow("arithmetic")
        .add_variable("path", str)
        .add_variable("start", float, default=3.0)
        .add_step("add", steps.add_one, Var("start"))
        .add_step("write", steps.write, path=Var("path"))
    )

    # Act
    run = _wait(workflow.run(path=str(written)))

    # Assert
    assert written.read_text(encoding="utf-8") == "4.0"
    assert run.values == {"path": str(written), "start": 3.0}


def test_a_value_for_a_variable_the_workflow_does_not_have_is_refused(
    steps: types.ModuleType,
) -> None:
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    with pytest.raises(VariableNotFoundError, match="'stop'"):
        workflow.run(start=1.0, path="out.txt", stop=2.0)


def test_a_variable_with_no_value_and_no_default_is_refused(steps: types.ModuleType) -> None:
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    with pytest.raises(MissingArgumentError, match="'path'"):
        workflow.run(start=1.0)


def test_a_value_of_another_type_is_refused(steps: types.ModuleType) -> None:
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    with pytest.raises(TypeMismatchError, match="'start'.*'1'.*float"):
        workflow.run(start="1", path="out.txt")


def test_a_workflow_that_uses_no_step_of_a_broken_module_runs(
    install_step_package: Callable[..., None], steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    install_step_package(
        "broken-steps", {"broken_steps.steps": _BROKEN_STEPS}, {"broken": "broken_steps.steps"}
    )
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    # Act
    run = _wait(workflow.run(start=1.0, path=str(tmp_path / "out.txt")))

    # Assert
    assert run.get_status() is WorkflowRunStatus.SUCCEEDED


def test_a_workflow_that_uses_a_step_of_a_broken_module_is_refused_with_the_cause(
    install_step_package: Callable[..., None],
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    # Arrange
    install_step_package(
        "broken-steps", {"broken_steps.steps": _BROKEN_STEPS}, {"broken": "broken_steps.steps"}
    )
    list_steps()
    # The module imports now, as after a fix, but the steps were discovered while it failed.
    mended = build_step_module("broken_steps.steps", _LOOSE_STEPS)
    workflow = _start_workflow().add_step("add", mended.add_two, Var("start"))

    # Act, Assert
    with pytest.raises(StepPackageBrokenError, match="broken_steps.steps.*the cost table"):
        workflow.run(start=1.0, path="out.txt")


def test_a_step_name_that_two_packages_announce_is_refused_naming_both(
    install_step_package: Callable[..., None], steps: types.ModuleType
) -> None:
    install_step_package(
        "other-arithmetic-steps",
        {"other_arithmetic_steps.steps": _OTHER_ARITHMETIC_STEPS},
        {"arithmetic": "other_arithmetic_steps.steps"},
    )
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    with pytest.raises(DuplicateStepNameError, match="arithmetic-steps.*other-arithmetic-steps"):
        workflow.run(start=1.0, path="out.txt")


def test_a_step_that_no_entry_point_announces_is_refused(
    steps: types.ModuleType, build_step_module: Callable[[str, str], types.ModuleType]
) -> None:
    loose = build_step_module("loose_steps", _LOOSE_STEPS)
    workflow = _start_workflow().add_step("add", loose.add_two, Var("start"))

    with pytest.raises(UnknownStepError, match="'loose_steps'"):
        workflow.run(start=1.0, path="out.txt")


def test_a_workflow_with_a_condition_is_refused(steps: types.ModuleType) -> None:
    workflow = (
        _start_workflow()
        .add_step("add", steps.add_one, Var("start"))
        .add_condition(
            "if-positive",
            Var("start") > 0.0,
            then=Branch().add_step("double", steps.double_later),
            otherwise=Branch(),
        )
    )

    with pytest.raises(UnsupportedWorkflowError, match="'if-positive'"):
        workflow.run(start=1.0, path="out.txt")


def test_a_workflow_with_a_loop_is_refused(steps: types.ModuleType) -> None:
    body = (
        LoopBody()
        .add_step("positive", steps.is_positive)
        .set_finished_when(Output("positive"), value=LoopInput())
        .add_step("add", steps.add_one, LoopInput())
    )
    workflow = (
        _start_workflow()
        .add_step("start-value", steps.add_one, Var("start"))
        .add_loop_until("count-loop", body=body, max_passes=3)
    )

    with pytest.raises(UnsupportedWorkflowError, match="'count-loop'"):
        workflow.run(start=1.0, path="out.txt")


def test_a_step_called_with_no_id_is_a_plain_call(steps: types.ModuleType) -> None:
    assert steps.add_one(1.0) == 2.0


def test_a_step_called_with_an_id_outside_a_run_is_refused(steps: types.ModuleType) -> None:
    with pytest.raises(StepOutsideRunError, match="'add'"):
        steps.add_one(1.0, id="add")
