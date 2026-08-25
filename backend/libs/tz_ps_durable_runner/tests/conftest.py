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
    JobCompletion,
    launch,
    shutdown,
)
from tz_ps_models import JobId, NetworkRef, Outcome, RecordResult, VersionId
from tz_ps_ports import Published, SolveAttempt, SolveSteps, SolveTask

_TIMEOUT_SECONDS = 30.0

RuntimeFactory = Callable[..., DurableRuntime]


class RecordingWork:
    """Records what each step was asked to do, so a test can read the sequence back."""

    def __init__(self) -> None:
        self.calls: list[SolveTask] = []
        self.published: list[JobId] = []
        self.recorded: list[Published] = []
        self.called = threading.Event()

    def compute(self, task: SolveTask) -> SolveAttempt:
        self.calls.append(task)
        self.called.set()
        return SolveAttempt(Outcome.success(), None)

    def publish(self, job_id: JobId, attempt: SolveAttempt) -> Published:
        self.published.append(job_id)
        return Published(attempt.outcome, None)

    def record(self, job_id: JobId, published: Published) -> None:
        self.recorded.append(published)


class BlockingWork:
    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()

    def compute(self, task: SolveTask) -> SolveAttempt:
        self.started.set()
        self.release.wait(timeout=_TIMEOUT_SECONDS)
        return SolveAttempt(Outcome.success(), None)

    def publish(self, job_id: JobId, attempt: SolveAttempt) -> Published:
        return Published(attempt.outcome, None)

    def record(self, job_id: JobId, published: Published) -> None:
        return None


@pytest.fixture
def recording_work() -> type[RecordingWork]:
    return RecordingWork


@pytest.fixture
def blocking_work() -> type[BlockingWork]:
    return BlockingWork


@pytest.fixture
def workflows_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'dbos.sqlite'}"


@pytest.fixture
def jobs_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'jobs.sqlite'}"


class NullCompletion:
    """Nothing in this suite waits on a job, so completions are dropped."""

    def update_job_status(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        return RecordResult.APPLIED


@pytest.fixture
def runtime_for(workflows_url: str) -> RuntimeFactory:
    def _runtime(
        work: SolveSteps,
        *,
        url: str | None = None,
        config: DurableConfig | None = None,
        completion: JobCompletion | None = None,
    ) -> DurableRuntime:
        return DurableRuntime(
            system_database_url=url or workflows_url,
            work=work,
            completion=completion or NullCompletion(),
            config=config or DurableConfig(),
        )

    return _runtime


@pytest.fixture
def launch_durable(runtime_for: RuntimeFactory) -> Iterator[Callable[[SolveSteps], None]]:
    """Teardown is unconditional: DBOS is a process-wide singleton, so a leaked one
    breaks the next test."""

    def _launch(work: SolveSteps) -> None:
        launch(runtime_for(work))

    yield _launch
    shutdown()


@pytest.fixture
def network() -> NetworkRef:
    """No warehouse backs this reference: the member depends on the contracts alone,
    and nothing here reads the version it names."""
    return NetworkRef(project="acme", name="example-1", version_id=VersionId("v1"))
