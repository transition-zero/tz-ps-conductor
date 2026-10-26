"""The engine runs a run from its stored code and its stored values. A recorder that keeps
each step's answer stands in for DBOS, so a second run of the same request is a replay."""

from __future__ import annotations

import importlib
import types
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import cast
from uuid import uuid4

import pytest
from tz_ps_models import ObjectKey, WorkflowRunRequest, WorkflowRunStatus
from tz_ps_ports import InProcessStepRecorder
from tz_ps_testing.workflow_runs import wait_for_run
from tz_ps_workflow import NotGeneratedCodeError, Var, Workflow, get_workflow_run
from tz_ps_workflow._durable_runs import WorkflowEngine
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._stored_code import hash_module_text, write_module_text

from tz_ps_composer.dependencies import get_object_store, get_workflow_run_store

_COUNTED_STEPS = """\
from pathlib import Path

from tz_ps_workflow import Recovery, step


def _count(path: str, name: str) -> None:
    with Path(path).open("a", encoding="utf-8") as calls:
        calls.write(name + "\\n")


@step(name="counted.add_one", version=1, recovery=Recovery.RECOMPUTE)
def add_one(value: float, path: str) -> float:
    _count(path, "add_one")
    return value + 1.0


@step(name="counted.double", version=1)
def double(value: float, path: str) -> float:
    _count(path, "double")
    return value * 2.0


@step(name="counted.halve_later", version=1)
async def halve_later(value: float, path: str) -> float:
    _count(path, "halve_later")
    return value / 2.0
"""


class _KeepingRecorder:
    """Keeps each step's answer by its key, as DBOS does, and answers a later call with that
    key from what it kept."""

    def __init__(self) -> None:
        self.kept: dict[str, object] = {}

    def run_step[**P, R](
        self, step_key: str, function: Callable[P, R], /, *args: P.args, **kwargs: P.kwargs
    ) -> R:
        if step_key not in self.kept:
            self.kept[step_key] = function(*args, **kwargs)
        return cast(R, self.kept[step_key])

    async def run_async_step[**P, R](
        self,
        step_key: str,
        function: Callable[P, Awaitable[R]],
        /,
        *args: P.args,
        **kwargs: P.kwargs,
    ) -> R:
        if step_key not in self.kept:
            self.kept[step_key] = await function(*args, **kwargs)
        return cast(R, self.kept[step_key])


@pytest.fixture
def counted(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "counted-steps", {"counted_steps.steps": _COUNTED_STEPS}, {"counted": "counted_steps.steps"}
    )
    return importlib.import_module("counted_steps.steps")


def _build_counted(counted: types.ModuleType) -> Workflow:
    return (
        Workflow("counted")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("add", counted.add_one, Var("start"), path=Var("path"))
        .add_step("double", counted.double, path=Var("path"))
        .add_step("halve", counted.halve_later, path=Var("path"))
        .add_step("add-again", counted.add_one, path=Var("path"))
    )


def _create_run(text: str, values: dict[str, object], code_hash: str | None = None) -> str:
    run_id = uuid4().hex
    request = WorkflowRunRequest(
        code_hash=code_hash or hash_module_text(text),
        values=values,  # type: ignore[arg-type]
    )
    get_workflow_run_store().create(run_id, request)
    return run_id


def _store_code(text: str) -> str:
    return write_module_text(get_object_store(), text)


def _read_calls(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").splitlines() if path.exists() else []


def test_a_run_stores_its_code_under_its_hash(counted: types.ModuleType, tmp_path: Path) -> None:
    # Arrange
    written = tmp_path / "counted.py"
    workflow = _build_counted(counted).write(written)

    # Act
    run = wait_for_run(workflow.run(start=1.0, path=str(tmp_path / "calls.txt")))

    # Assert
    code_hash = get_workflow_run_store().get(run.run_id).request.code_hash
    key = ObjectKey(f"workflow-code/{code_hash}.py")
    with get_object_store().open_for_read_seekable(key) as stored:
        assert stored.read() == written.read_bytes()


def test_only_a_recorded_step_goes_through_the_recorder(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    _store_code(text)
    run_id = _create_run(text, {"start": 1.0, "path": str(tmp_path / "calls.txt")})
    recorder = _KeepingRecorder()

    # Act
    WorkflowEngine().run(run_id, recorder)

    # Assert
    assert sorted(recorder.kept) == ["double", "halve"]
    assert get_workflow_run_store().get(run_id).status is WorkflowRunStatus.SUCCEEDED


def test_a_replay_answers_each_recorded_step_from_its_record_and_runs_each_recomputed_step_again(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    calls = tmp_path / "calls.txt"
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    _store_code(text)
    values: dict[str, object] = {"start": 1.0, "path": str(calls)}
    recorder = _KeepingRecorder()
    WorkflowEngine().run(_create_run(text, values), recorder)

    # Act
    replayed = _create_run(text, values)
    WorkflowEngine().run(replayed, recorder)

    # Assert
    assert _read_calls(calls) == [
        "add_one",
        "double",
        "halve_later",
        "add_one",
        "add_one",
        "add_one",
    ]
    assert get_workflow_run_store().get(replayed).status is WorkflowRunStatus.SUCCEEDED


def test_a_run_that_has_ended_runs_no_step_again(counted: types.ModuleType, tmp_path: Path) -> None:
    # Arrange
    calls = tmp_path / "calls.txt"
    run = wait_for_run(_build_counted(counted).run(start=1.0, path=str(calls)))
    before = _read_calls(calls)

    # Act
    WorkflowEngine().run(run.run_id, InProcessStepRecorder())

    # Assert
    assert _read_calls(calls) == before


def test_recovery_fails_a_run_whose_stored_module_is_missing(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    calls = tmp_path / "calls.txt"
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    run_id = _create_run(text, {"start": 1.0, "path": str(calls)})

    # Act
    WorkflowEngine().run(run_id, InProcessStepRecorder())

    # Assert
    state = get_workflow_run_store().get(run_id).state
    assert state.status is WorkflowRunStatus.FAILED
    assert state.note is not None and "holds no module under the run's code hash" in state.note
    assert _read_calls(calls) == []


def test_recovery_fails_a_run_whose_stored_module_is_not_the_text_of_its_hash(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    calls = tmp_path / "calls.txt"
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    changed = text + "\n# changed after the run started\n"
    key = ObjectKey(f"workflow-code/{hash_module_text(text)}.py")
    with get_object_store().open_for_write(key) as stream:
        stream.write(changed.encode("utf-8"))
    run_id = _create_run(text, {"start": 1.0, "path": str(calls)})

    # Act
    WorkflowEngine().run(run_id, InProcessStepRecorder())

    # Assert
    state = get_workflow_run_store().get(run_id).state
    assert state.status is WorkflowRunStatus.FAILED
    assert state.note is not None and "has another hash" in state.note
    assert _read_calls(calls) == []


@pytest.mark.parametrize(
    "change",
    [
        lambda text: text.replace("    halve_output", "    # a hand edit\n    halve_output", 1),
        lambda text: text + "\nprint('any other python')\n",
    ],
    ids=["a comment", "other python"],
)
def test_recovery_refuses_stored_code_that_is_not_the_exact_generated_text(
    counted: types.ModuleType, tmp_path: Path, change: Callable[[str], str]
) -> None:
    # Arrange
    calls = tmp_path / "calls.txt"
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    stored = change(text)
    assert stored != text
    run_id = _create_run(stored, {"start": 1.0, "path": str(calls)}, _store_code(stored))

    # Act
    WorkflowEngine().run(run_id, InProcessStepRecorder())

    # Assert
    state = get_workflow_run_store().get(run_id).state
    assert state.status is WorkflowRunStatus.FAILED
    assert state.note is not None and "line " in state.note
    assert _read_calls(calls) == []
    assert str(state).startswith("failed, the stored code cannot run: line ")


def test_a_handle_by_run_id_reads_the_status_the_values_and_the_outputs_of_a_run(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    calls = str(tmp_path / "calls.txt")
    started = wait_for_run(_build_counted(counted).run(start=1.0, path=calls))

    # Act
    run = wait_for_run(get_workflow_run(started.run_id))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert run.values == {"start": 1.0, "path": calls}
    assert run.get_step_output("halve") == 2.0


def test_a_handle_by_run_id_refuses_stored_code_that_is_not_generated_code(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    stored = text + "\nprint('any other python')\n"
    run_id = _create_run(stored, {"start": 1.0, "path": str(tmp_path)}, _store_code(stored))

    with pytest.raises(NotGeneratedCodeError):
        get_workflow_run(run_id)


def test_a_run_with_an_async_step_leaves_the_durable_runtime_able_to_run_the_next(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    workflow = _build_counted(counted)
    wait_for_run(workflow.run(start=1.0, path=str(tmp_path / "first.txt")))

    # Act
    second = wait_for_run(workflow.run(start=1.0, path=str(tmp_path / "second.txt")))

    # Assert
    assert second.get_status().status is WorkflowRunStatus.SUCCEEDED
