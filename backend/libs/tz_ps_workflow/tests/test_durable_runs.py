"""The engine runs a run from its stored code and its stored values. A recorder that keeps
each step's answer stands in for DBOS, so a second run of the same request is a replay."""

from __future__ import annotations

import asyncio
import importlib
import logging
import pickle
import time
import types
from collections.abc import Awaitable, Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import cast
from uuid import uuid4

import pytest
from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import (
    ObjectKey,
    StepStatus,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
    hash_workflow_code,
)
from tz_ps_ports import InProcessStepRecorder, StepNotRecordedError, WorkflowRunStoppedError
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run, list_step_keys_and_statuses
from tz_ps_workflow import (
    LoopBody,
    LoopInput,
    NotGeneratedCodeError,
    Output,
    Previous,
    StoredModuleNotFoundError,
    Var,
    Workflow,
    WorkflowRun,
    get_workflow_run,
)
from tz_ps_workflow._durable_runs import WorkflowEngine
from tz_ps_workflow._engine import stop_runs_in_this_process
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._run_ends import build_run_end
from tz_ps_workflow._step_outputs import OutputTypes, StepOutputs
from tz_ps_workflow._stored_code import write_module_text
from tz_ps_workflow._stored_runs import StoredRun

from tz_ps_conductor.dependencies import (
    get_object_store,
    get_persistence,
    get_runner,
    get_workflow_run_store,
    start_runner,
    stop_runner,
)

_WAIT_SECONDS = 30.0

_COUNTED_STEPS = """\
import asyncio
import threading
import time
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


class CostTableError(Exception):
    def __init__(self, year: int, detail: str) -> None:
        super().__init__(f"{year}: {detail}")


@step(name="counted.fail_holding_a_lock", version=1)
def fail_holding_a_lock(value: float) -> float:
    error = RuntimeError("the cost table is missing")
    error.lock = threading.Lock()
    raise error


@step(name="counted.fail_with_two_arguments", version=1)
def fail_with_two_arguments(value: float) -> float:
    raise CostTableError(2030, "the cost table is missing")


@step(name="counted.wait_for_release", version=1)
def wait_for_release(value: float, path: str) -> float:
    Path(path + ".started").touch()
    deadline = time.monotonic() + 30.0
    while not Path(path + ".released").exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    _count(path, "wait_for_release")
    return value


@step(name="counted.wait_on_the_loop_for_release", version=1)
async def wait_on_the_loop_for_release(value: float, path: str) -> float:
    Path(path + ".started").touch()
    deadline = time.monotonic() + 30.0
    while not Path(path + ".released").exists() and time.monotonic() < deadline:
        await asyncio.sleep(0.01)
    _count(path, "wait_on_the_loop_for_release")
    return value


@step(name="counted.halve_later", version=1)
async def halve_later(value: float, path: str) -> float:
    _count(path, "halve_later")
    return value / 2.0


@step(name="counted.double_after_release_at", version=1)
def double_after_release_at(value: float, path: str, wait_at: float) -> float:
    if value == wait_at:
        wait_for_release(value, path)
    _count(path, "double_after_release_at")
    return value * 2.0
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
        code_hash=code_hash or hash_workflow_code(text),
        values=values,  # type: ignore[arg-type]
    )
    get_workflow_run_store().create(run_id, request, executor_id="this-test")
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
    run = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=1.0, path=str(tmp_path / "calls.txt"))
    )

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
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(run_id, recorder)

    # Assert
    assert sorted(recorder.kept) == ["double", "halve"]
    assert get_workflow_run_store().get(run_id).status is WorkflowRunStatus.SUCCEEDED


def _build_doubling(counted: types.ModuleType) -> Workflow:
    body = (
        LoopBody()
        .add_step("double", counted.double, LoopInput(), path=Var("path"))
        .set_finished_when(Output("double") > 5.0, value=Output("double"))
    )
    return (
        Workflow("doubling")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_step("add", counted.add_one, Var("start"), path=Var("path"))
        .add_loop_until("doubles", body=body, max_passes=5)
    )


def test_the_output_of_each_pass_and_of_its_loop_goes_through_the_recorder_after_the_pass(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    text = build_module_text(_build_doubling(counted)._graph, "doubling.py")
    _store_code(text)
    run_id = _create_run(text, {"start": 1.0, "path": str(tmp_path / "calls.txt")})
    recorder = _KeepingRecorder()

    # Act
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(run_id, recorder)

    # Assert
    assert list(recorder.kept) == [
        "doubles/1/double",
        "doubles/1",
        "doubles/2/double",
        "doubles/2",
        "doubles",
    ]
    assert get_workflow_run(run_id).get_step_output("doubles/1") == 4.0


def test_a_replay_writes_no_output_of_a_pass_or_of_its_loop(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    text = build_module_text(_build_doubling(counted)._graph, "doubling.py")
    _store_code(text)
    values: dict[str, object] = {"start": 1.0, "path": str(tmp_path / "calls.txt")}
    recorder = _KeepingRecorder()
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(
        _create_run(text, values), recorder
    )

    # Act
    replayed = _create_run(text, values)
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(replayed, recorder)

    # Assert
    assert get_workflow_run_store().get(replayed).status is WorkflowRunStatus.SUCCEEDED
    written = get_object_store().iterate_keys_under(ObjectKey(f"workflow-run/{replayed}"))
    # The recorded outputs alone: a preview is written for every step that answers, a
    # RECOMPUTE step of a replay included.
    assert [key for key in written if "/recorded/" in key] == []


def test_the_recorder_keeps_the_json_record_of_each_output_and_never_the_output(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    _store_code(text)
    run_id = _create_run(text, {"start": 1.0, "path": str(tmp_path / "calls.txt")})
    recorder = _KeepingRecorder()

    # Act
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(run_id, recorder)

    # Assert
    assert all(isinstance(record, str) for record in recorder.kept.values())
    output_types = OutputTypes({"double": float, "halve": float}, {})
    outputs = StepOutputs(run_id, get_object_store(), output_types)
    read_back = {
        key: outputs.load_output(key, str(record)) for key, record in recorder.kept.items()
    }
    assert read_back == {"double": 4.0, "halve": 2.0}


def test_a_replay_answers_each_recorded_step_from_its_record_and_runs_each_recomputed_step_again(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    calls = tmp_path / "calls.txt"
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    _store_code(text)
    values: dict[str, object] = {"start": 1.0, "path": str(calls)}
    recorder = _KeepingRecorder()
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(
        _create_run(text, values), recorder
    )

    # Act
    replayed = _create_run(text, values)
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(replayed, recorder)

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
    run = get_finished_run(
        _build_counted(counted).run(project=RUN_PROJECT, start=1.0, path=str(calls))
    )
    before = _read_calls(calls)

    # Act
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(
        run.run_id, InProcessStepRecorder()
    )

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
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(
        run_id, InProcessStepRecorder()
    )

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
    key = ObjectKey(f"workflow-code/{hash_workflow_code(text)}.py")
    with get_object_store().open_for_write(key) as stream:
        stream.write(changed.encode("utf-8"))
    run_id = _create_run(text, {"start": 1.0, "path": str(calls)})

    # Act
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(
        run_id, InProcessStepRecorder()
    )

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
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(
        run_id, InProcessStepRecorder()
    )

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
    started = get_finished_run(
        _build_counted(counted).run(project=RUN_PROJECT, start=1.0, path=calls)
    )

    # Act
    run = get_finished_run(get_workflow_run(started.run_id))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert run.values == {"start": 1.0, "path": calls}
    assert run.get_step_output("halve") == 2.0


def test_awaiting_a_run_that_ends_partially_succeeded_returns(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    """A run with a failed branch ends partially succeeded, and an await of it must return."""
    # Arrange
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    run_id = _create_run(text, {"start": 1.0, "path": str(tmp_path / "calls.txt")})
    store = get_workflow_run_store()
    store.mark_running(run_id)

    # Act
    store.record_outcome(
        run_id, "this-test", WorkflowRunStatus.PARTIALLY_SUCCEEDED, "1 of 4 branches failed"
    )
    run = get_finished_run(get_workflow_run(run_id))

    # Assert
    assert str(run.get_status()) == "partially_succeeded, 1 of 4 branches failed"


def test_a_handle_by_run_id_reads_the_status_of_a_run_whose_stored_code_cannot_run(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    stored = text + "\nprint('any other python')\n"
    run_id = _create_run(stored, {"start": 1.0, "path": str(tmp_path)}, _store_code(stored))
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(
        run_id, InProcessStepRecorder()
    )

    # Act
    run = get_workflow_run(run_id)

    # Assert
    assert str(run.get_status()).startswith("failed, the stored code cannot run: line ")
    with pytest.raises(NotGeneratedCodeError):
        run.get_step_output("halve")


def test_a_handle_by_run_id_reads_the_status_of_a_run_whose_stored_module_is_missing(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    run_id = _create_run(text, {"start": 1.0, "path": str(tmp_path)})

    # Act
    run = get_workflow_run(run_id)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.QUEUED
    with pytest.raises(StoredModuleNotFoundError):
        _ = run.values


def test_a_run_that_cannot_start_for_another_reason_fails_and_ends_in_this_process(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    _store_code(text)
    run_id = _create_run(text, {"start": "not a number", "path": str(tmp_path)})
    ended = build_run_end(run_id)

    # Act
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(
        run_id, InProcessStepRecorder()
    )

    # Assert
    state = get_workflow_run_store().get(run_id).state
    assert state.status is WorkflowRunStatus.FAILED
    assert state.note is not None and state.note.startswith("the run could not start: ")
    assert ended.done() and ended.exception() is None


def test_a_recorded_step_that_raises_an_exception_that_cannot_be_pickled_records_its_own_error(
    counted: types.ModuleType,
) -> None:
    # Arrange
    workflow = Workflow("counted").add_variable("start", float)
    workflow.add_step("fail", counted.fail_holding_a_lock, Var("start"))

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    (record,) = run.list_step_statuses()
    assert (record.error_type, record.error_message) == (
        "RuntimeError",
        "the cost table is missing",
    )


class _PicklingRecorder(_KeepingRecorder):
    """Keeps the error of each step pickled, as DBOS does, and answers a later call with that
    key by raising it read back, without a call."""

    def __init__(self) -> None:
        super().__init__()
        self.kept_errors: dict[str, bytes] = {}

    def run_step[**P, R](
        self, step_key: str, function: Callable[P, R], /, *args: P.args, **kwargs: P.kwargs
    ) -> R:
        if step_key not in self.kept_errors:
            try:
                return function(*args, **kwargs)
            except Exception as error:
                self.kept_errors[step_key] = pickle.dumps(error)
        raise pickle.loads(self.kept_errors[step_key])


@pytest.mark.parametrize(
    ("failing_step", "error_type", "error_message"),
    [
        ("fail_holding_a_lock", "RuntimeError", "the cost table is missing"),
        ("fail_with_two_arguments", "CostTableError", "2030: the cost table is missing"),
    ],
    ids=["an exception that cannot be pickled", "an exception that cannot be unpickled"],
)
def test_a_recorded_step_error_that_the_recorder_reads_back_names_the_real_failure(
    counted: types.ModuleType,
    tmp_path: Path,
    failing_step: str,
    error_type: str,
    error_message: str,
) -> None:
    # Arrange
    workflow = Workflow("counted").add_variable("start", float)
    workflow.add_step("fail", getattr(counted, failing_step), Var("start"))
    text = build_module_text(workflow._graph, "counted.py")
    run_id = _create_run(text, {"start": 1.0}, _store_code(text))

    recorder = _PicklingRecorder()

    # Act
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(run_id, recorder)
    replayed = _create_run(text, {"start": 1.0}, _store_code(text))
    WorkflowEngine(get_workflow_run_store(), get_object_store()).run(replayed, recorder)

    # Assert
    for attempted in (run_id, replayed):
        (record,) = get_workflow_run_store().list_steps(attempted)
        assert (record.error_type, record.error_message) == (error_type, error_message)


def test_a_run_with_an_async_step_leaves_the_durable_runtime_able_to_run_the_next(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    workflow = _build_counted(counted)
    get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0, path=str(tmp_path / "first.txt")))

    # Act
    second = get_finished_run(
        workflow.run(project=RUN_PROJECT, start=1.0, path=str(tmp_path / "second.txt"))
    )

    # Assert
    assert second.get_status().status is WorkflowRunStatus.SUCCEEDED


def _wait_until(predicate: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _WAIT_SECONDS
    while not predicate():
        if time.monotonic() > deadline:
            raise AssertionError("condition not met within the time limit")
        time.sleep(0.01)


def test_a_run_that_the_runtime_stops_in_a_recorded_step_continues_after_the_runtime_starts(
    counted: types.ModuleType, quick_take_over: float, tmp_path: Path
) -> None:
    # Arrange
    calls = tmp_path / "calls.txt"
    workflow = Workflow("counted").add_variable("start", float).add_variable("path", str)
    workflow.add_step("wait", counted.wait_for_release, Var("start"), path=Var("path"))
    run = workflow.run(project=RUN_PROJECT, start=1.0, path=str(calls))
    _wait_until(Path(f"{calls}.started").exists)
    stop_runner()
    Path(f"{calls}.released").touch()

    # Act
    get_runner()

    # Assert
    finished = get_finished_run(run)
    assert finished.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert list_step_keys_and_statuses(finished) == [("wait", StepStatus.SUCCEEDED)]


def test_a_loop_test_that_the_runtime_stops_in_pass_3_reads_pass_2_from_its_record_after_it_starts(
    counted: types.ModuleType, quick_take_over: float, tmp_path: Path
) -> None:
    # Arrange
    calls = tmp_path / "calls.txt"
    level = Output("level")
    body = (
        LoopBody()
        .add_step(
            "level", counted.double_after_release_at, LoopInput(), path=Var("path"), wait_at=4.0
        )
        .set_finished_when(level - Previous(level) >= Var("gap"), value=level)
    )
    workflow = (
        Workflow("counted")
        .add_variable("start", float)
        .add_variable("path", str)
        .add_variable("gap", float)
        .add_step("first", counted.add_one, Var("start"), path=Var("path"))
        .add_loop_until("level-loop", body=body, max_passes=5)
    )
    run = workflow.run(project=RUN_PROJECT, start=0.0, path=str(calls), gap=3.0)
    _wait_until(Path(f"{calls}.started").exists)
    stop_runner()
    Path(f"{calls}.released").touch()

    # Act
    get_runner()

    # Assert
    finished = get_finished_run(run)
    assert finished.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert list_step_keys_and_statuses(finished) == [
        ("first", StepStatus.SUCCEEDED),
        ("level-loop", StepStatus.SUCCEEDED),
        ("level-loop/1", StepStatus.SUCCEEDED),
        ("level-loop/1/level", StepStatus.SUCCEEDED),
        ("level-loop/2", StepStatus.SUCCEEDED),
        ("level-loop/2/level", StepStatus.SUCCEEDED),
        ("level-loop/3", StepStatus.SUCCEEDED),
        ("level-loop/3/level", StepStatus.SUCCEEDED),
    ]
    assert finished.get_step_output("level-loop/3/level") == 8.0
    called = _read_calls(calls)
    assert called.count("add_one") == 2
    assert called.count("double_after_release_at") <= 4


class _NotRecordingRecorder(InProcessStepRecorder):
    """Runs each step, and then cannot record it, as DBOS cannot once its runtime stops."""

    def run_step[**P, R](
        self, step_key: str, function: Callable[P, R], /, *args: P.args, **kwargs: P.kwargs
    ) -> R:
        try:
            function(*args, **kwargs)
        finally:
            raise StepNotRecordedError(step_key)


@pytest.mark.parametrize("step_name", ["double", "fail_with_two_arguments"])
def test_a_step_that_the_recorder_does_not_record_ends_neither_the_step_nor_the_run(
    counted: types.ModuleType, tmp_path: Path, step_name: str
) -> None:
    # Arrange
    workflow = Workflow("counted").add_variable("start", float).add_variable("path", str)
    step_function = getattr(counted, step_name)
    path = {"path": Var("path")} if step_name == "double" else {}
    workflow.add_step("unrecorded", step_function, Var("start"), **path)
    text = build_module_text(workflow._graph, "counted.py")
    run_id = _create_run(
        text, {"start": 1.0, "path": str(tmp_path / "calls.txt")}, _store_code(text)
    )
    ended = build_run_end(run_id)

    # Act
    with pytest.raises(StepNotRecordedError):
        WorkflowEngine(get_workflow_run_store(), get_object_store()).run(
            run_id, _NotRecordingRecorder()
        )

    # Assert
    assert get_workflow_run_store().get(run_id).status is WorkflowRunStatus.RUNNING
    steps = get_workflow_run_store().list_steps(run_id)
    assert [(record.step_key, record.status) for record in steps] == [
        ("unrecorded", StepStatus.RUNNING)
    ]
    assert not ended.done()


class _PoolTakingRecorder(_NotRecordingRecorder):
    """Makes its own pool the loop's default in an async step, as DBOS does."""

    def __init__(self) -> None:
        self.pool = ThreadPoolExecutor()

    async def run_async_step[**P, R](
        self,
        step_key: str,
        function: Callable[P, Awaitable[R]],
        /,
        *args: P.args,
        **kwargs: P.kwargs,
    ) -> R:
        asyncio.get_running_loop().set_default_executor(self.pool)
        return await function(*args, **kwargs)


def test_a_step_that_the_recorder_does_not_record_leaves_the_pool_of_the_recorder_open(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    workflow = Workflow("counted").add_variable("start", float).add_variable("path", str)
    workflow.add_step("halve", counted.halve_later, Var("start"), path=Var("path"))
    workflow.add_step("double", counted.double, path=Var("path"))
    text = build_module_text(workflow._graph, "counted.py")
    run_id = _create_run(
        text, {"start": 1.0, "path": str(tmp_path / "calls.txt")}, _store_code(text)
    )
    recorder = _PoolTakingRecorder()

    # Act
    with pytest.raises(StepNotRecordedError):
        WorkflowEngine(get_workflow_run_store(), get_object_store()).run(run_id, recorder)

    # Assert
    assert recorder.pool.submit(lambda: "open").result() == "open"
    recorder.pool.shutdown()


class _FirstReadFailingStore:
    """Raises on the first read of a run, as a locked database does, and passes on the rest."""

    def __init__(self, store: WorkflowRunStore) -> None:
        self._store = store
        self._has_failed = False

    def get(self, run_id: str) -> WorkflowRunRecord:
        if not self._has_failed:
            self._has_failed = True
            raise RuntimeError("database is locked")
        return self._store.get(run_id)

    def __getattr__(self, name: str) -> object:
        return getattr(self._store, name)


def test_a_run_whose_first_read_fails_ends_in_this_process_with_the_error_of_the_read(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    # Arrange
    text = build_module_text(_build_counted(counted)._graph, "counted.py")
    _store_code(text)
    run_id = _create_run(text, {"start": 1.0, "path": str(tmp_path / "calls.txt")})
    ended = build_run_end(run_id)
    store = cast(WorkflowRunStore, _FirstReadFailingStore(get_workflow_run_store()))

    # Act
    with pytest.raises(RuntimeError, match="database is locked"):
        WorkflowEngine(store, get_object_store()).run(run_id, InProcessStepRecorder())

    # Assert
    assert ended.done()
    with pytest.raises(RuntimeError, match="database is locked"):
        ended.result()


def _start_the_runner_with_no_backfill() -> None:
    """A stop keeps its beat while the measures backfill that get_runner queues still runs,
    which a slow machine reaches, so a test of the beat starts the runner without it."""
    start_runner(submits_the_jobs_due_at_start=False)


def test_a_clean_stop_leaves_no_beat() -> None:
    """Decision 5 of #1439: a deploy does not hold a run for the take-over limit."""
    # Arrange
    _start_the_runner_with_no_backfill()
    heartbeats = get_persistence().heartbeat_store
    assert heartbeats.list_live_executor_ids(since=0.0) != []

    # Act
    stop_runner()

    # Assert
    assert heartbeats.list_live_executor_ids(since=0.0) == []


def test_a_run_that_starts_after_a_stop_and_a_start_runs_in_this_process(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    """A stop refuses every run that reaches the engine after it, so the start of the runtime
    that a deploy makes in the same process must let runs in again."""
    # Arrange
    get_runner()
    stop_runner()

    # Act
    get_runner()
    run = _build_counted(counted).run(
        project=RUN_PROJECT, start=1.0, path=str(tmp_path / "calls.txt")
    )

    # Assert
    ended = get_finished_run(run, seconds=_WAIT_SECONDS)
    assert ended.get_status().status is WorkflowRunStatus.SUCCEEDED, ended.list_step_statuses()


def test_a_stop_that_cannot_remove_its_beat_still_stops(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The next process then waits the take-over limit, which is what a crash costs."""
    # Arrange
    _start_the_runner_with_no_backfill()
    heartbeats = get_persistence().heartbeat_store
    refused: list[str] = []

    def refuse(executor_id: str) -> None:
        refused.append(executor_id)
        raise RuntimeError("database is locked")

    monkeypatch.setattr(heartbeats, "discard_beat", refuse)

    # Act
    stop_runner()

    # Assert
    assert len(refused) == 1
    left_behind = heartbeats.list_live_executor_ids(since=0.0)
    assert left_behind != []
    # The stop ran to its end, so the next start launches DBOS under a new executor id.
    get_runner()
    assert set(heartbeats.list_live_executor_ids(since=0.0)) > set(left_behind)


def _run_the_held_step(held_step: Callable[..., object], calls: Path) -> WorkflowRun:
    _start_the_runner_with_no_backfill()
    workflow = Workflow("counted").add_variable("start", float).add_variable("path", str)
    workflow.add_step("wait", held_step, Var("start"), path=Var("path"))
    run = workflow.run(project=RUN_PROJECT, start=1.0, path=str(calls))
    _wait_until(Path(f"{calls}.started").exists)
    return run


def test_a_clean_stop_of_a_run_that_waits_on_the_loop_leaves_no_beat(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    """The stop cancels the wait of the step, so no work of the run outlives this process and
    the next one continues the run without waiting the take-over limit."""
    # Arrange
    calls = tmp_path / "calls.txt"
    run = _run_the_held_step(counted.wait_on_the_loop_for_release, calls)
    heartbeats = get_persistence().heartbeat_store

    # Act
    stop_runner()

    # Assert
    assert heartbeats.list_live_executor_ids(since=0.0) == []
    assert not get_workflow_run_store().get(run.run_id).status.is_terminal


def test_a_clean_stop_keeps_its_beat_while_a_step_runs_in_a_thread(
    counted: types.ModuleType, tmp_path: Path
) -> None:
    """A cancel does not end a step that runs in a thread, so this process keeps its beat and
    the next one waits the take-over limit, as it does after a crash."""
    # Arrange
    calls = tmp_path / "calls.txt"
    run = _run_the_held_step(counted.wait_for_release, calls)
    heartbeats = get_persistence().heartbeat_store

    # Act
    stop_runner()

    # Assert
    assert heartbeats.list_live_executor_ids(since=0.0) != []
    assert not get_workflow_run_store().get(run.run_id).status.is_terminal
    # The run holds the engine until its thread ends, so the wait below is what keeps it out
    # of the stop of the next test.
    assert stop_runs_in_this_process(0.0) == [run.run_id]
    # Frees the step's thread, which the stop left running.
    Path(f"{calls}.released").touch()
    assert stop_runs_in_this_process(_WAIT_SECONDS) == []


def test_a_start_fault_of_a_run_the_stop_marked_records_no_end(
    counted: types.ModuleType, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A fault of the start obeys the stop's no-end rule too: a record of FAILED is terminal,
    and the next process leaves a run that has ended as it is."""
    # Arrange
    workflow = Workflow("counted").add_variable("start", float).add_variable("path", str)
    workflow.add_step("add", counted.add_one, Var("start"), path=Var("path"))
    text = build_module_text(workflow._graph, "counted.py")
    run_id = _create_run(text, {"start": 1.0, "path": str(tmp_path / "calls.txt")})
    engine = WorkflowEngine(get_workflow_run_store(), get_object_store())

    def stop_the_runs_then_fail(record: WorkflowRunRecord, object_store: object) -> StoredRun:
        stop_runs_in_this_process(0.0)
        raise RuntimeError("the stored code could not be read")

    monkeypatch.setattr("tz_ps_workflow._durable_runs.load_stored_run", stop_the_runs_then_fail)

    # Act
    with pytest.raises(WorkflowRunStoppedError):
        engine.run(run_id, InProcessStepRecorder())

    # Assert
    assert not get_workflow_run_store().get(run_id).status.is_terminal


def test_a_run_whose_step_ends_after_the_stop_records_no_end(
    counted: types.ModuleType, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """A cancel does not end the step's thread, so the step comes back after the stop. Its
    next write of the run is refused there, so the run records no end and no outcome for that
    step, and another process continues it. The recorder here still works, as DBOS's does
    not, so only the engine's own guard keeps the run resumable."""
    # Arrange
    calls = tmp_path / "calls.txt"
    workflow = Workflow("counted").add_variable("start", float).add_variable("path", str)
    workflow.add_step("wait", counted.wait_for_release, Var("start"), path=Var("path"))
    text = build_module_text(workflow._graph, "counted.py")
    run_id = _create_run(text, {"start": 1.0, "path": str(calls)}, _store_code(text))
    engine = WorkflowEngine(get_workflow_run_store(), get_object_store())

    # Act
    with ThreadPoolExecutor() as pool, caplog.at_level(logging.WARNING, logger="tz_ps_workflow"):
        running = pool.submit(engine.run, run_id, InProcessStepRecorder())
        _wait_until(Path(f"{calls}.started").exists)
        stopped = stop_runs_in_this_process(0.1)
        Path(f"{calls}.released").touch()
        with pytest.raises(WorkflowRunStoppedError):
            running.result(timeout=_WAIT_SECONDS)

    # Assert
    assert stopped == [run_id]
    assert "stopped with this process" in caplog.text
    assert not get_workflow_run_store().get(run_id).status.is_terminal
    assert list_step_keys_and_statuses(get_workflow_run(run_id)) == [("wait", StepStatus.RUNNING)]
