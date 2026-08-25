"""SolveRun awaiting: wake on the completion event; fall back to polling the store
when the completion lands on a different replica."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Mapping
from pathlib import Path

from tz_ps_datawarehouse import NetworkWarehouse, RunStore
from tz_ps_models import (
    OBJECTIVE,
    JobId,
    JobStatus,
    NetworkModel,
    NetworkRef,
    Outcome,
    RunAttribute,
    RunResult,
)
from tz_ps_ports import SolveRequest, SolveTask
from tz_ps_runner import HandoverSpace, Runner, SolveRun
from tz_ps_runner.worker import LocalSolveWorker

_AWAIT_TIMEOUT_SECONDS = 5.0


def _solved(name: str) -> RunResult:
    return RunResult(
        framework_name="acme-fw",
        attributes=(RunAttribute(name=OBJECTIVE, value=1.0),),
    )


class _Solver:
    framework = "faux"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> RunResult:
        model = request.model
        return _solved(model.name)


class _ThreadedExecutor:
    """Runs the solve on another thread, so an await genuinely blocks and is woken by
    the completion event rather than finding the job already finished."""

    def __init__(self) -> None:
        self.worker: LocalSolveWorker | None = None

    def solve(self, job_id: JobId, network: NetworkRef, params: Mapping[str, object]) -> None:
        worker = self.worker
        assert worker is not None
        threading.Thread(
            target=_drive, args=(worker, SolveTask(job_id, network, params, 1)), daemon=True
        ).start()


def _drive(worker: LocalSolveWorker, task: SolveTask) -> None:
    """The three steps in the order a workflow drives them."""
    attempt = worker.compute(task)
    worker.record(task.job_id, worker.publish(task.job_id, attempt))


class _RemoteQueueExecutor:
    """Accepts the job and computes nothing, as if the work went to a remote queue."""

    def solve(self, job_id: JobId, network: NetworkRef, params: Mapping[str, object]) -> None:
        pass


def _model() -> NetworkModel:
    return NetworkModel(name="n", framework_name="faux")


async def _awaited(run: SolveRun) -> SolveRun:
    return await run


def test_await_wakes_on_the_completion_event_without_polling(
    run_store: RunStore,
    networks: NetworkWarehouse,
    stored_network: NetworkRef,
    tmp_path: Path,
) -> None:
    executor = _ThreadedExecutor()
    runner = Runner(
        run_store=run_store,
        networks=networks,
        executor=executor,
        handover=HandoverSpace.under(tmp_path / "handover"),
    )
    executor.worker = runner.worker
    runner.solvers.register(_Solver())

    async def solve_and_await() -> SolveRun:
        # An hour-long poll interval: only the completion event can wake this in time.
        run = SolveRun(run_id=runner.solve(stored_network, {}), runner=runner, poll_seconds=3600)
        return await asyncio.wait_for(_awaited(run), timeout=_AWAIT_TIMEOUT_SECONDS)

    run = asyncio.run(solve_and_await())

    assert run.status() is JobStatus.SUCCEEDED
    assert run.outcome() is not None


def test_await_survives_the_completion_landing_on_another_replica(
    run_store: RunStore,
    networks: NetworkWarehouse,
    stored_network: NetworkRef,
    tmp_path: Path,
) -> None:
    # Two runners on one pair of stores stand in for two copies of the service
    # sharing a database. One copy submits the solve and awaits it; the "job done"
    # call arrives at the other copy, so the awaiting one never has its future set
    # and can only wake by polling the store.
    submitting = Runner(
        run_store=run_store,
        networks=networks,
        executor=_RemoteQueueExecutor(),
        handover=HandoverSpace.under(tmp_path / "handover"),
    )
    notified = Runner(
        run_store=run_store,
        networks=networks,
        executor=_RemoteQueueExecutor(),
        handover=HandoverSpace.under(tmp_path / "handover"),
    )

    async def await_while_the_other_replica_is_notified() -> SolveRun:
        run = SolveRun(
            run_id=submitting.solve(stored_network, {}), runner=submitting, poll_seconds=0.01
        )
        waiting = asyncio.ensure_future(_awaited(run))
        await asyncio.sleep(0.05)
        assert not waiting.done()  # nothing has completed yet
        notified.update_job_status(notified.latest_attempt(run.run_id).job_id, Outcome.success())
        return await asyncio.wait_for(waiting, timeout=_AWAIT_TIMEOUT_SECONDS)

    run = asyncio.run(await_while_the_other_replica_is_notified())

    assert run.status() is JobStatus.SUCCEEDED
    assert not submitting._waiters  # the poll fallback left no waiter behind
