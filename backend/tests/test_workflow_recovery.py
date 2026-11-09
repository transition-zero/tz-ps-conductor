"""The child runs the proving workflow and is killed outright in the solve of pass 3, with no
cleanup, and the run then continues in this process from the same storage root."""

from __future__ import annotations

import json
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_models import ComponentKey, WorkflowRunStatus
from tz_ps_testing.workflow_runs import get_finished_run
from tz_ps_workflow import get_workflow_run

from tests.support.workflow_child import (
    RUN_ID,
    SENTINEL,
    SOLVES,
    TALLY,
    build_noting_solvers,
)
from tz_ps_composer import dependencies
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies
from tz_ps_composer.project import Project

_CHILD = Path(__file__).parent / "support" / "workflow_child.py"
_TIMEOUT_SECONDS = 180.0
_RUN_SECONDS = 300.0
_PASS_3_GAS_MW = 70.0
_GAS = ComponentKey(component_type="Generator", name="gas")

pytestmark = pytest.mark.slow


@pytest.fixture
def state_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The child and this process read one config, so they share one storage root."""
    root = tmp_path / "root"
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(root)}}))
    clear_dependencies()
    return tmp_path


def _wait_until(predicate: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.05)
    raise AssertionError("condition not met within the time limit")


def _kill_the_child_in_the_solve_of_pass_3(state_dir: Path) -> str:
    command = [sys.executable, str(_CHILD), str(state_dir), str(_PASS_3_GAS_MW)]
    child = subprocess.Popen(command)
    try:
        _wait_until((state_dir / SENTINEL).exists)
    finally:
        # kill(), not terminate(): SIGTERM would let handlers run and buffers flush.
        child.kill()
        child.wait(timeout=_TIMEOUT_SECONDS)
    return (state_dir / RUN_ID).read_text(encoding="utf-8")


def _read_lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").splitlines()


def _continue_the_run(state_dir: Path, monkeypatch: pytest.MonkeyPatch, run_id: str) -> None:
    solvers = build_noting_solvers(state_dir, "parent", block_at_mw=-1.0)
    monkeypatch.setattr(dependencies, "build_solvers", solvers)
    run = get_finished_run(get_workflow_run(run_id), seconds=_RUN_SECONDS)
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED, run.list_step_statuses()


def test_a_run_killed_in_the_solve_of_pass_3_continues_and_solves_no_earlier_pass_again(
    state_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    run_id = _kill_the_child_in_the_solve_of_pass_3(state_dir)

    # Act
    _continue_the_run(state_dir, monkeypatch, run_id)

    # Assert
    assert _read_lines(state_dir / SOLVES) == [
        "child 30.0",
        "child 50.0",
        "child 70.0",
        "parent 70.0",
        "parent 90.0",
        "parent 110.0",
    ]
    saved = Project.get("Demo").get_network("short-of-supply")
    assert saved.model.find_value(_GAS, "p_nom") == 110.0


def test_a_recomputed_step_runs_again_on_recovery_and_a_recorded_step_does_not(
    state_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    run_id = _kill_the_child_in_the_solve_of_pass_3(state_dir)

    # Act
    _continue_the_run(state_dir, monkeypatch, run_id)

    # Assert
    assert sorted(_read_lines(state_dir / TALLY)) == ["recomputed", "recomputed", "recorded"]
