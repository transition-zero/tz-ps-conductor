from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from dbos import DBOS
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_durable_runner import DbosExecutor, RetryPolicy
from tz_ps_models import JobId, NetworkRef, RecordResult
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
        self.calls: list[tuple[JobId, str]] = []

    def record_dispatch(self, job_id: JobId, workflow_id: str) -> RecordResult:
        self.calls.append((job_id, workflow_id))
        return RecordResult.APPLIED


def test_an_enqueued_solve_reaches_the_worker(
    launch_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    launch_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url), _RETRIES, _RETRIES).solve(
        JobId("job-1"), network, {"solver_name": "highs"}
    )

    assert work.called.wait(timeout=_TIMEOUT_SECONDS)
    task = work.calls[0]
    assert task.job_id == "job-1"
    assert task.params == {"solver_name": "highs"}


def test_solve_returns_before_the_worker_finishes(
    launch_durable: LaunchDurable,
    network: NetworkRef,
    blocking_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = blocking_work()
    launch_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url), _RETRIES, _RETRIES).solve(
        JobId("job-2"), network, {}
    )
    try:
        assert work.started.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        work.release.set()


def test_the_workflow_id_is_recorded_and_distinct_from_the_job_id(
    launch_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    launch_durable(work)
    dispatches = RecordingDispatches(jobs_url)

    DbosExecutor(dispatches, _RETRIES, _RETRIES).solve(JobId("job-3"), network, {})
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    (job_id, workflow_id) = dispatches.calls[0]
    assert job_id == "job-3"
    assert workflow_id != "job-3"
    assert workflow_id.startswith("job-3:")
    assert DBOS.retrieve_workflow(workflow_id).get_status().workflow_id == workflow_id


def test_the_dispatch_is_recorded_before_the_workflow_is_enqueued(
    launch_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    launch_durable(recording_work())

    class FailingDispatches(SqliteRunStore):
        def record_dispatch(self, job_id: JobId, workflow_id: str) -> RecordResult:
            raise RuntimeError("disk full")

    with pytest.raises(RuntimeError):
        DbosExecutor(FailingDispatches(jobs_url), _RETRIES, _RETRIES).solve(
            JobId("job-order"), network, {}
        )
    assert DBOS.get_workflow_status("job-order") is None


def test_a_job_another_dispatch_already_holds_is_not_enqueued(
    launch_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    launch_durable(recording_work())

    class ClaimedDispatches(RecordingDispatches):
        def record_dispatch(self, job_id: JobId, workflow_id: str) -> RecordResult:
            super().record_dispatch(job_id, workflow_id)
            return RecordResult.DUPLICATE

    dispatches = ClaimedDispatches(jobs_url)
    DbosExecutor(dispatches, _RETRIES, _RETRIES).solve(JobId("job-claimed"), network, {})

    (_, workflow_id) = dispatches.calls[0]
    assert DBOS.get_workflow_status(workflow_id) is None


def test_the_network_reference_survives_dbos_serialization(
    launch_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    launch_durable(work)

    DbosExecutor(RecordingDispatches(jobs_url), _RETRIES, _RETRIES).solve(
        JobId("job-4"), network, {}
    )
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    # DBOS pickles workflow inputs into its system database, and that round trip is
    # what an interrupted solve is re-run from.
    delivered = work.calls[0].network
    assert delivered == network
    assert delivered.name == "example-1"
    assert delivered.project == "acme"


def test_the_retry_policy_is_stored_with_the_workflow(
    launch_durable: LaunchDurable,
    network: NetworkRef,
    recording_work: WorkFactory,
    jobs_url: str,
) -> None:
    work = recording_work()
    launch_durable(work)
    dispatches = RecordingDispatches(jobs_url)

    DbosExecutor(dispatches, _RETRIES, _RETRIES).solve(JobId("job-5"), network, {})
    assert work.called.wait(timeout=_TIMEOUT_SECONDS)

    (_, workflow_id) = dispatches.calls[0]
    stored = DBOS.retrieve_workflow(workflow_id).get_status().input
    assert stored is not None
    assert _RETRIES in stored["args"]
