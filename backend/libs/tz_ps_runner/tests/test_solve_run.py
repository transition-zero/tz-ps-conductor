"""SolveRun awaiting: wake on the completion event; fall back to polling the store
when the completion lands on a different replica."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Mapping

from tz_ps_datawarehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
    RunRequest,
    RunStore,
)
from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter
from tz_ps_models import (
    OBJECTIVE,
    JobStatus,
    NetworkModel,
    NetworkRef,
    NewVersionTarget,
    Outcome,
    RunInput,
    RunTarget,
    StoredVersionInput,
)
from tz_ps_ports import NetworkHandover, ObjectStore, SolveRequest, SolveTask
from tz_ps_runner import HandoverSpace, Runner, SolveRun
from tz_ps_runner.worker import LocalSolveWorker
from tz_ps_testing.solved_handover import write_solved_handover

_AWAIT_TIMEOUT_SECONDS = 5.0


class _Solver:
    framework = "faux"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.0})


class _ThreadedExecutor:
    """Runs the solve on another thread, so an await genuinely blocks and is woken by
    the completion event rather than finding the job already finished."""

    def __init__(self) -> None:
        self.worker: LocalSolveWorker | None = None

    def discard_solve(self, job_id: str) -> None:
        pass

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        worker = self.worker
        assert worker is not None
        threading.Thread(
            target=_drive, args=(worker, SolveTask(job_id, input, target, params, 1)), daemon=True
        ).start()


def _drive(worker: LocalSolveWorker, task: SolveTask) -> None:
    attempt = worker.solve(task)
    worker.record_outcome(task.job_id, worker.publish(task.job_id, attempt))


class _RemoteQueueExecutor:
    """Accepts the job and computes nothing, as if the work went to a remote queue."""

    def discard_solve(self, job_id: str) -> None:
        pass

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        pass


def _model() -> NetworkModel:
    return NetworkModel(name="n", framework_name="faux")


async def _awaited(run: SolveRun) -> SolveRun:
    return await run


def test_await_wakes_on_the_completion_event_without_polling(
    run_store: RunStore,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    stored_network: NetworkRef,
    handover_store: ObjectStore,
    handover_writer: SolvedNetworkWriter,
) -> None:
    executor = _ThreadedExecutor()
    runner = Runner(
        run_store=run_store,
        networks=networks,
        projects=projects,
        executor=executor,
        handover=HandoverSpace(handover_store, handover_writer),
    )
    executor.worker = runner.worker
    runner.solvers.add_solver(_Solver())

    async def solve_and_await() -> SolveRun:
        # An hour-long poll interval: only the completion event can wake this in time.
        run = SolveRun(
            run_id=runner.solve(
                RunRequest(
                    method="optimize",
                    input=StoredVersionInput(network=stored_network),
                    target=NewVersionTarget(),
                )
            ),
            runner=runner,
            poll_seconds=3600,
        )
        return await asyncio.wait_for(_awaited(run), timeout=_AWAIT_TIMEOUT_SECONDS)

    run = asyncio.run(solve_and_await())

    assert run.get_status() is JobStatus.SUCCEEDED
    assert run.find_outcome() is not None


def test_await_survives_the_completion_landing_on_another_replica(
    run_store: RunStore,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    stored_network: NetworkRef,
    handover_store: ObjectStore,
    handover_writer: SolvedNetworkWriter,
) -> None:
    # Two runners on one pair of stores stand in for two copies of the service
    # sharing a database. One copy submits the solve and awaits it; the "job done"
    # call arrives at the other copy, so the awaiting one never has its future set
    # and can only wake by polling the store.
    submitting = Runner(
        run_store=run_store,
        networks=networks,
        projects=projects,
        executor=_RemoteQueueExecutor(),
        handover=HandoverSpace(handover_store, handover_writer),
    )
    notified = Runner(
        run_store=run_store,
        networks=networks,
        projects=projects,
        executor=_RemoteQueueExecutor(),
        handover=HandoverSpace(handover_store, handover_writer),
    )

    async def await_while_the_other_replica_is_notified() -> SolveRun:
        run = SolveRun(
            run_id=submitting.solve(
                RunRequest(
                    method="optimize",
                    input=StoredVersionInput(network=stored_network),
                    target=NewVersionTarget(),
                )
            ),
            runner=submitting,
            poll_seconds=0.01,
        )
        waiting = asyncio.ensure_future(_awaited(run))
        await asyncio.sleep(0.05)
        assert not waiting.done()  # nothing has completed yet
        notified.record_outcome(notified.get_latest_job(run.run_id).job_id, Outcome.build_success())
        return await asyncio.wait_for(waiting, timeout=_AWAIT_TIMEOUT_SECONDS)

    run = asyncio.run(await_while_the_other_replica_is_notified())

    assert run.get_status() is JobStatus.SUCCEEDED
    assert not submitting._waiters  # the poll fallback left no waiter behind
