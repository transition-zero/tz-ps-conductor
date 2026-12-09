"""A child runs a workflow with branches and is killed in the last branch, with no cleanup.
A live process takes the run over after the take-over limit and continues it. Every process
reads one config, so they share one storage root."""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import pytest
from tz_ps_models import StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import get_finished_run
from tz_ps_workflow import WorkflowRun, get_workflow_run

from tests.support import workflow_branch_child
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies


@dataclass(frozen=True)
class _KilledChild:
    run_id: str
    pid: int


_CHILD = Path(__file__).parent / "support" / "workflow_branch_child.py"
_HEARTBEAT_SECONDS = 0.2
_TAKEOVER_SECONDS = 2.0

pytestmark = pytest.mark.slow


@pytest.fixture
def state_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    sections = {
        "storage": {"root_path": str(tmp_path / "root")},
        "durable": {
            "heartbeat_seconds": _HEARTBEAT_SECONDS,
            "takeover_seconds": _TAKEOVER_SECONDS,
        },
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(sections))
    clear_dependencies()
    return tmp_path


@contextmanager
def _kill_the_child_in_the_last_branch(state_dir: Path) -> Iterator[_KilledChild]:
    """Answers the run id and the child's process id once it blocks in the last branch."""
    child = subprocess.Popen([sys.executable, str(_CHILD), str(state_dir)])
    try:
        # Both files: the workflow writes the sentinel on a thread of its own, so it can
        # come before the child's main thread has written the run id.
        run_id_path = state_dir / workflow_branch_child.RUN_ID
        wait_until((state_dir / workflow_branch_child.SENTINEL).exists)
        wait_until(lambda: run_id_path.exists() and run_id_path.read_text("utf-8") != "")
        run_id = run_id_path.read_text(encoding="utf-8")
        yield _KilledChild(run_id, child.pid)
    finally:
        # kill(), not terminate(): SIGTERM would let handlers run and buffers flush.
        child.kill()
        child.wait(timeout=TIMEOUT_SECONDS)


def _read_tally(state_dir: Path) -> list[str]:
    path = state_dir / workflow_branch_child.TALLY
    return path.read_text(encoding="utf-8").splitlines() if path.exists() else []


def _release_the_blocked_branch(state_dir: Path) -> None:
    """The run keeps the values it started with, so the block of the last branch is released
    by a file that this process writes, not by a value of the run."""
    (state_dir / workflow_branch_child.RELEASE).write_text("go", encoding="utf-8")


def _continue_the_run(run_id: str) -> WorkflowRun:
    try:
        run = get_finished_run(get_workflow_run(run_id), seconds=TIMEOUT_SECONDS)
    except TimeoutError:
        held = get_workflow_run(run_id)
        rows = [(row.step_key, row.status.value) for row in held.list_step_statuses()]
        raise AssertionError(f"the run did not end: {held.get_status()}, rows {rows}") from None
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED, run.list_step_statuses()
    return run


def test_a_run_killed_in_the_last_branch_continues_with_the_same_branches(
    state_dir: Path,
) -> None:
    # Arrange
    with _kill_the_child_in_the_last_branch(state_dir) as child:
        pass

    # Act
    _release_the_blocked_branch(state_dir)
    run = _continue_the_run(child.run_id)

    # Assert
    branch_rows = [
        (record.step_key, record.status)
        for record in run.list_step_statuses()
        if record.step_key.count("/") == 1
    ]
    assert branch_rows == [
        ("sweep/1", StepStatus.SUCCEEDED),
        ("sweep/2", StepStatus.SUCCEEDED),
        ("sweep/3", StepStatus.SUCCEEDED),
        ("sweep/4", StepStatus.SUCCEEDED),
    ]


def test_a_branch_that_finished_runs_no_step_again_after_the_restart(state_dir: Path) -> None:
    # Arrange
    with _kill_the_child_in_the_last_branch(state_dir) as child:
        pass
    before = _read_tally(state_dir)

    # Act
    _release_the_blocked_branch(state_dir)
    _continue_the_run(child.run_id)

    # Assert
    added = _read_tally(state_dir)[len(before) :]
    assert before == [
        f"{child.pid} {name} {price}"
        for price in workflow_branch_child.PRICES
        for name in ("tally", "block")
    ]
    # Every branch that finished answers from its record, and the one step that runs again is
    # the step of the last branch, which stopped before it wrote its output.
    assert len(added) == 1, added
    pid, name, price = added[0].split()
    assert (name, float(price)) == ("block", workflow_branch_child.BLOCKED_PRICE)
    assert int(pid) != child.pid


def test_a_write_that_stops_half_way_publishes_no_run_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The child writes the id to a temporary file and renames it, so a write that stops
    half way leaves no RUN_ID for the parent to read."""
    # Arrange
    write_text = Path.write_text

    def stop_half_way(self: Path, data: str, *args: object, **kwargs: object) -> int:
        write_text(self, data[: len(data) // 2], encoding="utf-8")
        raise OSError("the write stopped half way")

    monkeypatch.setattr(Path, "write_text", stop_half_way)

    # Act
    with pytest.raises(OSError):
        workflow_branch_child.publish_the_run_id(tmp_path, "abcdef")

    # Assert
    assert not (tmp_path / workflow_branch_child.RUN_ID).exists()
