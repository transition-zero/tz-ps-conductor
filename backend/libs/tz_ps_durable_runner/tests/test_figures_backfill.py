"""The figures filling job as a durable workflow: one step per network, so a restart
resumes it without reading a finished network again."""

from __future__ import annotations

import threading
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from dbos import DBOS
from tz_ps_durable_runner import (
    start_durable_runtime,
    stop_durable_runtime,
    submit_figures_backfill,
)
from tz_ps_durable_runner.errors import FiguresStepsNotBoundError
from tz_ps_durable_runner.runtime import write_missing_figures_durably
from tz_ps_ports import FiguresWritten

_TIMEOUT_SECONDS = 30.0

# The doubles come from conftest as classes: a test module cannot import them by
# name (see the conftest docstring), so their type is not nameable here.
WorkFactory = Any
RuntimeFactory = Any


class RecordingFigures:
    def __init__(self, networks: list[tuple[str, str]]) -> None:
        self._networks = networks
        self.written: list[tuple[str, str]] = []

    def list_networks_missing_figures(self) -> list[tuple[str, str]]:
        return list(self._networks)

    def write_missing_figures(self, project: str, name: str) -> FiguresWritten:
        self.written.append((project, name))
        return FiguresWritten(project, name, 1)


class BlockingFigures(RecordingFigures):
    def __init__(self, networks: list[tuple[str, str]]) -> None:
        super().__init__(networks)
        self.started = threading.Event()
        self.release = threading.Event()

    def write_missing_figures(self, project: str, name: str) -> FiguresWritten:
        self.started.set()
        self.release.wait(timeout=_TIMEOUT_SECONDS)
        return super().write_missing_figures(project, name)


class FailingFigures(RecordingFigures):
    """The first network's step fails, as a network no read can reach does."""

    def write_missing_figures(self, project: str, name: str) -> FiguresWritten:
        written = super().write_missing_figures(project, name)
        if name == "unreadable":
            return FiguresWritten(project, name, 0, "CorruptRecordError: unreadable")
        return written


@pytest.fixture
def start_backfill(
    runtime_for: RuntimeFactory, recording_work: WorkFactory
) -> Iterator[Callable[[RecordingFigures], None]]:
    def _start(figures: RecordingFigures) -> None:
        start_durable_runtime(runtime_for(recording_work(), figures=figures))

    yield _start
    stop_durable_runtime()


def _wait_for(workflow_id: str) -> list[FiguresWritten]:
    result: list[FiguresWritten] = DBOS.retrieve_workflow(workflow_id).get_result()
    return result


def test_the_backfill_writes_each_network_it_lists_once(
    start_backfill: Callable[[RecordingFigures], None],
) -> None:
    # Arrange
    figures = RecordingFigures([("acme", "baseline"), ("acme", "peak")])
    start_backfill(figures)

    # Act
    written = _wait_for(submit_figures_backfill())

    # Assert
    assert figures.written == [("acme", "baseline"), ("acme", "peak")]
    assert [(held.project, held.name) for held in written] == figures.written


def test_a_network_whose_step_fails_leaves_the_rest_of_the_pass(
    start_backfill: Callable[[RecordingFigures], None],
) -> None:
    """One network no read can reach must not cost the pass the others."""
    # Arrange
    figures = FailingFigures([("acme", "unreadable"), ("acme", "baseline")])
    start_backfill(figures)

    # Act
    written = _wait_for(submit_figures_backfill())

    # Assert
    assert figures.written == [("acme", "unreadable"), ("acme", "baseline")]
    assert [held.failure is None for held in written] == [False, True]


def test_a_submission_joins_a_backfill_still_waiting_in_the_queue(
    start_backfill: Callable[[RecordingFigures], None],
) -> None:
    # Arrange
    figures = BlockingFigures([("acme", "baseline")])
    start_backfill(figures)
    running = submit_figures_backfill()
    assert figures.started.wait(timeout=_TIMEOUT_SECONDS)

    # Act
    waiting = submit_figures_backfill()
    joined = submit_figures_backfill()

    # Assert
    figures.release.set()
    _wait_for(joined)
    assert waiting != running
    assert joined == waiting


def test_a_runtime_with_no_figures_job_refuses_the_workflow(
    runtime_for: RuntimeFactory, recording_work: WorkFactory
) -> None:
    # Arrange
    start_durable_runtime(runtime_for(recording_work()))

    # Act / Assert
    try:
        with pytest.raises(FiguresStepsNotBoundError):
            write_missing_figures_durably()
    finally:
        stop_durable_runtime()
