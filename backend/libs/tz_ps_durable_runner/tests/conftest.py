"""Shared fixtures and doubles for the durable-runner suite.

The doubles are handed out as classes by fixtures rather than imported: every
`tests/` dir in the workspace resolves to the bare module `tests`, so importing
across them picks up the app's conftest instead of this one.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Iterator, Mapping
from pathlib import Path

import pytest
from tz_ps_durable_runner import SolveWork, launch, shutdown
from tz_ps_models import JobId, NetworkModel

_TIMEOUT_SECONDS = 30.0


class RecordingWork:
    """A SolveWork that records what the workflow handed it."""

    def __init__(self) -> None:
        self.calls: list[tuple[JobId, NetworkModel, Mapping[str, object]]] = []
        self.called = threading.Event()

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self.calls.append((job_id, model, params))
        self.called.set()


class BlockingWork:
    """A SolveWork that parks inside the workflow until the test releases it."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()

    def run(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        self.started.set()
        self.release.wait(timeout=_TIMEOUT_SECONDS)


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


@pytest.fixture
def launch_durable(workflows_url: str) -> Iterator[Callable[[SolveWork], None]]:
    """Launch DBOS against a throwaway state dir, and always tear it down —
    it is a process-wide singleton, so a leak would break the next test."""

    def _launch(work: SolveWork) -> None:
        launch(workflows_url, work)

    yield _launch
    shutdown()


@pytest.fixture
def network() -> NetworkModel:
    """A model with no framework package behind it — this member depends only on
    the contracts, so `framework_name` is just a normalised string here."""
    return NetworkModel(name="example-1", framework_name="test-framework")
