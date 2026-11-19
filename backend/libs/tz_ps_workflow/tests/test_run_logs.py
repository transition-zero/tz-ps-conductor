from __future__ import annotations

import importlib
import re
import types
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Final
from uuid import uuid4

import pytest
from tz_ps_models import StepRecord, WorkflowRunRequest
from tz_ps_ports import InProcessStepRecorder, StepNotRecordedError
from tz_ps_testing.workflow_runs import NO_DELETIONS, RUN_PROJECT, get_finished_run, write_run_code
from tz_ps_workflow import (
    Branch,
    LoopBody,
    LoopInput,
    LoopItem,
    Output,
    PassNumber,
    Var,
    Workflow,
    WorkflowRun,
)
from tz_ps_workflow._durable_runs import WorkflowEngine
from tz_ps_workflow._generator import build_module_text

from tz_ps_conductor.dependencies import (
    build_logging_config,
    get_object_store,
    get_workflow_run_store,
)

_LOGGED_STEPS = """\
import logging
import math
import sys

from tz_ps_workflow import Recovery, step

logger = logging.getLogger("tz_ps_workflow.tests.logged_steps")


class NegativeAmountError(Exception):
    pass


@step(name="logged.list_amounts", version=1, recovery=Recovery.RECOMPUTE)
def list_amounts(value: float, amounts: list[int]) -> tuple[int, ...]:
    return tuple(amounts)


@step(name="logged.list_endless_amounts", version=1, recovery=Recovery.RECOMPUTE)
def list_endless_amounts(value: float) -> tuple[float, ...]:
    return (5.0, math.inf)


@step(name="logged.add", version=1)
def add(value: float, amount: int) -> float:
    logger.info("adding %s", amount)
    if amount < 0:
        raise NegativeAmountError(f"the amount {amount} is below 0")
    return value + amount


@step(name="logged.exit_with_code", version=1)
def exit_with_code(value: float, code: int) -> float:
    sys.exit(code)


@step(name="logged.double", version=1, recovery=Recovery.RECOMPUTE)
def double(value: float) -> float:
    return value * 2
"""

# The format of tz_ps_conductor.logging_config, with the context ids as group 3.
_LINE: Final = re.compile(r"\S+ \S+ (\w+) (\S+?)(?: \[([^\]]*)\])? (.*)")


@dataclass(frozen=True)
class _LogLine:
    level: str
    context: dict[str, str]
    message: str


@pytest.fixture
def steps(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "logged-steps", {"logged_steps.steps": _LOGGED_STEPS}, {"logged": "logged_steps.steps"}
    )
    return importlib.import_module("logged_steps.steps")


@pytest.fixture
def log_file() -> Path:
    file = build_logging_config().file
    assert file is not None
    assert file.path is not None
    return Path(file.path)


def _build_workflow(steps: types.ModuleType, amounts: list[int], body: LoopBody) -> Workflow:
    return (
        Workflow("logs")
        .add_variable("start", float)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=amounts)
        .add_for_each("count", start=Var("start"), items=Output("amounts"), body=body)
    )


def _build_adding_body(steps: types.ModuleType) -> LoopBody:
    return LoopBody().add_step("add", steps.add, LoopInput(), LoopItem())


def _read_lines(log_file: Path) -> list[_LogLine]:
    lines: list[_LogLine] = []
    for text in log_file.read_text(encoding="utf-8").splitlines():
        matched = _LINE.fullmatch(text)
        if matched is not None:
            context = dict(pair.split("=", 1) for pair in (matched[3] or "").split())
            lines.append(_LogLine(matched[1], context, matched[4]))
    return lines


def _read_run_lines(log_file: Path, run: WorkflowRun) -> list[_LogLine]:
    return [
        line for line in _read_lines(log_file) if line.context.get("workflow_run") == run.run_id
    ]


def _read_rows(run: WorkflowRun) -> dict[str, StepRecord]:
    return {record.step_key: record for record in run.list_step_statuses()}


def _build_seconds_text(row: StepRecord) -> str:
    assert row.finished_at is not None
    return f"{(row.finished_at - row.started_at).total_seconds():.3f}"


def test_a_record_that_a_step_makes_holds_the_workflow_run_id_and_the_step_key(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3], _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    adding = [line for line in _read_lines(log_file) if line.message.startswith("adding")]
    assert [(line.context, line.message) for line in adding] == [
        ({"workflow_run": run.run_id, "step": "count/1/add"}, "adding 5"),
        ({"workflow_run": run.run_id, "step": "count/2/add"}, "adding 3"),
    ]


def test_the_start_and_the_end_of_each_pass_have_one_info_line_with_the_item_and_the_seconds(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3], _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    rows = _read_rows(run)
    passes = [line for line in _read_run_lines(log_file, run) if line.message.startswith("pass")]
    assert [(line.level, line.context["step"], line.message) for line in passes] == [
        ("INFO", "count/1", "pass 'count/1' started, with the item 5"),
        (
            "INFO",
            "count/1",
            f"pass 'count/1' ended after {_build_seconds_text(rows['count/1'])} seconds, "
            "with the item 5: succeeded",
        ),
        ("INFO", "count/2", "pass 'count/2' started, with the item 3"),
        (
            "INFO",
            "count/2",
            f"pass 'count/2' ended after {_build_seconds_text(rows['count/2'])} seconds, "
            "with the item 3: succeeded",
        ),
    ]


def test_a_failed_pass_logs_its_end_with_the_status_failed(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [-3], _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    seconds = _build_seconds_text(_read_rows(run)["count/1"])
    passes = [
        line.message for line in _read_run_lines(log_file, run) if line.message.startswith("pass")
    ]
    assert passes == [
        "pass 'count/1' started, with the item -3",
        f"pass 'count/1' ended after {seconds} seconds, with the item -3: failed",
    ]


class _NotRecordingRecorder(InProcessStepRecorder):
    """Runs each step, and then cannot record it, as DBOS cannot once its runtime stops."""

    def run_step[**P, R](
        self, step_key: str, function: Callable[P, R], /, *args: P.args, **kwargs: P.kwargs
    ) -> R:
        try:
            function(*args, **kwargs)
        finally:
            raise StepNotRecordedError(step_key)


def test_a_pass_that_the_recorder_stops_logs_its_start_and_no_end(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3], _build_adding_body(steps))
    code_hash = write_run_code(get_object_store(), build_module_text(workflow._graph, "logs.py"))
    run_id = uuid4().hex
    request = WorkflowRunRequest(code_hash=code_hash, values={"start": 10.0})
    get_workflow_run_store().create(run_id, request, executor_id="this-test")
    engine = WorkflowEngine(get_workflow_run_store(), get_object_store(), NO_DELETIONS)

    # Act
    with pytest.raises(StepNotRecordedError):
        engine.run(run_id, _NotRecordingRecorder())

    # Assert
    passes = [line for line in _read_lines(log_file) if line.message.startswith("pass")]
    assert [(line.context, line.message) for line in passes] == [
        ({"workflow_run": run_id, "step": "count/1"}, "pass 'count/1' started, with the item 5")
    ]


def test_a_pass_of_loop_until_logs_its_start_and_its_end_with_no_item(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("add", steps.add, LoopInput(), 1)
        .set_finished_when(PassNumber() >= 2, value=Output("add"))
    )
    workflow = (
        Workflow("logs")
        .add_variable("start", float)
        .add_step("double", steps.double, Var("start"))
        .add_loop_until("raise", max_passes=5, body=body)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    rows = _read_rows(run)
    passes = [
        line.message for line in _read_run_lines(log_file, run) if line.message.startswith("pass")
    ]
    assert passes == [
        "pass 'raise/1' started",
        f"pass 'raise/1' ended after {_build_seconds_text(rows['raise/1'])} seconds: succeeded",
        "pass 'raise/2' started",
        f"pass 'raise/2' ended after {_build_seconds_text(rows['raise/2'])} seconds: succeeded",
    ]


def test_the_end_of_each_record_step_has_one_info_line_and_a_recompute_step_has_none(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    body = _build_adding_body(steps).add_step("double", steps.double, Output("add"))
    workflow = _build_workflow(steps, [5, 3], body)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    rows = _read_rows(run)
    ends = [line for line in _read_run_lines(log_file, run) if line.message.startswith("step")]
    assert [(line.level, line.context["step"], line.message) for line in ends] == [
        (
            "INFO",
            key,
            f"step {key!r} ended after {_build_seconds_text(rows[key])} seconds: succeeded",
        )
        for key in ("count/1/add", "count/2/add")
    ]


@pytest.mark.parametrize("step_name", ["add", "exit_with_code"])
def test_a_record_step_that_fails_logs_its_end_with_the_status_failed(
    steps: types.ModuleType, log_file: Path, step_name: str
) -> None:
    # Arrange
    workflow = (
        Workflow("logs")
        .add_variable("start", float)
        .add_step("fail", getattr(steps, step_name), Var("start"), -1)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    seconds = _build_seconds_text(_read_rows(run)["fail"])
    ends = [line for line in _read_run_lines(log_file, run) if line.message.startswith("step")]
    assert [(line.level, line.context["step"], line.message) for line in ends] == [
        ("INFO", "fail", f"step 'fail' ended after {seconds} seconds: failed")
    ]


def test_the_warning_at_the_end_of_a_failed_run_names_the_failed_step_key_and_its_item(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, -3, 7], _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    warnings = [line.message for line in _read_run_lines(log_file, run) if line.level == "WARNING"]
    assert warnings == [
        f"workflow run {run.run_id} failed at the step key 'count/2/add', with the item -3: "
        "NegativeAmountError: the amount -3 is below 0"
    ]


def test_the_warning_of_a_step_that_failed_outside_a_loop_names_its_key_and_no_item(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    workflow = (
        Workflow("logs").add_variable("start", float).add_step("add", steps.add, Var("start"), -1)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    warnings = [line.message for line in _read_run_lines(log_file, run) if line.level == "WARNING"]
    assert warnings == [
        f"workflow run {run.run_id} failed at the step key 'add': "
        "NegativeAmountError: the amount -1 is below 0"
    ]


def test_the_warning_of_a_loop_that_failed_before_its_first_pass_names_the_loop_and_no_item(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    body = LoopBody().add_step("add", steps.add, LoopInput(), 1)
    workflow = (
        Workflow("logs")
        .add_variable("start", float)
        .add_step("amounts", steps.list_endless_amounts, Var("start"))
        .add_for_each("count", start=Var("start"), items=Output("amounts"), body=body)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    lines = _read_run_lines(log_file, run)
    assert not [line for line in lines if line.message.startswith("pass")]
    assert [line.message for line in lines if line.level == "WARNING"] == [
        f"workflow run {run.run_id} failed at the step key 'count': UnsupportedValueError: the "
        "item of the pass 'count/2' holds inf, and a plain value holds only finite floats"
    ]


def test_the_warning_of_a_step_in_a_loop_until_inside_a_loop_over_a_list_names_the_outer_item(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    inner = (
        LoopBody()
        .add_step("add", steps.add, LoopInput(), -1)
        .set_finished_when(PassNumber() >= 2, value=Output("add"))
    )
    workflow = _build_workflow(
        steps, [5, 3], LoopBody().add_loop_until("inner", max_passes=2, body=inner)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    warnings = [line.message for line in _read_run_lines(log_file, run) if line.level == "WARNING"]
    assert warnings == [
        f"workflow run {run.run_id} failed at the step key 'count/1/inner/1/add', with the item 5: "
        "NegativeAmountError: the amount -1 is below 0"
    ]


def test_the_warning_of_a_step_in_a_loop_over_a_list_inside_another_names_the_inner_item(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    outer = (
        LoopBody()
        .add_step("inner-amounts", steps.list_amounts, LoopInput(), amounts=[10, -20])
        .add_for_each(
            "inner",
            start=LoopInput(),
            items=Output("inner-amounts"),
            body=_build_adding_body(steps),
        )
    )
    workflow = _build_workflow(steps, [1, 2], outer)

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    warnings = [line.message for line in _read_run_lines(log_file, run) if line.level == "WARNING"]
    assert warnings == [
        f"workflow run {run.run_id} failed at the step key 'count/1/inner/2/add', with the item "
        "-20: NegativeAmountError: the amount -20 is below 0"
    ]


def test_the_warning_of_a_condition_that_divides_by_zero_in_a_pass_names_the_pass_and_its_item(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    body = _build_adding_body(steps).add_condition(
        "if-high",
        Output("add") / Var("zero") > 1.0,
        then=Branch().add_step("double", steps.double, Output("add")),
        otherwise=Branch(),
    )
    workflow = (
        Workflow("logs")
        .add_variable("start", float)
        .add_variable("zero", int, default=0)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=[5, 3])
        .add_for_each("count", start=Var("start"), items=Output("amounts"), body=body)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0))

    # Assert
    warnings = [line.message for line in _read_run_lines(log_file, run) if line.level == "WARNING"]
    assert warnings == [
        f"workflow run {run.run_id} failed at the step key 'count/1', with the item 5: "
        "the condition 'if-high' divides by zero in the pass 'count/1'"
    ]


def test_a_stopped_run_logs_the_pass_that_the_stop_cuts_and_its_stop_and_no_warning(
    steps: types.ModuleType, log_file: Path
) -> None:
    # Arrange
    workflow = _build_workflow(steps, [5, 3], _build_adding_body(steps))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, up_to="count/1/add"))

    # Assert
    lines = _read_run_lines(log_file, run)
    seconds = _build_seconds_text(_read_rows(run)["count/1"])
    assert [line.message for line in lines if line.message.startswith("pass")] == [
        "pass 'count/1' started, with the item 5",
        f"pass 'count/1' ended after {seconds} seconds, with the item 5: stopped",
    ]
    assert [(line.level, line.message) for line in lines if "stopped after" in line.message] == [
        ("INFO", f"workflow run {run.run_id} stopped after the step key 'count/1/add'")
    ]
    assert not [line for line in lines if line.level == "WARNING"]
