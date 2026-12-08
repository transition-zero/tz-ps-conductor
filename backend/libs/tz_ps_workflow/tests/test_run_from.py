from __future__ import annotations

import asyncio
import importlib
import logging
import types
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from tz_ps_models import (
    ObjectKey,
    RecordResult,
    StepRecord,
    StepStatus,
    WorkflowRunRequest,
    WorkflowRunStatus,
)
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import (
    Branch,
    EarlierOutputNotFoundError,
    EarlierRunNotEndedError,
    EarlierRunNotStoredError,
    LoopBody,
    LoopInput,
    LoopItem,
    LoopItemChangedError,
    Output,
    Previous,
    StepKeyNotFoundError,
    StepOutputNotRecordedError,
    TypeMismatchError,
    Var,
    Workflow,
    WorkflowRun,
    WorkflowRunHandles,
    get_workflow_run,
)
from tz_ps_workflow._run_starts import ReusedOutput, RunStart
from tz_ps_workflow._step_outputs import StepOutputs
from tz_ps_workflow.graph import NodeStatus, PassState

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import (
    get_object_store,
    get_workflow_run_store,
    read_takeover_seconds,
)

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


@step(name="reuse.list_flags", version=1, recovery=Recovery.RECOMPUTE)
def list_flags(value: float, amounts: list[bool], path: str) -> tuple[bool, ...]:
    _note(path, "list_flags")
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

_PYPSA = "PyPSA"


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
    return _build_workflow_listed_by(steps, steps.list_amounts, amounts)


def _build_workflow_listed_by(
    steps: types.ModuleType, list_function: Callable[..., object], amounts: list[Any]
) -> Workflow:
    return (
        Workflow("reuse")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("first", steps.add, Var("start"), 0, path=Var("path"))
        .add_step("amounts", list_function, Output("first"), amounts=amounts, path=Var("path"))
        .add_for_each(
            "count", start=Output("first"), items=Output("amounts"), body=_build_body(steps)
        )
    )


def _build_workflow_with_a_step_after(steps: types.ModuleType) -> Workflow:
    return _build_workflow(steps).add_step("after", steps.add, amount=0, path=Var("path"))


def _build_two_loops(steps: types.ModuleType) -> Workflow:
    first_body = LoopBody().add_step("add", steps.add, LoopInput(), LoopItem(), path=Var("path"))
    second_body = LoopBody().add_step(
        "add-more", steps.add, LoopInput(), LoopItem(), path=Var("path")
    )
    return (
        Workflow("two-loops")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=[5, 3], path=Var("path"))
        .add_for_each("first-loop", start=Var("start"), items=Output("amounts"), body=first_body)
        .add_for_each(
            "second-loop", start=Output("first-loop"), items=Output("amounts"), body=second_body
        )
    )


def _build_nested_loops(steps: types.ModuleType) -> Workflow:
    inner_body = LoopBody().add_step("add", steps.add, LoopInput(), LoopItem(), path=Var("path"))
    outer_body = (
        LoopBody()
        .add_step("pre", steps.add, LoopInput(), LoopItem(), path=Var("path"))
        .add_step("inner-amounts", steps.list_amounts, amounts=[2, 4], path=Var("path"))
        .add_for_each("inner", start=Output("pre"), items=Output("inner-amounts"), body=inner_body)
    )
    return (
        Workflow("nested")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("amounts", steps.list_amounts, Var("start"), amounts=[5, 3], path=Var("path"))
        .add_for_each("outer", start=Var("start"), items=Output("amounts"), body=outer_body)
    )


def _build_bonus_workflow(steps: types.ModuleType) -> Workflow:
    bonus = Branch().add_step("bonus", steps.add, amount=100, path=Var("path"))
    return (
        Workflow("bonus")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_variable("is_bonus", bool)
        .add_step("first", steps.add, Var("start"), 0, path=Var("path"))
        .add_condition("if-bonus", Var("is_bonus"), then=bonus, otherwise=Branch())
        .add_step("last", steps.add, amount=1, path=Var("path"))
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


def test_a_handle_reads_an_output_through_two_reused_rows(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    first = _run_earlier(steps, calls)
    second = get_finished_run(_build_workflow(steps).run_from(first, "count/3/again"))

    # Act
    third = get_finished_run(_build_workflow(steps).run_from(second, "count/4"))

    # Assert
    assert _list_reuses(third)["count/3"] == (StepStatus.REUSED, second.run_id)
    assert third.get_step_output("count/3/add") == 27.0


_CHAINS = {
    "a step in a pass that the earlier run reused whole": (
        "count/3",
        "count/2/again",
        "count/2/add",
    ),
    "a pass of a loop that the earlier run reused whole": ("after", "count/3", "count/2"),
}


@pytest.mark.parametrize("case", sorted(_CHAINS))
def test_a_start_inside_a_row_that_the_earlier_run_reused_reuses_the_run_that_recorded_it(
    steps: types.ModuleType, calls: Path, case: str
) -> None:
    # Arrange
    second_start, third_start, reused_key = _CHAINS[case]
    workflow = _build_workflow_with_a_step_after(steps)
    first = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls)))
    second = get_finished_run(workflow.run_from(first, second_start))

    # Act
    third = get_finished_run(workflow.run_from(second, third_start))

    # Assert
    assert third.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _list_reuses(third)[reused_key] == (StepStatus.REUSED, first.run_id)
    assert third.get_step_output("after") == 31.0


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
    workflow = _build_two_loops(steps)
    earlier = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls)))

    # Act
    again, called = _read_calls_after(calls, lambda: workflow.run_from(earlier, "second-loop/2"))

    # Assert
    assert called == ["list_amounts", "add 3"]
    assert [key for key in _list_reuses(again) if key.startswith("first-loop")] == ["first-loop"]
    assert _list_reuses(again)["first-loop"] == (StepStatus.REUSED, earlier.run_id)
    assert again.get_step_output("second-loop/2/add-more") == 26.0


def test_a_start_inside_an_inner_loop_reuses_each_row_before_it_at_each_level(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    workflow = _build_nested_loops(steps)
    earlier = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls)))

    # Act
    again, called = _read_calls_after(calls, lambda: workflow.run_from(earlier, "outer/2/inner/2"))

    # Assert
    assert called == ["list_amounts", "list_amounts", "add 4"]
    reused = {
        key for key, (status, _) in _list_reuses(again).items() if status is StepStatus.REUSED
    }
    assert reused == {"outer/1", "outer/2/pre", "outer/2/inner/1"}
    assert again.get_step_output("outer") == 30.0


def test_run_from_refuses_an_earlier_run_with_no_output_of_a_pass_of_an_inner_loop(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    workflow = _build_nested_loops(steps)
    earlier = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls)))
    key = ObjectKey(f"workflow-run/{earlier.run_id}/outer/2/inner/1/recorded/output.json")
    get_object_store().discard(key)

    # Act
    with pytest.raises(EarlierOutputNotFoundError) as refusal:
        workflow.run_from(earlier, "outer/2/inner/2")

    # Assert
    assert "'outer/2/inner/1'" in str(refusal.value)


def test_a_recorded_step_in_a_condition_before_the_start_is_reused_when_the_earlier_run_took_it(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    workflow = _build_bonus_workflow(steps)
    earlier = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls), is_bonus=True)
    )

    # Act
    again, called = _read_calls_after(calls, lambda: workflow.run_from(earlier, "last"))

    # Assert
    assert called == ["add 1"]
    assert _list_reuses(again)["bonus"] == (StepStatus.REUSED, earlier.run_id)
    assert again.get_step_output("last") == 111.0


def test_a_recorded_step_in_a_condition_that_the_earlier_run_did_not_take_fails_when_met(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    workflow = _build_bonus_workflow(steps)
    earlier = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls), is_bonus=False)
    )

    # Act
    again = get_finished_run(workflow.run_from(earlier, "last", is_bonus=True))

    # Assert
    assert again.get_status().status is WorkflowRunStatus.FAILED
    rows = {record.step_key: record for record in again.list_step_statuses()}
    assert rows["bonus"].error_type == EarlierOutputNotFoundError.__name__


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
    # The recorded outputs alone: a preview is written for every step that answers, so a
    # RECOMPUTE step that runs again has one and keeps no output.
    recorded = (key for key in keys if "/recorded/" in key)
    written = {key.removeprefix(prefix).split("/recorded/")[0] for key in recorded}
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


def test_a_handle_of_a_run_that_has_ended_reads_the_rows_of_the_run_once(
    steps: types.ModuleType, calls: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)
    again = get_finished_run(_build_workflow(steps).run_from(earlier, "count/3"))
    store = get_workflow_run_store()
    list_steps = store.list_steps
    listed: list[str] = []

    def note_and_list_steps(run_id: str) -> list[StepRecord]:
        listed.append(run_id)
        return list_steps(run_id)

    monkeypatch.setattr(store, "list_steps", note_and_list_steps)
    handle = get_workflow_run(again.run_id)

    # Act
    for key in ["first", "count/2", "count/2/add", "count"]:
        handle.get_step_output(key)

    # Assert
    assert listed.count(again.run_id) == 1


def test_a_handle_that_read_while_the_run_ran_reads_a_reused_row_that_came_later(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)
    again = _build_held_workflow(steps).run_from(earlier, "count/3")
    assert steps.amounts_started.wait(timeout=30.0)
    with pytest.raises(StepOutputNotRecordedError):
        again.get_step_output("count/1")

    # Act
    steps.released.set()

    # Assert
    assert get_finished_run(again).get_step_output("count/1") == 16.0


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


def test_a_value_that_run_from_gives_replaces_an_earlier_value_that_its_new_type_refuses(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = get_finished_run(
        _build_workflow(steps)
        .add_variable("mode", str)
        .run(project=RUN_PROJECT, start=10.0, path=str(calls), mode="fast")
    )

    # Act
    again = get_finished_run(
        _build_workflow(steps).add_variable("mode", int).run_from(earlier, "count/3", mode=3)
    )

    # Assert
    assert again.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert again.values["mode"] == 3


def test_a_run_from_a_step_keeps_the_solve_params_of_the_earlier_run_unless_it_gives_its_own(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = get_finished_run(
        _build_workflow(steps).run(
            project=RUN_PROJECT,
            start=10.0,
            path=str(calls),
            solve_params={_PYPSA: {"threads": 1}},
        )
    )

    # Act
    kept = _build_workflow(steps).run_from(earlier, "count/3")
    replaced = _build_workflow(steps).run_from(earlier, "count/3", solve_params={_PYPSA: {}})

    # Assert
    store = get_workflow_run_store()
    assert store.get(kept.run_id).request.solve_params == {_PYPSA: {"threads": 1}}
    assert store.get(replaced.run_id).request.solve_params == {_PYPSA: {}}
    get_finished_run(kept)
    get_finished_run(replaced)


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


def _mark_the_outputs_deleted(run: WorkflowRun) -> None:
    """The mark alone, with every object still there, as a sweep that marked a run and could
    not discard its objects leaves it."""
    store = get_workflow_run_store()
    used_at = store.get(run.run_id).outputs_used_at
    assert store.mark_outputs_deleted(run.run_id, used_at) is RecordResult.APPLIED


def test_run_from_refuses_an_earlier_run_whose_outputs_a_sweep_marked_deleted(
    steps: types.ModuleType, calls: Path
) -> None:
    """The mark is what stops a later read, so a start is refused while the objects are still
    there. The start records a use of the earlier run, which the mark refuses."""
    # Arrange
    earlier = _run_earlier(steps, calls)
    _mark_the_outputs_deleted(earlier)
    runs = _count_runs()

    # Act
    with pytest.raises(EarlierOutputNotFoundError) as refusal:
        _build_workflow(steps).run_from(earlier, "count/3")

    # Assert
    assert earlier.run_id in str(refusal.value)
    assert _count_runs() == runs


def test_run_from_refuses_an_earlier_run_that_names_no_project(
    steps: types.ModuleType, calls: Path
) -> None:
    """A run that the store held before it recorded its project names none, and a run from a
    step runs in the project of the run that it continues."""
    # Arrange
    store = get_workflow_run_store()
    run_id = uuid4().hex
    store.create(
        run_id,
        WorkflowRunRequest(code_hash="0" * 64, values={"start": 10.0, "path": str(calls)}),
        executor_id="this-test",
    )
    store.record_outcome(run_id, "this-test", WorkflowRunStatus.SUCCEEDED)
    runs = _count_runs()

    # Act
    with pytest.raises(EarlierRunNotStoredError) as refusal:
        _build_workflow(steps).run_from(get_workflow_run(run_id), "first")

    # Assert
    assert run_id in str(refusal.value)
    assert _count_runs() == runs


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


def test_run_from_refuses_a_pass_far_beyond_the_earlier_passes_at_once(
    steps: types.ModuleType, calls: Path
) -> None:
    """A pass number is a part of the key, so the refusal must read neither a row nor a key
    for each pass before it."""
    earlier = _run_earlier(steps, calls)

    with pytest.raises(StepKeyNotFoundError, match="ends after pass 4"):
        _build_workflow(steps).run_from(earlier, "count/100000000")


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


def _build_counting_loop(steps: types.ModuleType) -> Workflow:
    """Its loop ends at the pass where ``add`` passes ``goal``, well before ``max_passes``."""
    body = (
        LoopBody()
        .add_step("add", steps.add, LoopInput(), 1, path=Var("path"))
        .set_finished_when(Output("add") > Var("goal"), value=Output("add"))
    )
    return (
        Workflow("counting")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_variable("goal", float)
        .add_step("first", steps.add, Var("start"), 0, path=Var("path"))
        .add_loop_until("count", body=body, max_passes=5)
    )


def _run_the_counting_loop(steps: types.ModuleType, calls: Path) -> WorkflowRun:
    run = _build_counting_loop(steps).run(
        project=RUN_PROJECT, start=10.0, path=str(calls), goal=11.5
    )
    return get_finished_run(run)


def _arrange_a_finished_loop(steps: types.ModuleType, calls: Path) -> tuple[WorkflowRun, Workflow]:
    return _run_the_counting_loop(steps, calls), _build_counting_loop(steps)


_PAST_THE_EARLIER_PASSES = {
    "a loop its test finished at pass 2": (_arrange_a_finished_loop, 2),
    "a loop a stop ended after pass 1": (_stop_after_pass_1, 1),
}


@pytest.mark.parametrize("case", sorted(_PAST_THE_EARLIER_PASSES))
def test_run_from_refuses_a_start_past_the_last_pass_of_the_earlier_loop(
    steps: types.ModuleType, calls: Path, case: str
) -> None:
    # Arrange
    arrange, last_pass = _PAST_THE_EARLIER_PASSES[case]
    earlier, changed = arrange(steps, calls)
    runs = _count_runs()
    before = calls.read_text(encoding="utf-8")

    # Act
    with pytest.raises(StepKeyNotFoundError) as refusal:
        changed.run_from(earlier, "count/3")

    # Assert
    assert (
        f"the loop 'count' of the earlier run {earlier.run_id!r} ends after pass {last_pass}"
        in str(refusal.value)
    )
    assert _count_runs() == runs
    assert calls.read_text(encoding="utf-8") == before


def test_run_from_refuses_a_stop_inside_a_reused_loop_past_its_last_pass(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    workflow = _build_counting_loop(steps).add_step("after", steps.add, amount=1, path=Var("path"))
    earlier = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls), goal=11.5)
    )

    # Act, Assert
    with pytest.raises(StepKeyNotFoundError, match="ends after pass 2"):
        workflow.run_from(earlier, "after", up_to="count/4")


def _build_held_workflow(steps: types.ModuleType) -> Workflow:
    return _build_workflow_listed_by(steps, steps.list_amounts_when_released, _FOUR_AMOUNTS)


def _build_held_workflow_with_a_step_after(steps: types.ModuleType) -> Workflow:
    return _build_held_workflow(steps).add_step("after", steps.add, amount=0, path=Var("path"))


_REUSED_ROWS_AFTER_A_CANCEL = {
    "a reused pass": (_build_held_workflow, "count/3"),
    "a loop reused whole": (_build_held_workflow_with_a_step_after, "after"),
}


@pytest.mark.parametrize("case", sorted(_REUSED_ROWS_AFTER_A_CANCEL))
def test_a_cancel_ends_the_run_before_the_next_reused_row(
    steps: types.ModuleType, calls: Path, case: str
) -> None:
    # Arrange
    build, start = _REUSED_ROWS_AFTER_A_CANCEL[case]
    earlier = _run_earlier(steps, calls)
    again = build(steps).run_from(earlier, start)
    assert steps.amounts_started.wait(timeout=30.0)

    # Act
    again.cancel()
    steps.released.set()

    # Assert
    ended = get_finished_run(again)
    assert ended.get_status().status is WorkflowRunStatus.CANCELLED
    reuses = _list_reuses(ended)
    assert [key for key, (status, _) in reuses.items() if status is StepStatus.REUSED] == ["first"]


def test_a_cancel_during_the_read_of_a_reused_pass_wins_over_a_stop_after_it(
    steps: types.ModuleType, calls: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)
    runs: list[WorkflowRun] = []
    read = RunStart.read_reused_output

    def cancel_and_read(start: RunStart, outputs: StepOutputs, row_key: str) -> ReusedOutput:
        if row_key == "count/1":
            runs[0].cancel()
        return read(start, outputs, row_key)

    monkeypatch.setattr(RunStart, "read_reused_output", cancel_and_read)
    runs.append(_build_held_workflow(steps).run_from(earlier, "count/3", up_to="count/1"))
    assert steps.amounts_started.wait(timeout=30.0)

    # Act
    steps.released.set()

    # Assert
    ended = get_finished_run(runs[0])
    assert ended.get_status().status is WorkflowRunStatus.CANCELLED
    assert _list_reuses(ended)["count/1"] == (StepStatus.REUSED, earlier.run_id)


@dataclass(frozen=True)
class _EndedRead:
    """The read of ``row_key`` raises ``ending``, and ``rows`` are the rows that it ends."""

    build: Callable[[types.ModuleType], Workflow]
    start: str
    row_key: str
    ending: type[BaseException]
    run_status: WorkflowRunStatus
    rows: dict[str, tuple[StepStatus, str | None]]


_READS_THAT_END = {
    "an exit in a reused pass": _EndedRead(
        _build_workflow,
        "count/3",
        "count/1",
        SystemExit,
        WorkflowRunStatus.FAILED,
        {
            "count/1": (StepStatus.FAILED, "SystemExit"),
            "count": (StepStatus.FAILED, "StepExitedError"),
        },
    ),
    "an exit in a loop reused whole": _EndedRead(
        _build_workflow_with_a_step_after,
        "after",
        "count",
        SystemExit,
        WorkflowRunStatus.FAILED,
        {"count": (StepStatus.FAILED, "SystemExit")},
    ),
    "a cancel in a reused pass": _EndedRead(
        _build_workflow,
        "count/3",
        "count/1",
        asyncio.CancelledError,
        WorkflowRunStatus.CANCELLED,
        {"count/1": (StepStatus.CANCELLED, None), "count": (StepStatus.CANCELLED, None)},
    ),
    "a cancel in a loop reused whole": _EndedRead(
        _build_workflow_with_a_step_after,
        "after",
        "count",
        asyncio.CancelledError,
        WorkflowRunStatus.CANCELLED,
        {"count": (StepStatus.CANCELLED, None)},
    ),
}


@pytest.mark.filterwarnings("error::pytest.PytestUnhandledThreadExceptionWarning")
@pytest.mark.parametrize("case", sorted(_READS_THAT_END))
def test_a_read_of_a_reused_row_that_exits_or_cancels_ends_its_rows_and_the_run(
    steps: types.ModuleType, calls: Path, monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    # Arrange
    ended_read = _READS_THAT_END[case]
    earlier = _run_earlier(steps, calls)
    read = RunStart.read_reused_output

    def end_or_read(run_start: RunStart, outputs: StepOutputs, row_key: str) -> ReusedOutput:
        if row_key == ended_read.row_key:
            raise ended_read.ending()
        return read(run_start, outputs, row_key)

    monkeypatch.setattr(RunStart, "read_reused_output", end_or_read)

    # Act
    again = get_finished_run(ended_read.build(steps).run_from(earlier, ended_read.start))

    # Assert
    assert again.get_status().status is ended_read.run_status
    ended = {
        record.step_key: (record.status, record.error_type) for record in again.list_step_statuses()
    }
    assert {key: ended[key] for key in ended_read.rows} == ended_read.rows


_STOPS_IN_A_REUSED_ROW = {
    "a reused pass": (_build_workflow, "count/3", "count/2"),
    "a step in a reused pass": (_build_workflow, "count/3", "count/2/add"),
    "a pass of a loop reused whole": (_build_two_loops, "second-loop/2", "first-loop/1"),
}


@pytest.mark.parametrize("case", sorted(_STOPS_IN_A_REUSED_ROW))
def test_a_stop_at_or_inside_a_reused_row_ends_the_run_after_that_row(
    steps: types.ModuleType, calls: Path, case: str
) -> None:
    # Arrange
    build, start, up_to = _STOPS_IN_A_REUSED_ROW[case]
    workflow = build(steps)
    earlier = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls)))

    # Act
    again, called = _read_calls_after(calls, lambda: workflow.run_from(earlier, start, up_to=up_to))

    # Assert
    assert str(again.get_status()) == f"stopped, after {up_to!r}"
    assert called == ["list_amounts"]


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


def _change_a_reused_item(
    steps: types.ModuleType, calls: Path
) -> tuple[WorkflowRun, Workflow, str]:
    return _run_earlier(steps, calls), _build_workflow(steps, [5, 4, 7, 2]), "count/3"


def _change_the_item_of_the_pass_that_holds_the_start(
    steps: types.ModuleType, calls: Path
) -> tuple[WorkflowRun, Workflow, str]:
    return _run_earlier(steps, calls), _build_workflow(steps, [5, 3, 9, 2]), "count/3/again"


def _change_the_json_type_of_a_reused_item(
    steps: types.ModuleType, calls: Path
) -> tuple[WorkflowRun, Workflow, str]:
    flags = _build_workflow_listed_by(steps, steps.list_flags, [True, False, True, False])
    earlier = get_finished_run(flags.run(project=RUN_PROJECT, start=10.0, path=str(calls)))
    return earlier, _build_workflow(steps, [1, 0, 1, 0]), "count/3"


def _change_an_item_of_a_loop_that_the_earlier_run_reused_whole(
    steps: types.ModuleType, calls: Path
) -> tuple[WorkflowRun, Workflow, str]:
    workflow = _build_workflow_with_a_step_after(steps)
    first = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls)))
    earlier = get_finished_run(workflow.run_from(first, "after"))
    return earlier, _build_workflow(steps, [5, 4, 7, 2]), "count/3"


_CHANGED_ITEMS = {
    "a reused pass": (_change_a_reused_item, "count/2"),
    "the pass that holds the start": (_change_the_item_of_the_pass_that_holds_the_start, "count/3"),
    "an equal item of another JSON type": (_change_the_json_type_of_a_reused_item, "count/1"),
    "a loop that the earlier run reused whole": (
        _change_an_item_of_a_loop_that_the_earlier_run_reused_whole,
        "count/2",
    ),
}


@pytest.mark.parametrize("case", sorted(_CHANGED_ITEMS))
def test_a_changed_item_under_a_reused_output_fails_the_loop_when_it_starts(
    steps: types.ModuleType, calls: Path, case: str
) -> None:
    # Arrange
    arrange, changed_key = _CHANGED_ITEMS[case]
    earlier, changed, start = arrange(steps, calls)

    # Act
    again, called = _read_calls_after(calls, lambda: changed.run_from(earlier, start))

    # Assert
    assert again.get_status().status is WorkflowRunStatus.FAILED
    rows = {record.step_key: record for record in again.list_step_statuses()}
    assert rows["count"].error_type == LoopItemChangedError.__name__
    assert repr(changed_key) in str(rows["count"].error_message)
    assert "count/1" not in rows
    assert called == ["list_amounts"]


def test_a_list_that_changed_from_the_start_on_runs_each_new_item(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    earlier = _run_earlier(steps, calls)

    # Act
    again, called = _read_calls_after(
        calls, lambda: _build_workflow(steps, [5, 3, 9, 2, 1]).run_from(earlier, "count/3")
    )

    # Assert
    assert again.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert called == [
        "list_amounts",
        "add 9",
        "add_again 29.0",
        "add 2",
        "add_again 32.0",
        "add 1",
        "add_again 34.0",
    ]
    assert [state.status for state in again.list_pass_statuses()] == [
        NodeStatus.REUSED,
        NodeStatus.REUSED,
        NodeStatus.SUCCEEDED,
        NodeStatus.SUCCEEDED,
        NodeStatus.SUCCEEDED,
    ]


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


def test_the_handle_the_api_builds_reads_a_reused_step_as_the_run_itself_does(
    steps: types.ModuleType, calls: Path
) -> None:
    """The HTTP routes build a handle of their own, and a save or a preview of a reused step
    goes through it, so it must find the run that recorded the output as the run does."""
    # Arrange
    earlier = _run_earlier(steps, calls)
    again = get_finished_run(_build_workflow(steps).run_from(earlier, "count/3"))
    store = get_workflow_run_store()
    assert _list_reuses(again)["first"] == (StepStatus.REUSED, earlier.run_id)

    # Act
    handles = WorkflowRunHandles(
        store,
        get_object_store(),
        Project.build_default_factory(),
        read_takeover_seconds(),
    )
    handle = handles.get(again.run_id)

    # Assert
    assert handle.get_step_output("first") == again.get_step_output("first")
    assert handle.get_step_preview("first") == again.get_step_preview("first")


def test_a_loop_reused_whole_answers_each_of_its_passes_with_the_item_it_recorded(
    steps: types.ModuleType, calls: Path
) -> None:
    """The passes of a loop this run reuses hold no row of their own, so their count and their
    items come from the run that recorded them."""
    # Arrange
    workflow = _build_two_loops(steps)
    earlier = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls)))

    # Act
    again = get_finished_run(workflow.run_from(earlier, "second-loop/2"))

    # Assert
    assert [state for state in again.list_pass_statuses() if state.loop_key == "first-loop"] == [
        PassState("first-loop", (1,), NodeStatus.REUSED, item=5),
        PassState("first-loop", (2,), NodeStatus.REUSED, item=3),
    ]
    reused = [node.step_key for node in again.list_node_statuses() if node.passes == (2,)]
    assert reused == ["first-loop/2/add", "second-loop/2/add-more"]


def test_a_loop_inside_a_pass_reused_whole_answers_each_of_its_passes(
    steps: types.ModuleType, calls: Path
) -> None:
    # Arrange
    workflow = _build_nested_loops(steps)
    earlier = get_finished_run(workflow.run(project=RUN_PROJECT, start=10.0, path=str(calls)))

    # Act
    again = get_finished_run(workflow.run_from(earlier, "outer/2/inner/2"))

    # Assert
    assert [state for state in again.list_pass_statuses() if state.passes[0] == 1] == [
        PassState("outer", (1,), NodeStatus.REUSED, item=5),
        PassState("outer/1/inner", (1, 1), NodeStatus.REUSED, item=2),
        PassState("outer/1/inner", (1, 2), NodeStatus.REUSED, item=4),
    ]
