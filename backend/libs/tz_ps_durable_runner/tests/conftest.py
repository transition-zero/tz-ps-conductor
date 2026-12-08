"""The doubles are handed out as classes by fixtures rather than imported: every
`tests/` dir in the workspace resolves to the bare module `tests`, so importing
across them picks up the app's conftest instead of this one.
"""

from __future__ import annotations

import contextlib
import logging
import os
import tempfile
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import override

import pytest
from dbos import DBOS
from tz_ps_datawarehouse.adapters.outbound.sqlite.heartbeat_store import (
    SqliteExecutorHeartbeatStore,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_durable_runner import (
    DurableConfig,
    DurableRuntime,
    ExecutorMark,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_models import NetworkRef, Outcome, StoredVersionInput, VersionId
from tz_ps_ports import (
    FiguresSteps,
    ImportSteps,
    MeasuresSteps,
    Published,
    ScheduledJobs,
    SolveAttempt,
    SolveSteps,
    SolveTask,
)

_TIMEOUT_SECONDS = 30.0

RuntimeFactory = Callable[..., DurableRuntime]


def pytest_configure(config: pytest.Config) -> None:
    # SQLAlchemy ends a sqlite url's path at a `?`, so DBOS, which takes a url this suite
    # builds from a temporary path, would open a different file from a direct sqlite3 call.
    root = (
        config.option.basetemp or os.environ.get("PYTEST_DEBUG_TEMPROOT") or tempfile.gettempdir()
    )
    if "?" in str(root):
        raise pytest.UsageError(f"this suite's temporary directory cannot hold a `?`: {root}")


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


class _Collect(logging.Handler):
    def __init__(self) -> None:
        super().__init__(logging.ERROR)
        self.records: list[logging.LogRecord] = []

    @override
    def emit(self, record: logging.LogRecord) -> None:
        self.records.append(record)


@pytest.fixture
def dbos_errors() -> Iterator[list[logging.LogRecord]]:
    dbos_logger = logging.getLogger("dbos")
    handler = _Collect()
    dbos_logger.addHandler(handler)
    yield handler.records
    dbos_logger.removeHandler(handler)


@pytest.fixture
def run_through_dbos() -> Callable[..., None]:
    """Starts the workflow the way a queue does, so DBOS logs how it ended, and returns
    only once DBOS has stopped, which it does after that log."""

    def _run(workflow: Callable[..., None], *args: object) -> None:
        handle = DBOS.start_workflow(workflow, *args)
        with contextlib.suppress(Exception):
            handle.get_result()
        DBOS.destroy(workflow_completion_timeout_sec=int(_TIMEOUT_SECONDS))

    return _run


@pytest.fixture
def recording_work() -> type[RecordingWork]:
    return RecordingWork


@pytest.fixture
def blocking_work() -> type[BlockingWork]:
    return BlockingWork


@pytest.fixture
def workflows_database(tmp_path: Path) -> Path:
    return tmp_path / "dbos.sqlite"


@pytest.fixture
def build_workflows_url(workflows_database: Path) -> str:
    return f"sqlite:///{workflows_database}"


@pytest.fixture
def jobs_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'jobs.sqlite'}"


@pytest.fixture
def runtime_for(build_workflows_url: str, jobs_url: str) -> RuntimeFactory:
    def _runtime(
        work: SolveSteps,
        *,
        url: str | None = None,
        config: DurableConfig | None = None,
        measures: MeasuresSteps | None = None,
        scheduled_jobs: ScheduledJobs | None = None,
        imports: ImportSteps | None = None,
        figures: FiguresSteps | None = None,
        executor_mark: ExecutorMark | None = None,
    ) -> DurableRuntime:
        return DurableRuntime(
            system_database_url=url or build_workflows_url,
            work=work,
            config=config or DurableConfig(),
            heartbeats=SqliteExecutorHeartbeatStore(jobs_url),
            workflow_run_store=SqliteWorkflowRunStore(jobs_url),
            measures=measures,
            scheduled_jobs=scheduled_jobs,
            imports=imports,
            figures=figures,
            executor_mark=executor_mark,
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
