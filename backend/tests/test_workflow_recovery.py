"""Processes on one storage root. A child runs a workflow, then it is killed outright or it
stops cleanly, and a live process continues the run. Every process reads one config. A test
of a killed child sets a take-over limit of a few seconds, and a test of a clean stop keeps
the default limit."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from tz_ps_models import ComponentKey, StepStatus, WorkflowRunStatus
from tz_ps_testing.paths import BACKEND
from tz_ps_testing.workflow_runs import get_finished_run
from tz_ps_workflow import get_workflow_run

from tests.support import workflow_package_child, workflow_run_from_child
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tests.support.workflow_child import (
    RUN_ID,
    SENTINEL,
    SOLVES,
    TALLY,
    build_noting_solvers,
)
from tz_ps_conductor import dependencies
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_runner,
    get_workflow_run_store,
)
from tz_ps_conductor.project import Project

_CHILD = "tests.support.workflow_child"
_PACKAGE_CHILD = "tests.support.workflow_package_child"
_RUN_FROM_CHILD = Path(__file__).parent / "support" / "workflow_run_from_child.py"
_RUN_SECONDS = 300.0
_PASS_3_GAS_MW = 70.0
_GAS = ComponentKey(component_type="Generator", name="gas")
_HEARTBEAT_SECONDS = 0.2
_TAKEOVER_SECONDS = 2.0

pytestmark = pytest.mark.slow


@pytest.fixture
def state_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The children and this process read one config, so they share one storage root."""
    durable = {"heartbeat_seconds": _HEARTBEAT_SECONDS, "takeover_seconds": _TAKEOVER_SECONDS}
    return _use_one_config(tmp_path, monkeypatch, durable)


@pytest.fixture
def state_dir_on_the_default_take_over_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Path:
    """The same one storage root, with no ``takeover_seconds``, so the limit is the 300
    seconds of the default."""
    return _use_one_config(tmp_path, monkeypatch, {"heartbeat_seconds": _HEARTBEAT_SECONDS})


def _use_one_config(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, durable: dict[str, float]
) -> Path:
    sections = {"storage": {"root_path": str(tmp_path / "root")}, "durable": durable}
    monkeypatch.setenv(ENV_VAR, json.dumps(sections))
    clear_dependencies()
    return tmp_path


@contextmanager
def _run_child(command: list[str], environment: dict[str, str] | None = None) -> Iterator[None]:
    """Kills the child however the test ends, so none is left behind. Each child runs as a
    module from ``backend``, so it imports the shared test support."""
    child = subprocess.Popen(command, cwd=BACKEND, env=environment)
    try:
        yield
    finally:
        # kill(), not terminate(): SIGTERM would let handlers run and buffers flush.
        child.kill()
        child.wait(timeout=TIMEOUT_SECONDS)


@contextmanager
def _hold_the_child_in_the_solve_of_pass_3(state_dir: Path) -> Iterator[str]:
    command = [sys.executable, "-m", _CHILD, str(state_dir), str(_PASS_3_GAS_MW)]
    with _run_child(command):
        wait_until((state_dir / SENTINEL).exists, "the child to hold in the solve of pass 3")
        yield (state_dir / RUN_ID).read_text(encoding="utf-8")


def _kill_the_child_in_the_solve_of_pass_3(state_dir: Path) -> str:
    with _hold_the_child_in_the_solve_of_pass_3(state_dir) as run_id:
        return run_id


def _read_lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").splitlines()


def _use_noting_solvers(state_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    solvers = build_noting_solvers(state_dir, "parent", block_at_mw=-1.0)
    monkeypatch.setattr(dependencies, "build_solvers", solvers)


def _continue_the_run(state_dir: Path, monkeypatch: pytest.MonkeyPatch, run_id: str) -> None:
    _use_noting_solvers(state_dir, monkeypatch)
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


def test_a_live_process_takes_over_no_step_of_a_run_whose_process_is_alive(
    state_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with _hold_the_child_in_the_solve_of_pass_3(state_dir) as run_id:
        # Arrange
        child_executor = get_workflow_run_store().get(run_id).executor_id
        _use_noting_solvers(state_dir, monkeypatch)

        # Act
        get_runner()
        time.sleep(3 * _TAKEOVER_SECONDS)

        # Assert
        assert get_workflow_run_store().get(run_id).executor_id == child_executor
        assert _read_lines(state_dir / SOLVES) == ["child 30.0", "child 50.0", "child 70.0"]


def _kill_the_child_in_the_solve_of_2033(state_dir: Path) -> str:
    """The child runs the ten-years workflow, then runs it from ``years/8``."""
    run_id_path = state_dir / workflow_run_from_child.RUN_ID
    is_blocked = (state_dir / workflow_run_from_child.SENTINEL).exists
    command = [sys.executable, str(_RUN_FROM_CHILD), str(state_dir), str(TIMEOUT_SECONDS)]
    with _run_child(command):
        wait_until(
            lambda: is_blocked() and run_id_path.exists(),
            "the child to hold in the solve of 2033",
        )
    return run_id_path.read_text(encoding="utf-8")


def test_a_run_from_a_step_killed_in_pass_9_continues_and_solves_no_pass_again(
    state_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    run_id = _kill_the_child_in_the_solve_of_2033(state_dir)
    earlier_id = (state_dir / workflow_run_from_child.EARLIER_RUN_ID).read_text(encoding="utf-8")
    solvers = workflow_run_from_child.build_year_noting_solvers(state_dir, "parent", None)
    monkeypatch.setattr(dependencies, "build_solvers", solvers)

    # Act
    run = get_finished_run(get_workflow_run(run_id), seconds=_RUN_SECONDS)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED, run.list_step_statuses()
    earlier = [f"child {year}" for year in range(2025, 2035)]
    solves = _read_lines(state_dir / workflow_run_from_child.SOLVES)
    assert solves == [*earlier, "child 2032", "child 2033", "parent 2033", "parent 2034"]
    rows = {record.step_key: record for record in run.list_step_statuses()}
    reused = {
        (rows[f"years/{number}"].status, rows[f"years/{number}"].reused_from_run_id)
        for number in range(1, 8)
    }
    assert reused == {(StepStatus.REUSED, earlier_id)}


def _build_environment_with(site: Path, **variables: str) -> dict[str, str]:
    paths = [str(site), *os.environ.get("PYTHONPATH", "").split(os.pathsep)]
    return {**os.environ, "PYTHONPATH": os.pathsep.join(filter(None, paths)), **variables}


def test_a_process_without_a_step_package_leaves_the_run_and_a_process_with_it_continues_it(
    state_dir: Path,
) -> None:
    # Arrange
    site = state_dir / "site-packages"
    workflow_package_child.write_step_package(site)
    environment = _build_environment_with(site)
    start = [sys.executable, "-m", _PACKAGE_CHILD, "start", str(state_dir)]
    with _run_child(start, environment):
        wait_until(
            (state_dir / workflow_package_child.SENTINEL).exists, "the child to hold in its step"
        )
    run_id = (state_dir / workflow_package_child.RUN_ID).read_text(encoding="utf-8")
    started_by = get_workflow_run_store().get(run_id).executor_id
    store = get_workflow_run_store()

    # Act
    get_runner()
    wait_until(lambda: store.get(run_id).note is not None, "the run to note its missing package")
    left = store.get(run_id)
    shown = str(get_workflow_run(run_id).get_status())
    resume = [sys.executable, "-m", _PACKAGE_CHILD, "continue", str(state_dir), run_id]
    with _run_child(resume, environment):
        wait_until(lambda: store.get(run_id).status.is_terminal, "the taken over run to end")

    # Assert
    assert str(left.state) == "running, waiting for a process with step package 'held-steps'"
    assert shown == str(left.state)
    assert left.executor_id == started_by
    ended = store.get(run_id)
    assert (ended.status, ended.note) == (WorkflowRunStatus.SUCCEEDED, None)
    assert ended.executor_id not in (
        started_by,
        dependencies.get_workflow_run_executor().executor_id,
    )


def test_a_run_of_a_cleanly_stopped_child_continues_on_the_default_take_over_limit(
    state_dir_on_the_default_take_over_limit: Path,
) -> None:
    """The default limit is 300 seconds, well past the time limit of the wait below, so the
    second child can only continue the run because the clean stop left no beat."""
    # Arrange
    state_dir = state_dir_on_the_default_take_over_limit
    site = state_dir / "site-packages"
    workflow_package_child.write_step_package(site)
    environment = _build_environment_with(site)
    stop = [sys.executable, "-m", _PACKAGE_CHILD, "stop-cleanly", str(state_dir)]
    subprocess.run(stop, cwd=BACKEND, env=environment, check=True, timeout=TIMEOUT_SECONDS)
    run_id = (state_dir / workflow_package_child.RUN_ID).read_text(encoding="utf-8")
    store = get_workflow_run_store()
    stopped = store.get(run_id)
    assert not stopped.status.is_terminal, stopped.status

    # Act
    resume = [sys.executable, "-m", _PACKAGE_CHILD, "continue", str(state_dir), run_id]
    with _run_child(resume, environment):
        wait_until(lambda: store.get(run_id).status.is_terminal, "the taken over run to end")

    # Assert
    ended = store.get(run_id)
    assert (ended.status, ended.note) == (WorkflowRunStatus.SUCCEEDED, None)
    assert ended.executor_id != stopped.executor_id
