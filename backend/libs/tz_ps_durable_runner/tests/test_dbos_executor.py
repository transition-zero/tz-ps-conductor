from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

import pytest
from dbos import DBOS
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_durable_runner import DbosExecutor, RetryPolicy
from tz_ps_models import NetworkRef, RecordResult
from tz_ps_ports import SolveSteps

_TIMEOUT_SECONDS = 30.0
_RETRIES = RetryPolicy(max_attempts=1, backoff_seconds=0.0, backoff_rate=1.0)

LaunchDurable = Callable[[SolveSteps], None]
# The doubles come from conftest as classes: a test module cannot import them by
# name (see the conftest docstring), so their type is not nameable here.
WorkFactory = Any


class RecordingDispatches(SqliteRunStore):
    def __init__(self, url: str) -> None:
        super().__init__(url)
        self.calls: list[tuple[str, str]] = []

    def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
        self.calls.append((job_id, workflow_id))
        return RecordResult.APPLIED


def test_an_enqueued_solve_reaches_the_worker(
    start_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    start_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url), _RETRIES, _RETRIES).submit_solve(
        "job-1", network, {"solver_name": "highs"}
    )

    assert work.called.wait(timeout=_TIMEOUT_SECONDS)
    task = work.calls[0]
    assert task.job_id == "job-1"
    assert task.params == {"solver_name": "highs"}


def test_solve_returns_before_the_worker_finishes(
    start_durable: LaunchDurable,
    network: NetworkRef,
    blocking_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = blocking_work()
    start_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url), _RETRIES, _RETRIES).submit_solve(
        "job-2", network, {}
    )
    try:
        assert work.started.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        work.release.set()


def test_the_workflow_id_is_recorded_and_distinct_from_the_job_id(
    start_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    start_durable(work)
    dispatches = RecordingDispatches(jobs_url)

    DbosExecutor(dispatches, _RETRIES, _RETRIES).submit_solve("job-3", network, {})
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    (job_id, workflow_id) = dispatches.calls[0]
    assert job_id == "job-3"
    assert workflow_id != "job-3"
    assert workflow_id.startswith("job-3:")
    assert DBOS.retrieve_workflow(workflow_id).get_status().workflow_id == workflow_id


def test_the_dispatch_is_recorded_before_the_workflow_is_enqueued(
    start_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    start_durable(recording_work())

    class FailingDispatches(SqliteRunStore):
        def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
            raise RuntimeError("disk full")

    with pytest.raises(RuntimeError):
        DbosExecutor(FailingDispatches(jobs_url), _RETRIES, _RETRIES).submit_solve(
            "job-order", network, {}
        )
    assert DBOS.get_workflow_status("job-order") is None


def test_a_job_another_dispatch_already_holds_is_not_enqueued(
    start_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    start_durable(recording_work())

    class ClaimedDispatches(RecordingDispatches):
        def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
            super().record_dispatch(job_id, workflow_id)
            return RecordResult.DUPLICATE

    dispatches = ClaimedDispatches(jobs_url)
    DbosExecutor(dispatches, _RETRIES, _RETRIES).submit_solve("job-claimed", network, {})

    (_, workflow_id) = dispatches.calls[0]
    assert DBOS.get_workflow_status(workflow_id) is None


def test_the_network_reference_survives_dbos_serialization(
    start_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    start_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url), _RETRIES, _RETRIES).submit_solve(
        "job-4", network, {}
    )
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    # DBOS pickles workflow inputs into its system database, and that round trip is
    # what an interrupted solve is re-run from.
    delivered = work.calls[0].network
    assert delivered == network
    assert delivered.name == "example-1"
    assert delivered.project == "acme"


def test_the_retry_policy_is_stored_with_the_workflow(
    start_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    start_durable(work)
    dispatches = RecordingDispatches(jobs_url)

    DbosExecutor(dispatches, _RETRIES, _RETRIES).submit_solve("job-5", network, {})
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    (_, workflow_id) = dispatches.calls[0]
    stored = DBOS.retrieve_workflow(workflow_id).get_status().input
    assert stored is not None
    assert _RETRIES in stored["args"]


def test_a_cancel_cancels_the_workflow_dispatched_for_the_job(
    monkeypatch: pytest.MonkeyPatch, jobs_url: str
) -> None:
    # Arrange
    store = SqliteRunStore(jobs_url)
    job_id = store.create_job("run-1")
    store.record_dispatch(job_id, "workflow-1")
    cancelled: list[str] = []
    monkeypatch.setattr(DBOS, "cancel_workflow", lambda workflow_id: cancelled.append(workflow_id))

    # Act
    DbosExecutor(store, _RETRIES, _RETRIES).cancel_solve(job_id)

    # Assert
    assert cancelled == ["workflow-1"]


def test_a_cancel_of_a_job_never_dispatched_cancels_nothing(
    monkeypatch: pytest.MonkeyPatch, jobs_url: str
) -> None:
    store = SqliteRunStore(jobs_url)
    job_id = store.create_job("run-1")
    cancelled: list[str] = []
    monkeypatch.setattr(DBOS, "cancel_workflow", lambda workflow_id: cancelled.append(workflow_id))

    DbosExecutor(store, _RETRIES, _RETRIES).cancel_solve(job_id)

    assert cancelled == []


def test_a_cancel_from_a_thread_with_a_running_event_loop_cancels_the_workflow(
    monkeypatch: pytest.MonkeyPatch, jobs_url: str
) -> None:
    # Arrange
    store = SqliteRunStore(jobs_url)
    job_id = store.create_job("run-1")
    store.record_dispatch(job_id, "workflow-1")
    cancelled: list[str] = []
    monkeypatch.setattr(DBOS, "cancel_workflow", _refuse_a_running_loop(cancelled))

    async def cancel_in_a_notebook_cell() -> None:
        DbosExecutor(store, _RETRIES, _RETRIES).cancel_solve(job_id)

    # Act
    asyncio.run(cancel_in_a_notebook_cell())

    # Assert
    assert cancelled == ["workflow-1"]


def _refuse_a_running_loop(cancelled: list[str]) -> Callable[[str], None]:
    def cancel_workflow(workflow_id: str) -> None:
        if _is_a_loop_running():
            raise RuntimeError("cancel_workflows() was called while an event loop is running")
        cancelled.append(workflow_id)

    return cancel_workflow


def _is_a_loop_running() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True
