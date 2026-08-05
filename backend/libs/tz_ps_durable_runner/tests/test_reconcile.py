"""Reconciliation gets stalled jobs moving again, and fails only what cannot re-run.

The two mismatch cases below are the whole reason this exists: DBOS filters its
recovery on (executor_id, application_version), so a change to *either* leaves a
perfectly good job stranded with nobody intending to run it.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, cast

import pytest
from dbos import DBOS, DBOSConfig
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_durable_runner import (
    DbosExecutor,
    Reconciliation,
    SolveWork,
    launch,
    reconcile_jobs,
    shutdown,
)
from tz_ps_models import (
    FailureReason,
    JobId,
    JobStatus,
    NetworkModel,
    Outcome,
    RecordResult,
    ResultRef,
)

_TIMEOUT_SECONDS = 30.0

LaunchDurable = Callable[[SolveWork], None]
# The doubles come from conftest as classes: a test module cannot import them by
# name (see the conftest docstring), so their type is not nameable here.
WorkFactory = Any


class SeamCompletion:
    """Stands in for ``Runner.update_job_status``: the one path a job takes to a
    terminal state, so a reconciliation that skipped it would leave ``calls`` empty."""

    def __init__(self, store: SqliteJobStore) -> None:
        self._store = store
        self.calls: list[JobId] = []

    def update_job_status(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        self.calls.append(job_id)
        return self._store.record_outcome(job_id, outcome)


class IdleWork:
    """Runs but records nothing, leaving the job non-terminal by design."""

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        pass


class CompletingWork:
    """Completes the job, as the real worker does via the inbound seam."""

    def __init__(self, store: SqliteJobStore) -> None:
        self._store = store
        self.called = threading.Event()

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self._store.record_outcome(job_id, Outcome.success(ResultRef(key="recovered")))
        self.called.set()


def test_a_job_that_was_never_dispatched_is_failed(
    launch_durable: LaunchDurable, tmp_path: Path
) -> None:
    launch_durable(IdleWork())
    store = _store(tmp_path)
    job_id = store.create().job_id  # created, never handed to the executor

    result = reconcile_jobs(store, SeamCompletion(store))

    # Nothing was checkpointed, so there are no inputs to re-run from.
    assert result == Reconciliation(redispatched=[], failed=[job_id])
    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.DISPATCH_ERROR


def test_a_failure_is_recorded_through_the_completion_seam(
    launch_durable: LaunchDurable, tmp_path: Path
) -> None:
    launch_durable(IdleWork())
    store = _store(tmp_path)
    job_id = store.create().job_id
    completion = SeamCompletion(store)

    reconcile_jobs(store, completion)

    # Not straight to the store: the seam is also what releases anything waiting on
    # the job, so a second route to a terminal state would leave those waiters hung.
    assert completion.calls == [job_id]


def test_a_reachable_pending_job_is_left_alone(
    launch_durable: LaunchDurable, tmp_path: Path, blocking_work: WorkFactory
) -> None:
    work = blocking_work()
    launch_durable(work)
    store = _store(tmp_path)
    job_id = _dispatch(store)
    assert work.started.wait(timeout=_TIMEOUT_SECONDS)

    try:
        # DBOS recovery runs on a background thread, so touching this would race a
        # workflow that is about to resume.
        assert reconcile_jobs(store, SeamCompletion(store)) == Reconciliation()
    finally:
        work.release.set()

    job = store.get(job_id)
    assert job is not None
    assert job.outcome is None


def test_a_job_that_finished_after_the_snapshot_is_left_alone(
    launch_durable: LaunchDurable, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    launch_durable(IdleWork())
    store = _store(tmp_path)
    job_id = _dispatch(store)
    snapshot = store.pending_dispatches()
    store.record_outcome(job_id, Outcome.success(ResultRef(key="already-done")))

    # DBOS's own recovery thread is running while this reads a snapshot, so re-reading
    # the job is what stops one that just completed being forked and re-solved.
    monkeypatch.setattr(store, "pending_dispatches", lambda: snapshot)
    assert reconcile_jobs(store, SeamCompletion(store)) == Reconciliation()


def test_a_job_stranded_by_a_version_change_is_re_dispatched(
    tmp_path: Path, workflows_url: str, blocking_work: WorkFactory
) -> None:
    store = _store(tmp_path)
    job_id = _stall_a_job(store, workflows_url, blocking_work())
    completing = CompletingWork(store)

    _relaunch_with(workflows_url, completing, app_version="a-later-version")
    try:
        assert reconcile_jobs(store, SeamCompletion(store)) == Reconciliation(
            redispatched=[job_id], failed=[]
        )
        # Re-dispatch means the work runs again, not that we gave up on it.
        assert completing.called.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        shutdown()

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_a_job_stranded_by_an_executor_change_is_re_dispatched(
    tmp_path: Path, workflows_url: str, blocking_work: WorkFactory
) -> None:
    store = _store(tmp_path)
    job_id = _stall_a_job(store, workflows_url, blocking_work())
    completing = CompletingWork(store)

    # A new executor id is what DBOS__VMID or a Conductor key produces on restart;
    # checking only the version would leave this job pending forever.
    _relaunch_with(workflows_url, completing, executor_id="a-different-executor")
    try:
        assert reconcile_jobs(store, SeamCompletion(store)) == Reconciliation(
            redispatched=[job_id], failed=[]
        )
        assert completing.called.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        shutdown()

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_re_dispatch_records_the_id_it_forks_under(
    tmp_path: Path, workflows_url: str, blocking_work: WorkFactory
) -> None:
    store = _store(tmp_path)
    job_id = _stall_a_job(store, workflows_url, blocking_work())
    original = store.pending_dispatches()[0].workflow_id

    # Idle work leaves the job pending, so the recorded id is still readable after.
    _relaunch_with(workflows_url, IdleWork(), app_version="a-later-version")
    try:
        reconcile_jobs(store, SeamCompletion(store))

        # The store names the fork before DBOS creates it, and the id still names its
        # job — otherwise the next reconcile judges the job against another workflow.
        forked = store.pending_dispatches()[0].workflow_id
        assert forked is not None
        assert forked != original
        assert forked.startswith(f"{job_id}:")
        assert DBOS.get_workflow_status(forked) is not None
    finally:
        shutdown()


def test_a_cancelled_workflow_is_failed_rather_than_resurrected(
    launch_durable: LaunchDurable, tmp_path: Path, blocking_work: WorkFactory
) -> None:
    work = blocking_work()
    launch_durable(work)
    store = _store(tmp_path)
    job_id = _dispatch(store)
    assert work.started.wait(timeout=_TIMEOUT_SECONDS)
    workflow_id = store.pending_dispatches()[0].workflow_id
    assert workflow_id is not None
    DBOS.cancel_workflow(workflow_id)
    work.release.set()

    result = reconcile_jobs(store, SeamCompletion(store))

    # Cancelling was somebody's decision; a fork would quietly undo it.
    assert result == Reconciliation(redispatched=[], failed=[job_id])


def _store(state_dir: Path) -> SqliteJobStore:
    return SqliteJobStore(f"sqlite:///{state_dir / 'jobs.sqlite'}")


def _dispatch(store: SqliteJobStore) -> JobId:
    job_id = store.create().job_id
    DbosExecutor(store).solve(job_id, NetworkModel(name="n", framework_name="f"), {})
    return job_id


def _stall_a_job(store: SqliteJobStore, workflows_url: str, work: Any) -> JobId:
    """Leave a job mid-flight under the current executor and version, then stop DBOS."""
    launch(workflows_url, work)
    try:
        job_id = _dispatch(store)
        assert work.started.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        work.release.set()
        shutdown()
    return job_id


def _relaunch_with(
    workflows_url: str,
    work: SolveWork,
    *,
    app_version: str | None = None,
    executor_id: str | None = None,
) -> None:
    """Relaunch over the same state with DBOS's recovery predicate shifted."""
    import tz_ps_durable_runner.runtime as runtime_module

    build_config = runtime_module._dbos_config

    def shifted(url: str) -> DBOSConfig:
        settings: dict[str, Any] = dict(build_config(url))
        if app_version is not None:
            settings["application_version"] = app_version
        if executor_id is not None:
            settings["executor_id"] = executor_id
        return cast(DBOSConfig, settings)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(runtime_module, "_dbos_config", shifted)
        launch(workflows_url, work)
