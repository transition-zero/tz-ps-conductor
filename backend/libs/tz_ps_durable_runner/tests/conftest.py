"""The doubles are handed out as classes by fixtures rather than imported: every
`tests/` dir in the workspace resolves to the bare module `tests`, so importing
across them picks up the app's conftest instead of this one.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from tz_ps_durable_runner import (
    DurableConfig,
    DurableRuntime,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_models import NetworkRef, Outcome, StoredVersionInput, VersionId
from tz_ps_ports import Published, SolveAttempt, SolveSteps, SolveTask

_TIMEOUT_SECONDS = 30.0

RuntimeFactory = Callable[..., DurableRuntime]


class RecordingWork:
    def __init__(self) -> None:
        self.calls: list[SolveTask] = []
        self.published: list[str] = []
        self.recorded: list[Published] = []
        self.called = threading.Event()

    def solve(self, task: SolveTask) -> SolveAttempt:
        self.calls.append(task)
        self.called.set()
        return SolveAttempt(Outcome.build_success(), None)

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        self.published.append(job_id)
        return Published(attempt.outcome, None)

    def record_outcome(self, job_id: str, published: Published) -> None:
        self.recorded.append(published)


class BlockingWork:
    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()

    def solve(self, task: SolveTask) -> SolveAttempt:
        self.started.set()
        self.release.wait(timeout=_TIMEOUT_SECONDS)
        return SolveAttempt(Outcome.build_success(), None)

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        return Published(attempt.outcome, None)

    def record_outcome(self, job_id: str, published: Published) -> None:
        return None


@pytest.fixture
def recording_work() -> type[RecordingWork]:
    return RecordingWork


@pytest.fixture
def blocking_work() -> type[BlockingWork]:
    return BlockingWork


@pytest.fixture
def build_workflows_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'dbos.sqlite'}"


@pytest.fixture
def jobs_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'jobs.sqlite'}"


@pytest.fixture
def runtime_for(build_workflows_url: str) -> RuntimeFactory:
    def _runtime(
        work: SolveSteps,
        *,
        url: str | None = None,
        config: DurableConfig | None = None,
    ) -> DurableRuntime:
        return DurableRuntime(
            system_database_url=url or build_workflows_url,
            work=work,
            config=config or DurableConfig(),
        )

    return _runtime


@pytest.fixture
def start_durable(runtime_for: RuntimeFactory) -> Iterator[Callable[[SolveSteps], None]]:
    """Teardown is unconditional: DBOS is a process-wide singleton, so a leaked one
    breaks the next test."""

    def _start(work: SolveSteps) -> None:
        start_durable_runtime(runtime_for(work))

    yield _start
    stop_durable_runtime()


@pytest.fixture
def stored_version() -> StoredVersionInput:
    """No warehouse backs this reference: the member depends on the contracts alone,
    and nothing here reads the version it names."""
    return StoredVersionInput(
        network=NetworkRef(project="acme", name="example-1", version_id=VersionId("v1"))
    )
