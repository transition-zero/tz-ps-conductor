"""The DBOS singleton's lifecycle: launched once, torn down cleanly, relaunchable."""

from __future__ import annotations

import threading
from collections.abc import Mapping
from pathlib import Path

from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_durable_runner import DbosExecutor, launch, shutdown
from tz_ps_models import JobId, NetworkModel

_TIMEOUT_SECONDS = 30.0


class RecordingWork:
    def __init__(self) -> None:
        self.calls: list[JobId] = []
        self.called = threading.Event()

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self.calls.append(job_id)
        self.called.set()


class DiscardedDispatches(SqliteJobStore):
    """The dispatch log is irrelevant to lifecycle: nothing here reconciles."""

    def record_dispatch(self, job_id: JobId, workflow_id: str) -> None:
        pass


def test_launching_twice_is_harmless(state_dir: Path) -> None:
    launch(_url(state_dir), RecordingWork())
    try:
        # DBOS may be constructed only once per process, so a second launch must not
        # attempt it — two inbound adapters resolving the runner would each call this.
        launch(_url(state_dir), RecordingWork())
    finally:
        shutdown()


def test_a_second_launch_rebinds_the_worker(state_dir: Path, network: NetworkModel) -> None:
    stale = RecordingWork()
    launch(_url(state_dir), stale)
    rebuilt = RecordingWork()

    # Runner.reset() builds a fresh worker; the workflow must reach that one, not
    # the collaborator captured by the first launch.
    launch(_url(state_dir), rebuilt)
    try:
        DbosExecutor(DiscardedDispatches(_jobs_url(state_dir))).solve(
            JobId("job-rebind"), network, {}
        )
        assert rebuilt.called.wait(timeout=_TIMEOUT_SECONDS)
        assert stale.calls == []
    finally:
        shutdown()


def test_shutdown_allows_a_later_launch(state_dir: Path) -> None:
    launch(_url(state_dir), RecordingWork())
    shutdown()

    launch(_url(state_dir), RecordingWork())
    shutdown()


def test_shutdown_without_launch_is_harmless() -> None:
    shutdown()


def _jobs_url(state_dir: Path) -> str:
    state_dir.mkdir(parents=True, exist_ok=True)
    return f"sqlite:///{state_dir / 'jobs.sqlite'}"


def _url(state_dir: Path) -> str:
    state_dir.mkdir(parents=True, exist_ok=True)
    return f"sqlite:///{state_dir / 'dbos.sqlite'}"
