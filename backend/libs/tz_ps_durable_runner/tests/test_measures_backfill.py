"""The measures backfill as a durable workflow: one step per network, so a restart resumes
it without working out a finished network again."""

from __future__ import annotations

import importlib.util
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from dbos import DBOS
from tz_ps_durable_runner import (
    DurableConfig,
    start_durable_runtime,
    stop_durable_runtime,
    submit_measures_backfill,
)
from tz_ps_durable_runner.runtime import write_missing_measures_durably
from tz_ps_ports import MeasuresWritten

_TIMEOUT_SECONDS = 30.0
_CHILD = Path(__file__).parent / "support" / "measures_child.py"

# The doubles come from conftest as classes: a test module cannot import them by
# name (see the conftest docstring), so their type is not nameable here.
WorkFactory = Any
RuntimeFactory = Any


def _load_child() -> ModuleType:
    """By path: every ``tests`` folder in the workspace is the bare module ``tests``."""
    spec = importlib.util.spec_from_file_location("measures_child", _CHILD)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


child = _load_child()


class RecordingMeasures:
    def __init__(self, networks: list[tuple[str, str]], attempts: Path | None = None) -> None:
        self._networks = networks
        self._attempts = attempts
        self.listed = 0
        self.written: list[str] = []

    def list_networks_missing_measures(self) -> list[tuple[str, str]]:
        self.listed += 1
        return list(self._networks)

    def write_missing_measures(self, project: str, name: str) -> MeasuresWritten:
        self.written.append(name)
        if self._attempts is not None:
            with self._attempts.open("a") as log:
                log.write(f"recovered {name}\n")
        return MeasuresWritten(project, name, ("supply",))


class BlockingMeasures(RecordingMeasures):
    def __init__(self, networks: list[tuple[str, str]]) -> None:
        super().__init__(networks)
        self.started = threading.Event()
        self.release = threading.Event()

    def write_missing_measures(self, project: str, name: str) -> MeasuresWritten:
        self.started.set()
        self.release.wait(timeout=_TIMEOUT_SECONDS)
        return super().write_missing_measures(project, name)


@pytest.fixture
def start_backfill(
    runtime_for: RuntimeFactory, recording_work: WorkFactory
) -> Iterator[Callable[[RecordingMeasures], None]]:
    def _start(measures: RecordingMeasures) -> None:
        start_durable_runtime(runtime_for(recording_work(), measures=measures))

    yield _start
    stop_durable_runtime()


def _wait_for(workflow_id: str) -> list[MeasuresWritten]:
    result: list[MeasuresWritten] = DBOS.retrieve_workflow(workflow_id).get_result()
    return result


def test_the_backfill_writes_each_network_it_lists_once(
    start_backfill: Callable[[RecordingMeasures], None],
) -> None:
    # Arrange
    measures = RecordingMeasures([("demo", "island"), ("demo", "mainland")])
    start_backfill(measures)

    # Act
    written = _wait_for(submit_measures_backfill())

    # Assert
    assert measures.written == ["island", "mainland"]
    assert [result.name for result in written] == ["island", "mainland"]


def test_a_submission_joins_a_backfill_still_waiting_in_the_queue(
    start_backfill: Callable[[RecordingMeasures], None],
) -> None:
    # Arrange
    measures = BlockingMeasures([("demo", "island")])
    start_backfill(measures)
    running = submit_measures_backfill()
    assert measures.started.wait(timeout=_TIMEOUT_SECONDS)

    # Act
    waiting = submit_measures_backfill()
    joined = submit_measures_backfill()

    # Assert
    measures.release.set()
    _wait_for(joined)
    assert waiting != running
    assert joined == waiting


def _kill_child_inside_the_second_run(state_dir: Path) -> None:
    process = subprocess.Popen([sys.executable, str(_CHILD), str(state_dir)])
    try:
        deadline = time.monotonic() + _TIMEOUT_SECONDS
        while not (state_dir / child.SENTINEL).exists():
            if time.monotonic() > deadline:
                raise AssertionError("the child never reached the second run")
            time.sleep(0.02)
    finally:
        # kill(), not terminate(): nothing may be flushed or checkpointed on the way out.
        process.kill()
    process.wait(timeout=_TIMEOUT_SECONDS)


@pytest.mark.slow
def test_a_restart_resumes_the_backfill_without_repeating_a_finished_network(
    tmp_path: Path, runtime_for: RuntimeFactory, recording_work: WorkFactory
) -> None:
    # Arrange
    _kill_child_inside_the_second_run(tmp_path)
    attempts = tmp_path / child.ATTEMPTS
    measures = RecordingMeasures(child.NETWORKS, attempts)

    # Act
    start_durable_runtime(
        runtime_for(
            recording_work(),
            url=child.build_workflows_url(tmp_path),
            config=DurableConfig(heartbeat_seconds=0.05, takeover_seconds=1.0),
            measures=measures,
        )
    )
    try:
        (recovered,) = DBOS.list_workflows(name=write_missing_measures_durably.__qualname__)
        written = _wait_for(recovered.workflow_id)
    finally:
        stop_durable_runtime()

    # Assert
    assert attempts.read_text().splitlines() == [
        "listed",
        "child island",
        "child mainland",
        "recovered mainland",
        "recovered reef",
    ]
    assert [(result.project, result.name) for result in written] == child.NETWORKS
    assert measures.listed == 0
