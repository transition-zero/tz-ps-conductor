"""SolveJob awaiting: wake on the completion event; fall back to polling the store
when the completion lands on a different replica."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping

from tz_ps_models import JobId, JobStatus, NetworkModel, Outcome
from tz_ps_runner import InMemoryJobStore, InMemoryResultStore, Runner, SolveJob

_AWAIT_TIMEOUT_SECONDS = 5.0


class _Solver:
    framework = "faux"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        return {"solved": model.name}


class _RemoteQueueExecutor:
    """Accepts the job and computes nothing, as if the work went to a remote queue."""

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        pass


def _model() -> NetworkModel:
    return NetworkModel(name="n", framework_name="faux")


async def _awaited(job: SolveJob) -> SolveJob:
    return await job


def test_await_wakes_on_the_completion_event_without_polling() -> None:
    r = Runner()
    r.solvers.register(_Solver())

    async def solve_and_await() -> SolveJob:
        # An hour-long poll interval: only the completion event can wake this in time.
        job = SolveJob(job_id=r.solve(_model(), {}), runner=r, poll_seconds=3600)
        return await asyncio.wait_for(_awaited(job), timeout=_AWAIT_TIMEOUT_SECONDS)

    job = asyncio.run(solve_and_await())

    assert job.status() is JobStatus.SUCCEEDED
    assert job.result() == {"solved": "n"}


def test_await_survives_the_completion_landing_on_another_replica() -> None:
    # Two runners sharing the stores model two replicas of one service sharing a
    # database. The solve is submitted (and awaited) on one replica; the completion
    # callback is delivered to the other, so the awaiter's own future never
    # resolves and only the poll fallback can wake it.
    jobs, results = InMemoryJobStore(), InMemoryResultStore()
    submitting = Runner(job_store=jobs, result_store=results, executor=_RemoteQueueExecutor())
    notified = Runner(job_store=jobs, result_store=results, executor=_RemoteQueueExecutor())

    async def await_while_the_other_replica_is_notified() -> SolveJob:
        job = SolveJob(job_id=submitting.solve(_model(), {}), runner=submitting, poll_seconds=0.01)
        waiting = asyncio.ensure_future(_awaited(job))
        await asyncio.sleep(0.05)
        assert not waiting.done()  # nothing has completed yet
        notified.update_job_status(job.job_id, Outcome.success(results.put({"solved": "n"})))
        return await asyncio.wait_for(waiting, timeout=_AWAIT_TIMEOUT_SECONDS)

    job = asyncio.run(await_while_the_other_replica_is_notified())

    assert job.status() is JobStatus.SUCCEEDED
    assert job.result() == {"solved": "n"}
    assert not submitting._waiters  # the poll fallback left no waiter behind
