from __future__ import annotations

import asyncio
import logging
import threading
import time
from collections.abc import Callable, Mapping

import pytest
from tz_ps_datawarehouse import NetworkWarehouse, RunNotFoundError, RunStore
from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter
from tz_ps_models import (
    OBJECTIVE,
    NetworkKey,
    NetworkRef,
    NewVersionTarget,
    RunInput,
    RunTarget,
    StoredVersionInput,
)
from tz_ps_ports import (
    Executor,
    NetworkHandover,
    ObjectStore,
    SolveCancelledError,
    SolveError,
    SolveRequest,
    SolveStoppedError,
    SolveTask,
)
from tz_ps_runner import (
    FailureReason,
    HandoverSpace,
    JobStatus,
    Outcome,
    RunFinishedError,
    Runner,
    RunWritingResultsError,
    SolveRun,
)
from tz_ps_testing.solved_handover import write_solved_handover

_WAIT_SECONDS = 10
# Longer than the test waits, so only the completion event can wake the awaiting run.
_POLL_SECONDS = 60
# Long enough for the awaiting run to register for the completion event.
_SETTLE_SECONDS = 0.5
_KEY = NetworkKey(project="acme", name="baseline")


class _RecordingExecutor:
    def __init__(self, runs: RunStore) -> None:
        self.runs = runs
        self.cancelled: list[tuple[str, JobStatus]] = []

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        return None

    def cancel_solve(self, job_id: str) -> None:
        self.cancelled.append((job_id, self.runs.get_job(job_id).status))


class _RefusingExecutor:
    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        return None

    def cancel_solve(self, job_id: str) -> None:
        raise RuntimeError("the queue did not answer")


@pytest.fixture
def runner_executor(run_store: RunStore) -> Executor:
    return _RecordingExecutor(run_store)


class _Solver:
    framework = "faux"

    def __init__(self, solve: Callable[[SolveRequest], None] = lambda request: None) -> None:
        self._solve = solve
        self.requests: list[SolveRequest] = []

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.requests.append(request)
        self._solve(request)
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.0})


def _latest_job_id(runner: Runner, run_id: str) -> str:
    return runner.get_latest_job(run_id).job_id


def _drive(runner: Runner, run_id: str, network: NetworkRef) -> None:
    job_id = _latest_job_id(runner, run_id)
    attempt = runner.worker.solve(
        SolveTask(job_id, StoredVersionInput(network=network), NewVersionTarget(), {}, 1)
    )
    runner.worker.record_outcome(job_id, runner.worker.publish(job_id, attempt))


class TestRunnerCancel:
    def test_a_cancel_records_a_cancelled_outcome(self, runner: Runner, run_id: str) -> None:
        runner.cancel(run_id)

        assert (runner.get_status(run_id), runner.find_outcome(run_id)) == (
            JobStatus.CANCELLED,
            Outcome.build_cancelled(),
        )

    def test_the_latest_attempt_is_cancelled_before_the_executor_is_asked_to_stop_it(
        self, runner: Runner, runner_executor: _RecordingExecutor, run_id: str
    ) -> None:
        runner.cancel(run_id)

        assert runner_executor.cancelled == [(_latest_job_id(runner, run_id), JobStatus.CANCELLED)]

    @pytest.mark.parametrize(
        "outcome", [Outcome.build_success(), Outcome.build_failure(FailureReason.INFEASIBLE)]
    )
    def test_a_finished_run_is_not_cancelled(
        self, runner: Runner, run_id: str, outcome: Outcome
    ) -> None:
        runner.record_outcome(_latest_job_id(runner, run_id), outcome)

        with pytest.raises(RunFinishedError):
            runner.cancel(run_id)

        assert runner.get_status(run_id) is outcome.status

    def test_an_unknown_run_is_not_found(self, runner: Runner) -> None:
        with pytest.raises(RunNotFoundError):
            runner.cancel("no-such-run")

    @pytest.mark.parametrize("runner_executor", [_RefusingExecutor()])
    def test_an_executor_that_cannot_stop_the_work_leaves_the_run_cancelled(
        self, runner: Runner, run_id: str
    ) -> None:
        runner.cancel(run_id)

        assert runner.get_status(run_id) is JobStatus.CANCELLED

    def test_a_cancel_in_the_wait_before_a_retry_discards_the_earlier_handovers(
        self,
        runner: Runner,
        run_id: str,
        handover_store: ObjectStore,
        handover_writer: SolvedNetworkWriter,
    ) -> None:
        # Arrange
        job_id = _latest_job_id(runner, run_id)
        space = HandoverSpace(handover_store, handover_writer)
        write_solved_handover(space.build_input_handover(job_id, 1), metadata={})

        # Act
        runner.cancel(run_id)

        # Assert
        assert space.list_job_ids() == []

    def test_a_handover_store_that_fails_leaves_the_run_cancelled(
        self,
        runner: Runner,
        run_id: str,
        handover_store: ObjectStore,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # Arrange
        def fail(prefix: object) -> None:
            raise OSError("the disk did not answer")

        monkeypatch.setattr(handover_store, "iterate_keys_under", fail)

        # Act
        runner.cancel(run_id)

        # Assert
        assert runner.get_status(run_id) is JobStatus.CANCELLED


class TestTheWorkerAndACancel:
    def test_a_solve_that_finishes_after_a_cancel_writes_no_version_and_no_conflict(
        self,
        runner: Runner,
        run_id: str,
        stored_network: NetworkRef,
        networks: NetworkWarehouse,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        # Arrange
        runner.solvers.add_solver(_Solver(lambda request: runner.cancel(run_id)))
        versions_before = networks.list_versions(_KEY)

        # Act
        with caplog.at_level(logging.WARNING):
            _drive(runner, run_id, stored_network)

        # Assert
        assert runner.get_status(run_id) is JobStatus.CANCELLED
        assert runner.get_run(run_id).output_version_id is None
        assert networks.list_versions(_KEY) == versions_before
        assert not [record for record in caplog.records if record.levelno >= logging.ERROR]

    def test_a_cancelled_attempt_does_not_start_its_solve(
        self, runner: Runner, run_id: str, stored_network: NetworkRef
    ) -> None:
        solver = _Solver()
        runner.solvers.add_solver(solver)
        runner.cancel(run_id)

        attempt = runner.worker.solve(
            SolveTask(
                _latest_job_id(runner, run_id),
                StoredVersionInput(network=stored_network),
                NewVersionTarget(),
                {},
                1,
            )
        )

        assert (attempt.outcome, solver.requests) == (Outcome.build_cancelled(), [])

    def test_a_solver_that_stops_for_the_cancel_ends_the_attempt_cancelled_and_leaves_no_handover(
        self,
        runner: Runner,
        run_id: str,
        stored_network: NetworkRef,
        handover_store: ObjectStore,
        handover_writer: SolvedNetworkWriter,
    ) -> None:
        def stop_part_way(request: SolveRequest) -> None:
            write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.0})
            raise SolveCancelledError

        runner.solvers.add_solver(_Solver(stop_part_way))

        attempt = runner.worker.solve(
            SolveTask(
                _latest_job_id(runner, run_id),
                StoredVersionInput(network=stored_network),
                NewVersionTarget(),
                {},
                1,
            )
        )

        assert attempt.outcome == Outcome.build_cancelled()
        assert HandoverSpace(handover_store, handover_writer).list_job_ids() == []

    def test_a_solve_that_answers_after_a_cancel_ends_cancelled_and_leaves_no_handover(
        self,
        runner: Runner,
        run_id: str,
        stored_network: NetworkRef,
        handover_store: ObjectStore,
        handover_writer: SolvedNetworkWriter,
    ) -> None:
        runner.solvers.add_solver(_Solver(lambda request: runner.cancel(run_id)))

        attempt = runner.worker.solve(
            SolveTask(
                _latest_job_id(runner, run_id),
                StoredVersionInput(network=stored_network),
                NewVersionTarget(),
                {},
                1,
            )
        )

        assert attempt.outcome == Outcome.build_cancelled()
        assert HandoverSpace(handover_store, handover_writer).list_job_ids() == []

    @pytest.mark.parametrize(
        "failure",
        [
            SolveError(FailureReason.SOLVER_ERROR, "the solve process closed its pipe"),
            SolveStoppedError(),
        ],
        ids=["solve-error", "stop-of-the-process"],
    )
    def test_a_solve_that_fails_after_a_cancel_ends_cancelled_and_leaves_no_handover(
        self,
        runner: Runner,
        run_id: str,
        stored_network: NetworkRef,
        handover_store: ObjectStore,
        handover_writer: SolvedNetworkWriter,
        failure: BaseException,
    ) -> None:
        def fail_after_the_cancel(request: SolveRequest) -> None:
            runner.cancel(run_id)
            write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.0})
            raise failure

        runner.solvers.add_solver(_Solver(fail_after_the_cancel))

        attempt = runner.worker.solve(
            SolveTask(
                _latest_job_id(runner, run_id),
                StoredVersionInput(network=stored_network),
                NewVersionTarget(),
                {},
                1,
            )
        )

        assert attempt.outcome == Outcome.build_cancelled()
        assert HandoverSpace(handover_store, handover_writer).list_job_ids() == []

    def test_an_attempt_cancelled_before_it_starts_discards_the_earlier_handovers(
        self,
        runner: Runner,
        run_id: str,
        stored_network: NetworkRef,
        handover_store: ObjectStore,
        handover_writer: SolvedNetworkWriter,
    ) -> None:
        # Arrange
        runner.solvers.add_solver(_Solver())
        job_id = _latest_job_id(runner, run_id)
        space = HandoverSpace(handover_store, handover_writer)
        write_solved_handover(
            space.build_output_handover(job_id, 1, holds_a_dimension=False), metadata={}
        )
        runner.cancel(run_id)

        # Act
        runner.worker.solve(
            SolveTask(job_id, StoredVersionInput(network=stored_network), NewVersionTarget(), {}, 2)
        )

        # Assert
        assert space.list_job_ids() == []

    def test_a_cancel_after_the_publish_began_loses_and_the_results_stand(
        self, runner: Runner, run_id: str, stored_network: NetworkRef
    ) -> None:
        # Arrange
        runner.solvers.add_solver(_Solver())
        job_id = _latest_job_id(runner, run_id)
        attempt = runner.worker.solve(
            SolveTask(job_id, StoredVersionInput(network=stored_network), NewVersionTarget(), {}, 1)
        )
        published = runner.worker.publish(job_id, attempt)

        # Act
        with pytest.raises(RunWritingResultsError):
            runner.cancel(run_id)
        runner.worker.record_outcome(job_id, published)

        # Assert
        assert runner.get_status(run_id) is JobStatus.SUCCEEDED
        assert runner.get_run(run_id).output_version_id is not None


class TestSolveRunCancel:
    def test_awaiting_a_run_returns_once_it_is_cancelled(self, runner: Runner, run_id: str) -> None:
        # Arrange
        run = SolveRun(run_id, runner, poll_seconds=_POLL_SECONDS)
        waiter = threading.Thread(target=asyncio.run, args=(_await(run),), daemon=True)
        waiter.start()
        time.sleep(_SETTLE_SECONDS)

        # Act
        run.cancel()
        waiter.join(timeout=_WAIT_SECONDS)

        # Assert
        assert not waiter.is_alive()
        assert run.get_status() is JobStatus.CANCELLED


async def _await(run: SolveRun) -> None:
    await run
