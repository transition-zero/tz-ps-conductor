"""Each solve runs in a process of its own, under compute.solve_memory_limit_bytes, which
counts what the solve adds after it starts. On Linux a thread's stack takes 8 MiB, so a
solve cannot start one within 4 MiB."""

from __future__ import annotations

from typing import TYPE_CHECKING

from tz_ps_datawarehouse import RunRequest
from tz_ps_models import FailureReason, JobStatus, NewVersionTarget, StoredVersionInput

from tests.support.waits import wait_until

if TYPE_CHECKING:
    from tests.component.conftest import StartRunner, StoreDispatch


def test_a_solve_over_its_memory_limit_fails_alone_and_the_runner_keeps_answering(
    start_runner: StartRunner, store_dispatch: StoreDispatch
) -> None:
    # Arrange
    compute = {"memory_limit_bytes": 1_048_576, "solve_memory_limit_bytes": 4_194_304}
    runner = start_runner(compute=compute)
    network = store_dispatch()

    # Act
    run_id = runner.solve(
        RunRequest(
            method="optimize", input=StoredVersionInput(network=network), target=NewVersionTarget()
        )
    )
    wait_until(lambda: runner.find_outcome(run_id) is not None, f"the run {run_id!r}")

    # Assert
    outcome = runner.find_outcome(run_id)
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.OUT_OF_MEMORY, outcome
    assert outcome.detail == "the solve went over its memory limit of 4.0 MiB", outcome
    assert runner.get_status(run_id) is JobStatus.FAILED
    assert [run.run.run_id for run in runner.runs.list()] == [run_id]
