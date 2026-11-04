from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

import pytest
from dbos import DBOS
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_durable_runner import DbosExecutor, RetryPolicy
from tz_ps_models import (
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    NetworkRef,
    NewVersionTarget,
    ObjectKey,
    RecordResult,
    RunInput,
    RunTarget,
    StoredVersionInput,
    VersionId,
)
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
    stored_version: StoredVersionInput,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    start_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url), _RETRIES, _RETRIES).submit_solve(
        "job-1", stored_version, NewVersionTarget(), {"solver_name": "highs"}
    )

    assert work.called.wait(timeout=_TIMEOUT_SECONDS)
    task = work.calls[0]
    assert task.job_id == "job-1"
    assert task.params == {"solver_name": "highs"}


def test_solve_returns_before_the_worker_finishes(
    start_durable: LaunchDurable,
    stored_version: StoredVersionInput,
    blocking_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = blocking_work()
    start_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url), _RETRIES, _RETRIES).submit_solve(
        "job-2", stored_version, NewVersionTarget(), {}
    )
    try:
        assert work.started.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        work.release.set()


def test_the_workflow_id_is_recorded_and_distinct_from_the_job_id(
    start_durable: LaunchDurable,
    stored_version: StoredVersionInput,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    start_durable(work)
    dispatches = RecordingDispatches(jobs_url)

    DbosExecutor(dispatches, _RETRIES, _RETRIES).submit_solve(
        "job-3", stored_version, NewVersionTarget(), {}
    )
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    (job_id, workflow_id) = dispatches.calls[0]
    assert job_id == "job-3"
    assert workflow_id != "job-3"
    assert workflow_id.startswith("job-3:")
    assert DBOS.retrieve_workflow(workflow_id).get_status().workflow_id == workflow_id


def test_the_dispatch_is_recorded_before_the_workflow_is_enqueued(
    start_durable: LaunchDurable,
    stored_version: StoredVersionInput,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    start_durable(recording_work())

    class FailingDispatches(SqliteRunStore):
        def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
            raise RuntimeError("disk full")

    with pytest.raises(RuntimeError):
        DbosExecutor(FailingDispatches(jobs_url), _RETRIES, _RETRIES).submit_solve(
            "job-order", stored_version, NewVersionTarget(), {}
        )
    assert DBOS.get_workflow_status("job-order") is None


def test_a_job_another_dispatch_already_holds_is_not_enqueued(
    start_durable: LaunchDurable,
    stored_version: StoredVersionInput,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    start_durable(recording_work())

    class ClaimedDispatches(RecordingDispatches):
        def record_dispatch(self, job_id: str, workflow_id: str) -> RecordResult:
            super().record_dispatch(job_id, workflow_id)
            return RecordResult.DUPLICATE

    dispatches = ClaimedDispatches(jobs_url)
    DbosExecutor(dispatches, _RETRIES, _RETRIES).submit_solve(
        "job-claimed", stored_version, NewVersionTarget(), {}
    )

    (_, workflow_id) = dispatches.calls[0]
    assert DBOS.get_workflow_status(workflow_id) is None


def _build_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


_HANDOVER_INPUT = HandoverInput(framework="pypsa", keys=_build_keys("workflow-run/run-7/load"))

_HANDOVER_TARGET = HandoverTarget(keys=_build_keys("workflow-run/run-7/solve"))

_STORED_VERSION = StoredVersionInput(
    network=NetworkRef(project="acme", name="example-1", version_id=VersionId("v1"))
)


@pytest.mark.parametrize(
    ("asked_input", "asked_target"),
    [(_STORED_VERSION, NewVersionTarget()), (_HANDOVER_INPUT, _HANDOVER_TARGET)],
    ids=["stored version into a new version", "handover into a handover"],
)
def test_the_input_and_the_target_survive_dbos_serialization(
    start_durable: LaunchDurable,
    recording_work: WorkFactory,
    jobs_url: str,
    asked_input: RunInput,
    asked_target: RunTarget,
) -> None:
    work = recording_work()
    start_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url), _RETRIES, _RETRIES).submit_solve(
        "job-4", asked_input, asked_target, {}
    )
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    # DBOS pickles workflow inputs into its system database, and that round trip is
    # what an interrupted solve is re-run from.
    delivered = work.calls[0]
    assert (delivered.input, delivered.target) == (asked_input, asked_target)


def test_the_retry_policy_is_stored_with_the_workflow(
    start_durable: LaunchDurable,
    stored_version: StoredVersionInput,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    start_durable(work)
    dispatches = RecordingDispatches(jobs_url)

    DbosExecutor(dispatches, _RETRIES, _RETRIES).submit_solve(
        "job-5", stored_version, NewVersionTarget(), {}
    )
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    (_, workflow_id) = dispatches.calls[0]
    stored = DBOS.retrieve_workflow(workflow_id).get_status().input
    assert stored is not None
    assert _RETRIES in stored["args"]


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
