from __future__ import annotations

import asyncio
import importlib
import math
import threading
import types
from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_datawarehouse import ReservedProjectError
from tz_ps_models import ObjectKey, StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import (
    RUN_PROJECT,
    RUN_SECONDS,
    get_finished_run,
    list_step_keys_and_statuses,
)
from tz_ps_workflow import (
    Branch,
    DuplicateStepNameError,
    Finished,
    LoopBody,
    LoopInput,
    MissingArgumentError,
    OnLimit,
    Output,
    StepOutsideRunError,
    StepPackageBrokenError,
    TypeMismatchError,
    UnknownStepError,
    UnsupportedValueError,
    Var,
    VariableNotFoundError,
    Workflow,
    WorkflowRun,
    list_steps,
    loop_until,
)

from tz_ps_composer import ProjectNotFoundError
from tz_ps_composer.dependencies import get_object_store, get_workflow_run_store

_ARITHMETIC_STEPS = """\
import asyncio
import sys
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


@step(name="arithmetic.cancel", version=1)
async def cancel(value: float) -> float:
    raise asyncio.CancelledError()


@step(name="arithmetic.exit", version=1)
def exit_the_process(value: float) -> float:
    sys.exit(3)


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


@pytest.fixture
def steps(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "arithmetic-steps",
        {"arithmetic_steps.steps": _ARITHMETIC_STEPS},
        {"arithmetic": "arithmetic_steps.steps"},
    )
    return importlib.import_module("arithmetic_steps.steps")


def _start_workflow() -> Workflow:
    return Workflow("arithmetic").add_variable("start", float).add_variable("path", str)


def test_a_step_of_an_installed_package_runs(steps: types.ModuleType, tmp_path: Path) -> None:
    # Arrange
    written = tmp_path / "out.txt"
    workflow = (
        _start_workflow()
        .add_step("add", steps.add_one, Var("start"))
        .add_step("write", steps.write, path=Var("path"))
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(written)))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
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
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(written)))

    # Assert
    assert written.read_text(encoding="utf-8") == "4.0"
    assert list_step_keys_and_statuses(run) == [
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
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(written)))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert list_step_keys_and_statuses(run) == [
        ("add", StepStatus.SUCCEEDED),
        ("fail", StepStatus.FAILED),
    ]
    failed = run.list_step_statuses()[-1]
    assert (failed.error_type, failed.error_message) == (
        "RuntimeError",
        "the cost table is missing",
    )
    assert not written.exists()


@pytest.mark.filterwarnings("error::pytest.PytestUnhandledThreadExceptionWarning")
def test_a_step_that_is_cancelled_cancels_the_run_and_its_status_records_the_cancel(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        _start_workflow()
        .add_step("add", steps.add_one, Var("start"))
        .add_step("cancel", steps.cancel)
        .add_step("add-again", steps.add_one)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=""))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.CANCELLED
    assert list_step_keys_and_statuses(run) == [
        ("add", StepStatus.SUCCEEDED),
        ("cancel", StepStatus.CANCELLED),
    ]
    assert run.list_step_statuses()[-1].finished_at is not None


@pytest.mark.filterwarnings("error::pytest.PytestUnhandledThreadExceptionWarning")
def test_a_step_that_exits_fails_the_run_and_its_status_records_the_exit(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = (
        _start_workflow()
        .add_step("add", steps.add_one, Var("start"))
        .add_step("exit", steps.exit_the_process)
        .add_step("add-again", steps.add_one)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=""))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert list_step_keys_and_statuses(run) == [
        ("add", StepStatus.SUCCEEDED),
        ("exit", StepStatus.FAILED),
    ]
    exited = run.list_step_statuses()[-1]
    assert (exited.error_type, exited.error_message) == ("SystemExit", "3")


def test_each_step_status_records_when_it_ran(steps: types.ModuleType, tmp_path: Path) -> None:
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    run = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=1.0, path=str(tmp_path / "out.txt"))
    )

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
    run = get_finished_run(workflow.run(project=RUN_PROJECT, path=str(written)))

    # Assert
    assert written.read_text(encoding="utf-8") == "4.0"
    assert run.values == {"path": str(written), "start": 3.0}


def test_a_value_for_a_variable_the_workflow_does_not_have_is_refused(
    steps: types.ModuleType,
) -> None:
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    with pytest.raises(VariableNotFoundError, match="'stop'"):
        workflow.run(project=RUN_PROJECT, start=1.0, path="out.txt", stop=2.0)


def test_a_variable_with_no_value_and_no_default_is_refused(steps: types.ModuleType) -> None:
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    with pytest.raises(MissingArgumentError, match="'path'"):
        workflow.run(project=RUN_PROJECT, start=1.0)


def _list_stored_modules() -> list[str]:
    return list(get_object_store().iterate_keys_under(ObjectKey("workflow-code")))


def test_a_run_that_names_no_project_is_refused_before_anything_runs(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    # Act
    with pytest.raises(TypeError, match="'project'"):
        workflow.run(start=1.0, path="out.txt")  # type: ignore[call-arg]

    # Assert
    assert _list_stored_modules() == []


def test_a_project_that_is_not_text_is_refused_before_anything_runs(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    # Act
    with pytest.raises(TypeMismatchError, match="project None"):
        workflow.run(project=None, start=1.0, path="out.txt")  # type: ignore[arg-type]

    # Assert
    assert _list_stored_modules() == []


def test_a_project_that_does_not_exist_is_refused_before_anything_runs(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    # Act
    with pytest.raises(ProjectNotFoundError, match="'Dmeo'"):
        workflow.run(project="Dmeo", start=1.0, path="out.txt")

    # Assert
    assert _list_stored_modules() == []
    assert get_workflow_run_store().list_unowned_runs(since=math.inf) == []


def test_the_unassigned_project_is_refused_before_anything_runs(
    steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    # Act
    with pytest.raises(ReservedProjectError, match="''"):
        workflow.run(project="", start=1.0, path="out.txt")

    # Assert
    assert _list_stored_modules() == []
    assert get_workflow_run_store().list_unowned_runs(since=math.inf) == []


def test_a_value_of_another_type_is_refused(steps: types.ModuleType) -> None:
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    with pytest.raises(TypeMismatchError, match="'start'.*'1'.*float"):
        workflow.run(project=RUN_PROJECT, start="1", path="out.txt")


@pytest.mark.parametrize(
    "value", [math.inf, -math.inf, math.nan], ids=["infinity", "minus-infinity", "nan"]
)
def test_a_value_that_is_not_a_finite_number_is_refused(
    steps: types.ModuleType, value: float
) -> None:
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    with pytest.raises(UnsupportedValueError, match="'start'"):
        workflow.run(project=RUN_PROJECT, start=value, path="out.txt")


def test_a_workflow_that_uses_no_step_of_a_broken_module_runs(
    install_step_package: Callable[..., None], steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    install_step_package(
        "broken-steps", {"broken_steps.steps": _BROKEN_STEPS}, {"broken": "broken_steps.steps"}
    )
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    # Act
    run = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=1.0, path=str(tmp_path / "out.txt"))
    )

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED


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
        workflow.run(project=RUN_PROJECT, start=1.0, path="out.txt")


@pytest.mark.parametrize(
    ("module", "function_name"),
    [("arithmetic_steps.steps", "add_one"), ("other_arithmetic_steps.steps", "add_one_again")],
    ids=["first-package", "second-package"],
)
def test_a_step_name_that_two_packages_announce_is_refused_naming_both(
    install_step_package: Callable[..., None],
    steps: types.ModuleType,
    module: str,
    function_name: str,
) -> None:
    # Arrange
    install_step_package(
        "other-arithmetic-steps",
        {"other_arithmetic_steps.steps": _OTHER_ARITHMETIC_STEPS},
        {"arithmetic": "other_arithmetic_steps.steps"},
    )
    function = getattr(importlib.import_module(module), function_name)
    workflow = _start_workflow().add_step("add", function, Var("start"))

    # Act
    with pytest.raises(DuplicateStepNameError) as refused:
        workflow.run(project=RUN_PROJECT, start=1.0, path="out.txt")

    # Assert
    assert "'arithmetic-steps'" in str(refused.value)
    assert "'other-arithmetic-steps'" in str(refused.value)


def test_a_step_of_a_module_that_two_entry_points_announce_runs(
    install_step_package: Callable[..., None],
) -> None:
    # Arrange
    install_step_package(
        "arithmetic-steps",
        {"arithmetic_steps.steps": _ARITHMETIC_STEPS},
        {"arithmetic": "arithmetic_steps.steps", "arithmetic_alias": "arithmetic_steps.steps"},
    )
    steps = importlib.import_module("arithmetic_steps.steps")
    workflow = _start_workflow().add_step("add", steps.add_one, Var("start"))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=""))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED


def test_a_step_that_no_entry_point_announces_is_refused(
    steps: types.ModuleType, build_step_module: Callable[[str, str], types.ModuleType]
) -> None:
    loose = build_step_module("loose_steps", _LOOSE_STEPS)
    workflow = _start_workflow().add_step("add", loose.add_two, Var("start"))

    with pytest.raises(UnknownStepError, match="'loose_steps'"):
        workflow.run(project=RUN_PROJECT, start=1.0, path="out.txt")


def _start_counting_workflow(steps: types.ModuleType) -> Workflow:
    return (
        _start_workflow().add_variable("goal", float).add_step("first", steps.add_one, Var("start"))
    )


def _build_counting_body(steps: types.ModuleType) -> LoopBody:
    return (
        LoopBody()
        .add_step("add", steps.add_one, LoopInput())
        .set_finished_when(Output("add") > Var("goal"), value=Output("add"))
    )


def test_a_loop_runs_its_passes_from_1_until_its_stop_condition_holds(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    written = tmp_path / "out.txt"
    workflow = (
        _start_counting_workflow(steps)
        .add_loop_until("count", body=_build_counting_body(steps), max_passes=5)
        .add_step("write", steps.write, path=Var("path"))
    )

    # Act
    run = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=1.0, path=str(written), goal=4.5)
    )

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert list_step_keys_and_statuses(run) == [
        ("first", StepStatus.SUCCEEDED),
        ("count", StepStatus.SUCCEEDED),
        ("count/1", StepStatus.SUCCEEDED),
        ("count/1/add", StepStatus.SUCCEEDED),
        ("count/2", StepStatus.SUCCEEDED),
        ("count/2/add", StepStatus.SUCCEEDED),
        ("count/3", StepStatus.SUCCEEDED),
        ("count/3/add", StepStatus.SUCCEEDED),
        ("write", StepStatus.SUCCEEDED),
    ]
    assert all(record.item is None for record in run.list_step_statuses())
    assert written.read_text(encoding="utf-8") == "5.0"


def test_a_loop_at_its_pass_limit_ends_the_run_as_not_converged_and_keeps_its_last_pass(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    written = tmp_path / "out.txt"
    workflow = (
        _start_counting_workflow(steps)
        .add_loop_until("count", body=_build_counting_body(steps), max_passes=2)
        .add_step("write", steps.write, path=Var("path"))
    )

    # Act
    run = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=1.0, path=str(written), goal=10.0)
    )

    # Assert
    assert run.get_status().status is WorkflowRunStatus.NOT_CONVERGED
    assert list_step_keys_and_statuses(run) == [
        ("first", StepStatus.SUCCEEDED),
        ("count", StepStatus.NOT_CONVERGED),
        ("count/1", StepStatus.SUCCEEDED),
        ("count/1/add", StepStatus.SUCCEEDED),
        ("count/2", StepStatus.SUCCEEDED),
        ("count/2/add", StepStatus.SUCCEEDED),
    ]
    assert not written.exists()


@pytest.mark.parametrize(
    ("goal", "loop_status", "branch", "skipped", "value"),
    [
        (10.0, StepStatus.NOT_CONVERGED, "apart", "kept", "4.0"),
        (2.5, StepStatus.SUCCEEDED, "kept", "apart", "3.0"),
    ],
    ids=["at-the-limit", "converged"],
)
def test_a_loop_that_continues_at_its_limit_gives_its_value_and_whether_it_converged(
    steps: types.ModuleType,
    tmp_path: Path,
    goal: float,
    loop_status: StepStatus,
    branch: str,
    skipped: str,
    value: str,
) -> None:
    # Arrange
    written = tmp_path / "out.txt"
    result = Output("count")
    workflow = (
        _start_counting_workflow(steps)
        .add_loop_until(
            "count", body=_build_counting_body(steps), max_passes=2, on_limit=OnLimit.CONTINUE
        )
        .add_condition(
            "if-converged",
            result.is_converged,
            then=Branch().add_step("kept", steps.write, result.value, path=Var("path")),
            otherwise=Branch().add_step("apart", steps.write, result.value, path=Var("path")),
        )
    )

    # Act
    run = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=1.0, path=str(written), goal=goal)
    )

    # Assert
    statuses = dict(list_step_keys_and_statuses(run))
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert (statuses["count"], statuses[branch]) == (loop_status, StepStatus.SUCCEEDED)
    assert skipped not in statuses
    assert written.read_text(encoding="utf-8") == value


def test_a_loop_inside_a_loop_keys_each_step_with_the_pass_of_each_loop(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    written = tmp_path / "out.txt"
    outer = (
        LoopBody()
        .add_loop_until("inner", body=_build_counting_body(steps), max_passes=3)
        .add_step("double", steps.double_later)
        .set_finished_when(Output("double") > Var("limit"), value=Output("double"))
    )
    workflow = (
        _start_counting_workflow(steps)
        .add_variable("limit", float)
        .add_loop_until("outer", body=outer, max_passes=3)
        .add_step("write", steps.write, path=Var("path"))
    )

    # Act
    run = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=1.0, path=str(written), goal=3.5, limit=20.0)
    )

    # Assert
    assert [key for key, _ in list_step_keys_and_statuses(run)] == [
        "first",
        "outer",
        "outer/1",
        "outer/1/inner",
        "outer/1/inner/1",
        "outer/1/inner/1/add",
        "outer/1/inner/2",
        "outer/1/inner/2/add",
        "outer/1/double",
        "outer/2",
        "outer/2/inner",
        "outer/2/inner/1",
        "outer/2/inner/1/add",
        "outer/2/double",
        "outer/3",
        "outer/3/inner",
        "outer/3/inner/1",
        "outer/3/inner/1/add",
        "outer/3/double",
        "write",
    ]
    assert written.read_text(encoding="utf-8") == "38.0"


def test_a_pass_limit_below_1_fails_the_loop_before_its_first_pass(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    workflow = (
        _start_counting_workflow(steps)
        .add_variable("limit", int)
        .add_loop_until("count", body=_build_counting_body(steps), max_passes=Var("limit"))
    )

    # Act
    run = get_finished_run(
        workflow.run(
            project=RUN_PROJECT, start=1.0, path=str(tmp_path / "out.txt"), goal=4.5, limit=0
        )
    )

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert list_step_keys_and_statuses(run) == [
        ("first", StepStatus.SUCCEEDED),
        ("count", StepStatus.FAILED),
    ]
    assert run.list_step_statuses()[-1].error_type == "InvalidPassLimitError"


def test_a_step_that_fails_in_a_pass_fails_its_loop_and_the_run(
    steps: types.ModuleType, tmp_path: Path
) -> None:
    body = (
        LoopBody()
        .add_step("fail", steps.fail, LoopInput())
        .set_finished_when(Output("fail") > Var("goal"), value=Output("fail"))
    )
    workflow = _start_counting_workflow(steps).add_loop_until("count", body=body, max_passes=3)

    run = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=1.0, path=str(tmp_path / "out.txt"), goal=4.5)
    )

    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert list_step_keys_and_statuses(run) == [
        ("first", StepStatus.SUCCEEDED),
        ("count", StepStatus.FAILED),
        ("count/1", StepStatus.FAILED),
        ("count/1/fail", StepStatus.FAILED),
    ]


@pytest.mark.parametrize(
    ("start", "branch", "value"), [(1.0, "plus", "2.0"), (-5.0, "double", "-10.0")]
)
def test_a_condition_runs_one_branch_and_the_other_branch_has_no_rows(
    steps: types.ModuleType, tmp_path: Path, start: float, branch: str, value: str
) -> None:
    # Arrange
    written = tmp_path / "out.txt"
    workflow = (
        _start_workflow()
        .add_step("first", steps.add_one, Var("start"))
        .add_condition(
            "if-positive",
            Var("start") > 0.0,
            then=Branch().add_step("plus", steps.add_one, Var("start")),
            otherwise=Branch().add_step("double", steps.double_later, Var("start")),
        )
        .add_step("write", steps.write, path=Var("path"))
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=start, path=str(written)))

    # Assert
    assert list_step_keys_and_statuses(run) == [
        ("first", StepStatus.SUCCEEDED),
        (branch, StepStatus.SUCCEEDED),
        ("write", StepStatus.SUCCEEDED),
    ]
    assert written.read_text(encoding="utf-8") == value


def test_a_loop_called_outside_a_run_is_refused() -> None:
    with pytest.raises(StepOutsideRunError, match="'count'"):
        loop_until(lambda value: Finished(value), start=1.0, max_passes=1, id="count")


def test_a_step_called_with_no_id_is_a_plain_call(steps: types.ModuleType) -> None:
    assert steps.add_one(1.0) == 2.0


def test_a_step_called_with_an_id_outside_a_run_is_refused(steps: types.ModuleType) -> None:
    with pytest.raises(StepOutsideRunError, match="'add'"):
        steps.add_one(1.0, id="add")


_ALIASING_STEPS = """\
from tz_ps_workflow import step


@step(name="aliases.add_one", version=1)
def add_one(value: float) -> float:
    return value + 1.0


add_one_v0 = add_one
"""


def test_a_step_that_its_module_holds_under_two_names_runs(
    install_step_package: Callable[..., None],
) -> None:
    install_step_package(
        "aliasing-steps",
        {"aliasing_steps.steps": _ALIASING_STEPS},
        {"aliases": "aliasing_steps.steps"},
    )
    aliases = importlib.import_module("aliasing_steps.steps")
    workflow = (
        Workflow("aliased")
        .add_variable("start", float)
        .add_step("add", aliases.add_one, Var("start"))
    )

    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED


_WAITING_STEPS = """\
import asyncio
import threading

from tz_ps_workflow import step

started = threading.Event()
released = threading.Event()
seen: list[tuple[int, asyncio.AbstractEventLoop]] = []


@step(name="waiting.wait_for_release", version=1)
def wait_for_release(value: float) -> float:
    started.set()
    released.wait(timeout=30.0)
    return value


@step(name="waiting.note_the_loop", version=1)
async def note_the_loop(value: float) -> float:
    seen.append((threading.get_ident(), asyncio.get_running_loop()))
    return value
"""


@pytest.fixture
def waiting(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "waiting-steps", {"waiting_steps.steps": _WAITING_STEPS}, {"waiting": "waiting_steps.steps"}
    )
    return importlib.import_module("waiting_steps.steps")


def _start_waiting_workflow(step_id: str, function: Callable[..., object]) -> Workflow:
    return (
        Workflow("waiting").add_variable("start", float).add_step(step_id, function, Var("start"))
    )


def test_a_run_started_while_an_event_loop_runs_uses_a_loop_and_a_thread_of_its_own(
    waiting: types.ModuleType,
) -> None:
    # Arrange
    workflow = _start_waiting_workflow("note", waiting.note_the_loop)

    async def start_and_wait() -> tuple[WorkflowRun, asyncio.AbstractEventLoop]:
        run = workflow.run(project=RUN_PROJECT, start=1.0)
        await run
        return run, asyncio.get_running_loop()

    # Act
    run, notebook_loop = asyncio.run(asyncio.wait_for(start_and_wait(), timeout=RUN_SECONDS))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    ((thread, loop),) = waiting.seen
    assert loop is not notebook_loop
    assert thread != threading.get_ident()


def test_run_answers_while_its_first_step_still_runs(waiting: types.ModuleType) -> None:
    # Arrange
    workflow = _start_waiting_workflow("wait", waiting.wait_for_release)

    # Act
    run = workflow.run(project=RUN_PROJECT, start=1.0)

    # Assert
    try:
        assert waiting.started.wait(timeout=RUN_SECONDS)
        assert run.get_status().status is WorkflowRunStatus.RUNNING
        assert list_step_keys_and_statuses(run) == [("wait", StepStatus.RUNNING)]
    finally:
        waiting.released.set()
    assert get_finished_run(run).get_status().status is WorkflowRunStatus.SUCCEEDED


def test_a_step_inside_a_branch_that_no_entry_point_announces_is_refused(
    steps: types.ModuleType, build_step_module: Callable[[str, str], types.ModuleType]
) -> None:
    loose = build_step_module("loose_steps", _LOOSE_STEPS)
    workflow = (
        _start_workflow()
        .add_step("first", steps.add_one, Var("start"))
        .add_condition(
            "if-positive",
            Var("start") > 0.0,
            then=Branch().add_step("plus", loose.add_two),
            otherwise=Branch(),
        )
    )

    with pytest.raises(UnknownStepError, match="'loose_steps'"):
        workflow.run(project=RUN_PROJECT, start=1.0, path="out.txt")
