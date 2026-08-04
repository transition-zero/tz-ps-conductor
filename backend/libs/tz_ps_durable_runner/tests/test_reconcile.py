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
from tz_ps_models import FailureReason, JobId, JobStatus, NetworkModel, Outcome, ResultRef

_TIMEOUT_SECONDS = 30.0

LaunchDurable = Callable[[SolveWork], None]


class IdleWork:
    """Runs but records nothing, leaving the job non-terminal by design."""

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        pass


class BlockingWork:
    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self.started.set()
        self.release.wait(timeout=_TIMEOUT_SECONDS)


class RecordingWork:
    """Completes the job, as the real worker does via the inbound seam."""

    def __init__(self, store: SqliteJobStore) -> None:
        self._store = store
        self.called = threading.Event()

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self._store.record_outcome(job_id, Outcome.success(ResultRef(key="recovered")))
        self.called.set()


def test_a_job_that_was_never_dispatched_is_failed(
    launch_durable: LaunchDurable, state_dir: Path
) -> None:
    launch_durable(IdleWork())
    store = _store(state_dir)
    job_id = store.create().job_id  # created, never handed to the executor

    result = reconcile_jobs(store)

    # Nothing was checkpointed, so there are no inputs to re-run from.
    assert result == Reconciliation(redispatched=[], failed=[job_id])
    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.UNKNOWN


def test_a_reachable_pending_job_is_left_alone(
    launch_durable: LaunchDurable, state_dir: Path
) -> None:
    work = BlockingWork()
    launch_durable(work)
    store = _store(state_dir)
    job_id = _dispatch(store)
    assert work.started.wait(timeout=_TIMEOUT_SECONDS)

    try:
        # DBOS recovery runs on a background thread, so touching this would race a
        # workflow that is about to resume.
        assert reconcile_jobs(store) == Reconciliation()
    finally:
        work.release.set()

    job = store.get(job_id)
    assert job is not None
    assert job.outcome is None


def test_a_job_stranded_by_a_version_change_is_re_dispatched(state_dir: Path) -> None:
    store = _store(state_dir)
    job_id = _stall_a_job(store, state_dir)
    completing = RecordingWork(store)

    _relaunch_with(state_dir, completing, app_version="a-later-version")
    try:
        assert reconcile_jobs(store) == Reconciliation(redispatched=[job_id], failed=[])
        # Re-dispatch means the work runs again, not that we gave up on it.
        assert completing.called.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        shutdown()

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_a_job_stranded_by_an_executor_change_is_re_dispatched(state_dir: Path) -> None:
    store = _store(state_dir)
    job_id = _stall_a_job(store, state_dir)
    completing = RecordingWork(store)

    # A new executor id is what DBOS__VMID or a Conductor key produces on restart;
    # checking only the version would leave this job pending forever.
    _relaunch_with(state_dir, completing, executor_id="a-different-executor")
    try:
        assert reconcile_jobs(store) == Reconciliation(redispatched=[job_id], failed=[])
        assert completing.called.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        shutdown()

    job = store.get(job_id)
    assert job is not None
    assert job.status is JobStatus.SUCCEEDED


def test_re_dispatch_follows_the_forked_workflow_id(state_dir: Path) -> None:
    store = _store(state_dir)
    _stall_a_job(store, state_dir)
    original = store.pending_dispatches()[0].workflow_id

    # Idle work leaves the job pending, so the recorded id is still readable after.
    _relaunch_with(state_dir, IdleWork(), app_version="a-later-version")
    try:
        reconcile_jobs(store)
    finally:
        shutdown()

    # DBOS picks the forked id, so the store has to follow it — otherwise the next
    # reconcile judges the job against a workflow that no longer carries it.
    assert store.pending_dispatches()[0].workflow_id != original


def test_a_cancelled_workflow_is_failed_rather_than_resurrected(
    launch_durable: LaunchDurable, state_dir: Path
) -> None:
    work = BlockingWork()
    launch_durable(work)
    store = _store(state_dir)
    job_id = _dispatch(store)
    assert work.started.wait(timeout=_TIMEOUT_SECONDS)
    workflow_id = store.pending_dispatches()[0].workflow_id
    assert workflow_id is not None
    DBOS.cancel_workflow(workflow_id)
    work.release.set()

    result = reconcile_jobs(store)

    # Cancelling was somebody's decision; a fork would quietly undo it.
    assert result == Reconciliation(redispatched=[], failed=[job_id])


def _store(state_dir: Path) -> SqliteJobStore:
    return SqliteJobStore(f"sqlite:///{state_dir / 'jobs.sqlite'}")


def _dispatch(store: SqliteJobStore) -> JobId:
    job_id = store.create().job_id
    DbosExecutor(store).solve(job_id, NetworkModel(name="n", framework_name="f"), {})
    return job_id


def _stall_a_job(store: SqliteJobStore, state_dir: Path) -> JobId:
    """Leave a job mid-flight under the current executor and version, then stop DBOS."""
    work = BlockingWork()
    launch(_url(state_dir), work)
    try:
        job_id = _dispatch(store)
        assert work.started.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        work.release.set()
        shutdown()
    return job_id


def _relaunch_with(
    state_dir: Path,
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
        launch(_url(state_dir), work)


def _url(state_dir: Path) -> str:
    state_dir.mkdir(parents=True, exist_ok=True)
    return f"sqlite:///{state_dir / 'dbos.sqlite'}"
