"""The DBOS singleton's lifecycle: launched once, torn down cleanly, relaunchable."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_durable_runner import (
    DbosExecutor,
    SystemDatabaseMismatchError,
    launch,
    shutdown,
)
from tz_ps_models import JobId, NetworkModel

_TIMEOUT_SECONDS = 30.0

# The doubles come from conftest as classes: a test module cannot import them by
# name (see the conftest docstring), so their type is not nameable here.
WorkFactory = Any


class DiscardedDispatches(SqliteJobStore):
    """The dispatch log is irrelevant to lifecycle: nothing here reconciles."""

    def record_dispatch(self, job_id: JobId, workflow_id: str) -> None:
        pass


def test_launching_twice_is_harmless(workflows_url: str, recording_work: WorkFactory) -> None:
    launch(workflows_url, recording_work())
    try:
        # DBOS may be constructed only once per process, so a second launch must not
        # attempt it — two inbound adapters resolving the runner would each call this.
        launch(workflows_url, recording_work())
    finally:
        shutdown()


def test_a_second_launch_rebinds_the_worker(
    workflows_url: str, network: NetworkModel, recording_work: WorkFactory, jobs_url: str
) -> None:
    stale = recording_work()
    launch(workflows_url, stale)
    rebuilt = recording_work()

    # Runner.reset() builds a fresh worker; the workflow must reach that one, not
    # the collaborator captured by the first launch.
    launch(workflows_url, rebuilt)
    try:
        DbosExecutor(DiscardedDispatches(jobs_url)).solve(
            JobId("job-rebind"), network, {}
        )
        assert rebuilt.called.wait(timeout=_TIMEOUT_SECONDS)
        assert stale.calls == []
    finally:
        shutdown()


def test_relaunching_against_a_different_database_is_refused(
    workflows_url: str, tmp_path: Path, recording_work: WorkFactory
) -> None:
    launch(workflows_url, recording_work())
    try:
        # Accepting it would leave DBOS checkpointing to the first database while its
        # caller reads job records from the second.
        with pytest.raises(SystemDatabaseMismatchError):
            launch(f"sqlite:///{tmp_path / 'elsewhere.sqlite'}", recording_work())
    finally:
        shutdown()


def test_shutdown_allows_a_later_launch(workflows_url: str, recording_work: WorkFactory) -> None:
    launch(workflows_url, recording_work())
    shutdown()

    launch(workflows_url, recording_work())
    shutdown()


def test_shutdown_without_launch_is_harmless() -> None:
    shutdown()

