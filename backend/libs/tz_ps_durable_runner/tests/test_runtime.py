from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from dbos import DBOS
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_durable_runner import (
    APPLICATION_VERSION,
    DbosExecutor,
    DurableConfig,
    SystemDatabaseMismatchError,
    launch,
    shutdown,
)
from tz_ps_durable_runner.runtime import QUEUE_NAME, solve_queue
from tz_ps_models import JobId, NetworkRef, RecordResult

_TIMEOUT_SECONDS = 30.0

# The doubles come from conftest as classes: a test module cannot import them by
# name (see the conftest docstring), so their type is not nameable here.
WorkFactory = Any


class DiscardedDispatches(SqliteRunStore):
    """Nothing here reconciles, so the dispatch log is not read back."""

    def record_dispatch(self, job_id: JobId, workflow_id: str) -> RecordResult:
        return RecordResult.APPLIED


def test_launching_twice_is_harmless(runtime_for: Any, recording_work: WorkFactory) -> None:
    launch(runtime_for(recording_work()))
    try:
        launch(runtime_for(recording_work()))
    finally:
        shutdown()


def test_a_second_launch_rebinds_the_worker(
    runtime_for: Any, network: NetworkRef, recording_work: WorkFactory, jobs_url: str
) -> None:
    stale = recording_work()
    launch(runtime_for(stale))
    rebuilt = recording_work()

    launch(runtime_for(rebuilt))
    try:
        DbosExecutor(
            DiscardedDispatches(jobs_url),
            DurableConfig().retry_policy(),
            DurableConfig().storage_retry_policy(),
        ).solve(JobId("job-rebind"), network, {})
        assert rebuilt.called.wait(timeout=_TIMEOUT_SECONDS)
        assert stale.calls == []
    finally:
        shutdown()


def test_relaunching_against_a_different_database_is_refused(
    runtime_for: Any, tmp_path: Path, recording_work: WorkFactory
) -> None:
    launch(runtime_for(recording_work()))
    try:
        with pytest.raises(SystemDatabaseMismatchError):
            launch(runtime_for(recording_work(), url=f"sqlite:///{tmp_path / 'elsewhere.sqlite'}"))
    finally:
        shutdown()


def test_shutdown_allows_a_later_launch(runtime_for: Any, recording_work: WorkFactory) -> None:
    launch(runtime_for(recording_work()))
    shutdown()

    launch(runtime_for(recording_work()))
    shutdown()


def test_shutdown_without_launch_is_harmless() -> None:
    shutdown()


def test_the_queue_takes_its_concurrency_from_the_config(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    launch(runtime_for(recording_work()))
    try:
        queue = solve_queue()
        assert queue is not None
        assert queue.name == QUEUE_NAME
        # Not None, which is what an unconfigured queue would carry.
        assert queue.worker_concurrency == DurableConfig().worker_concurrency
    finally:
        shutdown()


def test_a_later_launch_cannot_change_the_concurrency(
    runtime_for: Any, recording_work: WorkFactory
) -> None:
    """An in-memory queue is declared once per process and refuses a second
    declaration, so the first launch fixes the cap for the whole process. Anything
    needing a different one needs its own process."""
    launch(runtime_for(recording_work()))
    shutdown()

    launch(runtime_for(recording_work(), config=DurableConfig(worker_concurrency=2)))
    try:
        queue = solve_queue()
        assert queue is not None
        assert queue.worker_concurrency == DurableConfig().worker_concurrency
    finally:
        shutdown()


def test_the_application_version_is_pinned(runtime_for: Any, recording_work: WorkFactory) -> None:
    # Left derived it is a hash of the workflow source, so any edit would strand every
    # in-flight job.
    launch(runtime_for(recording_work()))
    try:
        assert DBOS.application_version == APPLICATION_VERSION
    finally:
        shutdown()
