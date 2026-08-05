"""DbosExecutor: the solve reaches the worker through DBOS, with its inputs intact."""

from __future__ import annotations

import threading
from collections.abc import Callable, Mapping
from typing import Any

import pytest
from dbos import DBOS
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_durable_runner import DbosExecutor, SolveWork
from tz_ps_models import JobId, NetworkModel

_TIMEOUT_SECONDS = 30.0

LaunchDurable = Callable[[SolveWork], None]
# The doubles come from conftest as classes: a test module cannot import them by
# name (see the conftest docstring), so their type is not nameable here.
WorkFactory = Any


class RecordingDispatches(SqliteJobStore):
    """A DurableJobStore that remembers which workflow was dispatched for which job."""

    def __init__(self, url: str) -> None:
        super().__init__(url)
        self.calls: list[tuple[JobId, str]] = []

    def record_dispatch(self, job_id: JobId, workflow_id: str) -> None:
        self.calls.append((job_id, workflow_id))


def test_an_enqueued_solve_reaches_the_worker(
    launch_durable: LaunchDurable,
    network: NetworkModel,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    launch_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url)).solve(
        JobId("job-1"), network, {"solver_name": "highs"}
    )

    assert work.called.wait(timeout=_TIMEOUT_SECONDS)
    job_id, _, params = work.calls[0]
    assert job_id == "job-1"
    assert params == {"solver_name": "highs"}


def test_solve_returns_before_the_worker_finishes(
    launch_durable: LaunchDurable, network: NetworkModel, jobs_url: str
) -> None:
    released = threading.Event()
    started = threading.Event()

    class BlockingWork:
        def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
            started.set()
            released.wait(timeout=_TIMEOUT_SECONDS)

    launch_durable(BlockingWork())

    # Fire-and-forget, like the thread executor: solve() must not block on the solve.
    DbosExecutor(RecordingDispatches(jobs_url)).solve(JobId("job-2"), network, {})
    try:
        assert started.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        released.set()


def test_the_workflow_id_is_recorded_and_distinct_from_the_job_id(
    launch_durable: LaunchDurable,
    network: NetworkModel,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    launch_durable(work)
    dispatches = RecordingDispatches(jobs_url)

    DbosExecutor(dispatches).solve(JobId("job-3"), network, {})
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    # Not the job id: a re-dispatch forks a new workflow, and reusing the job id
    # would make that fork a no-op against DBOS's idempotency key.
    (job_id, workflow_id) = dispatches.calls[0]
    assert job_id == "job-3"
    assert workflow_id != "job-3"
    assert workflow_id.startswith("job-3:")
    assert DBOS.retrieve_workflow(workflow_id).get_status().workflow_id == workflow_id


def test_the_dispatch_is_recorded_before_the_workflow_is_enqueued(
    launch_durable: LaunchDurable,
    network: NetworkModel,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    launch_durable(recording_work())

    class FailingDispatches(SqliteJobStore):
        def record_dispatch(self, job_id: JobId, workflow_id: str) -> None:
            raise RuntimeError("disk full")

    # If the order were reversed, a live workflow would exist that the store cannot
    # name, and reconciliation would judge the job against nothing.
    with pytest.raises(RuntimeError):
        DbosExecutor(FailingDispatches(jobs_url)).solve(JobId("job-order"), network, {})
    assert DBOS.get_workflow_status("job-order") is None


def test_the_network_model_survives_dbos_serialization(
    launch_durable: LaunchDurable,
    network: NetworkModel,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    launch_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url)).solve(JobId("job-4"), network, {})
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    # DBOS pickles workflow inputs into its system database; that round trip is what
    # lets it re-run an interrupted solve, so the model must come back equal.
    _, delivered, _ = work.calls[0]
    assert delivered == network
    assert delivered.name == "example-1"
    assert delivered.framework_name == "test-framework"
