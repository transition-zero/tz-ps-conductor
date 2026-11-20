"""Each solve process here is a stand-in, which writes a heartbeat file under the storage
root while it runs, so a test sees whether a run's process started and whether it
stopped."""

from __future__ import annotations

import time
from pathlib import Path
from typing import TYPE_CHECKING

from dbos import DBOS, WorkflowStatusString
from tz_ps_datawarehouse import RunRequest, StorageConfig
from tz_ps_models import JobStatus, NetworkRef, NewVersionTarget, StoredVersionInput
from tz_ps_runner import Runner

from tests.support.solve_process_stand_in import ATTEMPTS, HEARTBEATS
from tests.support.waits import stops_growing, wait_until
from tz_ps_conductor.dependencies import clear_dependencies, get_config, get_runner

if TYPE_CHECKING:
    from tests.component.conftest import StartRunner, StoreDispatch


def _submit(runner: Runner, network: NetworkRef) -> str:
    return runner.solve(
        RunRequest(
            method="optimize", input=StoredVersionInput(network=network), target=NewVersionTarget()
        )
    )


def _find_heartbeat(run_id: str) -> Path:
    return get_config(StorageConfig).resolved_root_path / HEARTBEATS / run_id


def _count_attempts(run_id: str) -> int:
    path = get_config(StorageConfig).resolved_root_path / ATTEMPTS / run_id
    return len(path.read_text().splitlines()) if path.exists() else 0


def _wait_until_process_started(run_id: str) -> None:
    heartbeat = _find_heartbeat(run_id)
    wait_until(heartbeat.exists, f"the solve process of run {run_id!r} to start")


def _wait_until_process_stopped(run_id: str) -> None:
    heartbeat = _find_heartbeat(run_id)
    wait_until(lambda: stops_growing(heartbeat), f"the solve process of run {run_id!r} to stop")


def _read_workflow_status(runner: Runner, run_id: str) -> str | None:
    workflow_id = runner.get_latest_job(run_id).workflow_id
    if workflow_id is None:
        return None
    status = DBOS.get_workflow_status(workflow_id)
    return None if status is None else status.status


def _find_retry_wake_time(runner: Runner, run_id: str) -> float | None:
    """DBOS writes a sleep's row, which holds its wake time in seconds since the epoch,
    before it sleeps. The attempts file is no such signal: the stand-in writes its line
    before the attempt fails, and a cancel landing in between lets the workflow end SUCCESS
    before ``DBOS.cancel_workflow`` reaches it."""
    workflow_id = runner.get_latest_job(run_id).workflow_id
    if workflow_id is None:
        return None
    for step in DBOS.list_workflow_steps(workflow_id):
        if step["function_name"] == "DBOS.sleep":
            wake_time = step["output"]
            assert isinstance(wake_time, float), step
            return wake_time
    return None


def test_a_cancelled_run_stops_its_solve_process(
    start_runner: StartRunner, store_dispatch: StoreDispatch
) -> None:
    # Arrange
    runner = start_runner(stand_in="endless")
    run_id = _submit(runner, store_dispatch())
    _wait_until_process_started(run_id)

    # Act
    runner.cancel(run_id)

    # Assert
    assert runner.get_status(run_id) is JobStatus.CANCELLED
    _wait_until_process_stopped(run_id)


def test_a_queued_run_cancelled_before_it_starts_never_starts_a_solve_process(
    start_runner: StartRunner, store_dispatch: StoreDispatch
) -> None:
    # Arrange: one solve at a time, so the second run waits in the queue behind the first
    runner = start_runner(stand_in="endless", durable={"worker_concurrency": 1})
    network = store_dispatch()
    first = _submit(runner, network)
    _wait_until_process_started(first)
    second = _submit(runner, network)

    # Act
    runner.cancel(second)
    runner.cancel(first)

    # Assert
    view = runner.get_run_view(second)
    assert view.latest_attempt.status is JobStatus.CANCELLED, view
    assert view.latest_attempt.started_at is None, view
    assert _read_workflow_status(runner, second) == WorkflowStatusString.CANCELLED.value
    # The queue starts runs in the order they were submitted, so a third run that starts
    # shows that the second has left the queue without starting.
    third = _submit(runner, network)
    _wait_until_process_started(third)
    runner.cancel(third)
    _wait_until_process_stopped(third)
    assert not _find_heartbeat(second).exists()


def test_a_run_cancelled_while_it_waits_to_retry_starts_no_further_attempt(
    start_runner: StartRunner, store_dispatch: StoreDispatch
) -> None:
    # Arrange
    durable = {"max_attempts": 3, "backoff_seconds": 2, "backoff_rate": 1.0}
    runner = start_runner(stand_in="transient", durable=durable)
    run_id = _submit(runner, store_dispatch())
    wait_until(
        lambda: _find_retry_wake_time(runner, run_id) is not None,
        f"run {run_id!r} to wait to retry",
    )
    wake_time = _find_retry_wake_time(runner, run_id)
    assert wake_time is not None

    # Act
    runner.cancel(run_id)
    cancelled_at = time.time()

    # Assert
    assert cancelled_at < wake_time, "the cancel came after the retry wait had ended"
    assert runner.get_status(run_id) is JobStatus.CANCELLED
    assert _read_workflow_status(runner, run_id) == WorkflowStatusString.CANCELLED.value
    assert _count_attempts(run_id) == 1


def test_a_restart_keeps_a_cancelled_run_cancelled(
    start_runner: StartRunner, store_dispatch: StoreDispatch
) -> None:
    # Arrange
    runner = start_runner(stand_in="endless")
    run_id = _submit(runner, store_dispatch())
    _wait_until_process_started(run_id)
    runner.cancel(run_id)

    # Act
    clear_dependencies()
    restarted = get_runner()

    # Assert
    assert restarted.get_status(run_id) is JobStatus.CANCELLED
