from __future__ import annotations

import importlib
import logging
import types
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from tz_ps_models import ObjectKey, StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import (
    EarlierOutputNotFoundError,
    EarlierRunNotEndedError,
    LoopBody,
    LoopInput,
    LoopItem,
    LoopItemChangedError,
    Output,
    Previous,
    StepKeyNotFoundError,
    TypeMismatchError,
    Var,
    Workflow,
    WorkflowRun,
)
from tz_ps_workflow.graph import NodeStatus

from tz_ps_composer.dependencies import get_object_store, get_workflow_run_store

_REUSE_STEPS = """\
import threading
from pathlib import Path

from tz_ps_workflow import Recovery, step

released = threading.Event()
amounts_started = threading.Event()


def _note(path: str, line: str) -> None:
    with Path(path).open("a", encoding="utf-8") as calls:
        calls.write(line + "\\n")


@step(name="reuse.list_amounts", version=1, recovery=Recovery.RECOMPUTE)
def list_amounts(value: float, amounts: list[int], path: str) -> tuple[int, ...]:
    _note(path, "list_amounts")
    return tuple(amounts)


@step(name="reuse.add", version=1)
def add(value: float, amount: int, path: str) -> float:
    _note(path, f"add {amount}")
    return value + amount


@step(name="reuse.add_again", version=1, recovery=Recovery.RECOMPUTE)
def add_again(value: float, amount: int, path: str) -> float:
    _note(path, f"add_again {value}")
    return value + amount


@step(name="reuse.list_amounts_when_released", version=1, recovery=Recovery.RECOMPUTE)
def list_amounts_when_released(value: float, amounts: list[int], path: str) -> tuple[int, ...]:
    amounts_started.set()
    released.wait(timeout=30.0)
    return tuple(amounts)


@step(name="reuse.wait_for_release", version=1)
def wait_for_release(value: float) -> float:
    released.wait(timeout=30.0)
    return value
"""

_FOUR_AMOUNTS = [5, 3, 7, 2]


@pytest.fixture
def steps(install_step_package: Callable[..., None]) -> Iterator[types.ModuleType]:
    install_step_package(
        "reuse-steps", {"reuse_steps.steps": _REUSE_STEPS}, {"reuse": "reuse_steps.steps"}
    )
    steps = importlib.import_module("reuse_steps.steps")
    yield steps
    steps.released.set()


@pytest.fixture
def calls(tmp_path: Path) -> Path:
    return tmp_path / "calls.txt"


def _build_body(steps: types.ModuleType) -> LoopBody:
    return (
        LoopBody()
        .add_step("add", steps.add, LoopInput(), LoopItem(), path=Var("path"))
        .add_step("again", steps.add_again, Output("add"), 1, path=Var("path"))
    )


def _build_workflow(steps: types.ModuleType, amounts: list[int] = _FOUR_AMOUNTS) -> Workflow:
    return (
        Workflow("reuse")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("first", steps.add, Var("start"), 0, path=Var("path"))
        .add_step("amounts", steps.list_amounts, Output("first"), amounts=amounts, path=Var("path"))
        .add_for_each(
            "count", start=Output("first"), items=Output("amounts"), body=_build_body(steps)
        )
    )


def _run_earlier(steps: types.ModuleType, calls: Path, up_to: str | None = None) -> WorkflowRun:
    workflow = _build_workflow(steps)
    run = workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls), up_to=up_to)
    return get_finished_run(run)


def _read_calls_after(calls: Path, run: Callable[[], WorkflowRun]) -> tuple[WorkflowRun, list[str]]:
    before = len(calls.read_text(encoding="utf-8").splitlines())
    ended = get_finished_run(run())
    return ended, calls.read_text(encoding="utf-8").splitlines()[before:]


def _list_reuses(run: WorkflowRun) -> dict[str, tuple[StepStatus, str | None]]:
    return {
        record.step_key: (record.status, record.reused_from_run_id)
        for record in run.list_step_statuses()
    }


def _count_runs() -> int:
    return get_workflow_run_store().read_count()


def test_a_run_from_pass_3_reuses_passes_1_and_2_and_runs_the_passes_from_3(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)

    # Act
    again, called = _read_calls_after(
        calls, lambda: _build_workflow(steps).run_from(earlier, "count/3")
    )

    # Assert
    assert again.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert called == ["list_amounts", "add 7", "add_again 27.0", "add 2", "add_again 30.0"]
    reused = (StepStatus.REUSED, earlier.run_id)
    succeeded = (StepStatus.SUCCEEDED, None)
    assert _list_reuses(again) == {
        "first": reused,
        "amounts": succeeded,
        "count": succeeded,
        "count/1": reused,
        "count/2": reused,
        **{key: succeeded for key in ("count/3", "count/3/add", "count/3/again")},
        **{key: succeeded for key in ("count/4", "count/4/add", "count/4/again")},
    }
    rows = {record.step_key: record for record in again.list_step_statuses()}
    assert [rows[f"count/{number}"].item for number in (1, 2, 3, 4)] == _FOUR_AMOUNTS
    assert [state.status for state in again.list_pass_statuses()] == [
        NodeStatus.REUSED,
        NodeStatus.REUSED,
        NodeStatus.SUCCEEDED,
        NodeStatus.SUCCEEDED,
    ]
    assert again.get_step_output("count") == 31.0


def test_each_reused_row_names_the_run_that_recorded_its_output(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    first = _run_earlier(steps, calls)
    second = get_finished_run(_build_workflow(steps).run_from(first, "count/3"))

    # Act
    third = get_finished_run(_build_workflow(steps).run_from(second, "count/4"))

    # Assert
    reuses = _list_reuses(third)
    named = {key: reuses[key][1] for key in ("first", "count/1", "count/2", "count/3")}
    assert named == {
        "first": first.run_id,
        "count/1": first.run_id,
        "count/2": first.run_id,
        "count/3": second.run_id,
    }
    assert third.get_step_output("count") == 31.0


def test_a_start_inside_a_pass_reuses_the_recorded_steps_of_that_pass_before_it(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)

    # Act
    again, called = _read_calls_after(
        calls, lambda: _build_workflow(steps).run_from(earlier, "count/3/again")
    )

    # Assert
    assert called == ["list_amounts", "add_again 27.0", "add 2", "add_again 30.0"]
    reuses = _list_reuses(again)
    assert reuses["count/3/add"] == (StepStatus.REUSED, earlier.run_id)
    assert reuses["count/3"] == (StepStatus.SUCCEEDED, None)


def test_a_loop_before_the_start_is_reused_whole(steps: types.ModuleType, calls: Path) -> None:
    # Arrange
    second_body = LoopBody().add_step(
        "add-more", steps.add, LoopInput(), LoopItem(), path=Var("path")
    )
    workflow = (
        Workflow("two-loops")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=[5, 3], path=Var("path"))
        .add_for_each(
            "first-loop",
            start=Var("start"),
            items=Output("amounts"),
            body=LoopBody().add_step("add", steps.add, LoopInput(), LoopItem(), path=Var("path")),
        )
        .add_for_each(
            "second-loop", start=Output("first-loop"), items=Output("amounts"), body=second_body
        )
    )
    earlier = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls)))

    # Act
    again, called = _read_calls_after(calls, lambda: workflow.run_from(earlier, "second-loop/2"))

    # Assert
    assert called == ["list_amounts", "add 3"]
    assert [key for key in _list_reuses(again) if key.startswith("first-loop")] == ["first-loop"]
    assert _list_reuses(again)["first-loop"] == (StepStatus.REUSED, earlier.run_id)
    assert again.get_step_output("second-loop/2/add-more") == 26.0


def test_a_run_from_a_step_writes_no_object_for_a_reused_output(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)

    # Act
    again = get_finished_run(_build_workflow(steps).run_from(earlier, "count/3"))

    # Assert
    prefix = f"workflow-run/{again.run_id}/"
    keys = get_object_store().iterate_keys_under(ObjectKey(prefix.removesuffix("/")))
    written = {key.removeprefix(prefix).split("/recorded/")[0] for key in keys}
    assert written == {"count/3", "count/3/add", "count/4", "count/4/add", "count"}


def test_a_handle_reads_a_reused_output_from_the_run_that_recorded_it(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)

    # Act
    again = get_finished_run(_build_workflow(steps).run_from(earlier, "count/3"))

    # Assert
    keys = ["first", "count/2", "count/2/add"]
    assert [again.get_step_output(key) for key in keys] == [10.0, 20.0, 19.0]


def test_a_variable_with_no_value_takes_the_value_of_the_earlier_run(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = get_finished_run(
        _build_workflow(steps)
        .add_variable("mode", str)
        .run(project=RUN_PROJECT, start=10.0, path=str(calls), mode="fast")
    )
    changed = _build_workflow(steps).add_variable("extra", float, default=2.0)

    # Act
    again = get_finished_run(changed.run_from(earlier, "count/3"))
    given = get_finished_run(changed.run_from(earlier, "count/3", start=20.0))

    # Assert
    assert again.values == {"start": 10.0, "path": str(calls), "extra": 2.0}
    assert given.values == {"start": 20.0, "path": str(calls), "extra": 2.0}
    assert again.get_status().status is WorkflowRunStatus.SUCCEEDED


def test_run_from_refuses_an_earlier_value_that_the_new_type_of_its_variable_does_not_take(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = get_finished_run(
        _build_workflow(steps)
        .add_variable("mode", str)
        .run(project=RUN_PROJECT, start=10.0, path=str(calls), mode="fast")
    )
    runs = _count_runs()

    # Act
    with pytest.raises(TypeMismatchError) as refusal:
        _build_workflow(steps).add_variable("mode", int).run_from(earlier, "count/3")

    # Assert
    assert "'mode'" in str(refusal.value)
    assert _count_runs() == runs


def test_a_run_from_a_step_takes_its_project_from_the_earlier_run_and_names_its_start(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)

    # Act
    again = get_finished_run(_build_workflow(steps).run_from(earlier, "count/3", up_to="count/3"))

    # Assert
    request = get_workflow_run_store().get(again.run_id).request
    assert (request.project, request.from_run_id, request.from_step_key) == (
        RUN_PROJECT,
        earlier.run_id,
        "count/3",
    )
    assert str(again.get_status()) == "stopped, after 'count/3'"


def test_run_from_refuses_an_earlier_run_that_has_not_ended(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    held = (
        Workflow("held")
        .add_variable("start", float)
        .add_step("wait", steps.wait_for_release, Var("start"))
    )
    earlier = held.run(project=RUN_PROJECT, start=1.0)
    runs = _count_runs()

    # Act
    with pytest.raises(EarlierRunNotEndedError) as refusal:
        held.run_from(earlier, "wait")

    # Assert
    assert earlier.run_id in str(refusal.value)
    assert _count_runs() == runs
    steps.released.set()
    get_finished_run(earlier)


def _stop_after_pass_1(steps: types.ModuleType, calls: Path) -> tuple[WorkflowRun, Workflow]:
    return _run_earlier(steps, calls, up_to="count/1"), _build_workflow(steps)


def _add_a_recorded_step(steps: types.ModuleType, calls: Path) -> tuple[WorkflowRun, Workflow]:
    changed = (
        Workflow("reuse")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("first", steps.add, Var("start"), 0, path=Var("path"))
        .add_step("added", steps.add, Output("first"), 1, path=Var("path"))
        .add_step(
            "amounts", steps.list_amounts, Output("first"), amounts=_FOUR_AMOUNTS, path=Var("path")
        )
        .add_for_each(
            "count", start=Output("first"), items=Output("amounts"), body=_build_body(steps)
        )
    )
    return _run_earlier(steps, calls), changed


def _discard_the_output_of_pass_2(
    steps: types.ModuleType, calls: Path
) -> tuple[WorkflowRun, Workflow]:
    """As a run from before the record of each pass's output holds it."""
    earlier = _run_earlier(steps, calls)
    key = ObjectKey(f"workflow-run/{earlier.run_id}/count/2/recorded/output.json")
    get_object_store().discard(key)
    return earlier, _build_workflow(steps)


_WITHOUT_A_NEEDED_OUTPUT = {
    "a pass that did not run": (_stop_after_pass_1, "count/2"),
    "a recorded step that the new code adds": (_add_a_recorded_step, "added"),
    "a pass that kept no output": (_discard_the_output_of_pass_2, "count/2"),
}


@pytest.mark.parametrize("case", sorted(_WITHOUT_A_NEEDED_OUTPUT))
def test_run_from_refuses_an_earlier_run_with_no_output_that_the_start_needs(
    steps: types.ModuleType, calls: Path, case: str
) -> None:
    # Arrange
    arrange, missing = _WITHOUT_A_NEEDED_OUTPUT[case]
    earlier, changed = arrange(steps, calls)
    runs = _count_runs()
    before = calls.read_text(encoding="utf-8")

    # Act
    with pytest.raises(EarlierOutputNotFoundError) as refusal:
        changed.run_from(earlier, "count/3")

    # Assert
    assert repr(missing) in str(refusal.value)
    assert _count_runs() == runs
    assert calls.read_text(encoding="utf-8") == before


@pytest.mark.parametrize("step_key", ["count/3/solve", "counts/3", "count/0"])
def test_run_from_refuses_a_key_that_is_not_in_the_workflow_before_anything_runs(
    steps: types.ModuleType, calls: Path, step_key: str
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)
    runs = _count_runs()

    # Act
    with pytest.raises(StepKeyNotFoundError):
        _build_workflow(steps).run_from(earlier, step_key)

    # Assert
    assert _count_runs() == runs


def test_a_cancel_during_the_run_wins_over_a_stop_after_a_reused_pass(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)
    held = (
        Workflow("reuse")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("first", steps.add, Var("start"), 0, path=Var("path"))
        .add_step(
            "amounts",
            steps.list_amounts_when_released,
            Output("first"),
            amounts=_FOUR_AMOUNTS,
            path=Var("path"),
        )
        .add_for_each(
            "count", start=Output("first"), items=Output("amounts"), body=_build_body(steps)
        )
    )
    again = held.run_from(earlier, "count/3", up_to="count/2")
    assert steps.amounts_started.wait(timeout=30.0)

    # Act
    again.cancel()
    steps.released.set()

    # Assert
    ended = get_finished_run(again)
    assert ended.get_status().status is WorkflowRunStatus.CANCELLED
    reuses = _list_reuses(ended)
    assert (reuses["count/2"], reuses["count"][0]) == (
        (StepStatus.REUSED, earlier.run_id),
        StepStatus.CANCELLED,
    )


def test_a_start_beyond_the_new_list_fails_the_loop_when_it_starts(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)

    # Act
    again = get_finished_run(_build_workflow(steps, [5, 3]).run_from(earlier, "count/4"))

    # Assert
    assert again.get_status().status is WorkflowRunStatus.FAILED
    rows = {record.step_key: record for record in again.list_step_statuses()}
    assert rows["count"].error_type == "StepKeyNotFoundError"
    assert "count/1" not in rows


def test_a_reused_pass_whose_item_changed_fails_the_loop_when_it_starts(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)

    # Act
    again, called = _read_calls_after(
        calls, lambda: _build_workflow(steps, [5, 4, 7, 2]).run_from(earlier, "count/3")
    )

    # Assert
    assert again.get_status().status is WorkflowRunStatus.FAILED
    rows = {record.step_key: record for record in again.list_step_statuses()}
    assert rows["count"].error_type == LoopItemChangedError.__name__
    assert "'count/2'" in str(rows["count"].error_message)
    assert "count/1" not in rows
    assert called == ["list_amounts"]


def test_a_loop_test_reads_a_reused_pass_before_it_from_the_run_that_recorded_it(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("add", steps.add, LoopInput(), 4, path=Var("path"))
        .set_finished_when(
            Output("add") - Previous(Output("add")) > Var("gap"), value=Output("add")
        )
    )
    workflow = (
        Workflow("gaps")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_variable("gap", float)
        .add_step("first", steps.add, Var("start"), 0, path=Var("path"))
        .add_loop_until("count", body=body, max_passes=5)
    )
    earlier = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=0.0, path=str(calls), gap=9.0)
    )

    # Act
    again = get_finished_run(workflow.run_from(earlier, "count/3", gap=3.0))

    # Assert
    assert again.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _list_reuses(again)["count/2"] == (StepStatus.REUSED, earlier.run_id)
    assert again.get_step_output("count") == 12.0


def test_a_reused_row_logs_one_line_that_names_the_run_that_recorded_its_output(
    steps: types.ModuleType, calls: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    caplog.set_level(logging.INFO, logger="tz_ps_workflow")
    earlier = _run_earlier(steps, calls)
    caplog.clear()

    # Act
    get_finished_run(_build_workflow(steps).run_from(earlier, "count/3"))

    # Assert
    messages = [record.getMessage() for record in caplog.records]
    assert f"pass 'count/2' reused the output of the run {earlier.run_id}, with the item 3" in (
        messages
    )
    assert f"step 'first' reused the output of the run {earlier.run_id}" in messages
    assert not any(message.startswith("pass 'count/2' started") for message in messages)
