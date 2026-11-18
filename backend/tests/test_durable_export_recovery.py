"""The child is killed outright while its export is mid-step, and a second runtime is then
launched in this process against the same storage root."""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
import tz_ps_solver_pypsa  # noqa: F401  (registers the framework)
from tz_ps_datawarehouse import StorageConfig
from tz_ps_durable_runner import DbosExportExecutor, start_durable_runtime, stop_durable_runtime
from tz_ps_models import ExportOutcome, ExportStatus

from tests.support.durable_export_child import (
    ATTEMPTS,
    EXPORT_ID,
    SENTINEL,
    build_durable_runtime,
)
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import NetworkExports
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    build_network_exports,
    clear_dependencies,
    get_config,
    get_export_store,
    get_object_store,
)

_CHILD = Path(__file__).parent / "support" / "durable_export_child.py"

pytestmark = pytest.mark.slow


class RecordingExportSteps:
    def __init__(self, exports: NetworkExports, state_dir: Path) -> None:
        self._exports = exports
        self._state_dir = state_dir

    def mark_running(self, export_id: str) -> ExportStatus:
        return self._exports.mark_running(export_id)

    def write_export_file(self, export_id: str) -> ExportOutcome | None:
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write("recovered\n")
        return self._exports.write_export_file(export_id)

    def record_outcome(self, export_id: str, outcome: ExportOutcome) -> None:
        self._exports.record_outcome(export_id, outcome)


@pytest.fixture
def storage_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(tmp_path)}}))
    clear_dependencies()
    return tmp_path


@pytest.fixture
def relaunch(storage_root: Path) -> Iterator[Callable[[], NetworkExports]]:
    def _relaunch() -> NetworkExports:
        exports = build_network_exports(DbosExportExecutor(get_export_store()))
        steps = RecordingExportSteps(exports, storage_root)
        start_durable_runtime(build_durable_runtime(get_config(StorageConfig), steps))
        return exports

    yield _relaunch
    stop_durable_runtime()


def _kill_child_mid_export(state_dir: Path) -> str:
    child = subprocess.Popen([sys.executable, str(_CHILD), str(state_dir)])
    sentinel = state_dir / SENTINEL
    try:
        wait_until(
            lambda: sentinel.exists() or child.poll() is not None, "the child to start exporting"
        )
        assert sentinel.exists(), f"the child exited with {child.returncode} before exporting"
    finally:
        # kill(), not terminate(): SIGTERM would let handlers run and buffers flush.
        child.kill()
    child.wait(timeout=TIMEOUT_SECONDS)
    return (state_dir / EXPORT_ID).read_text()


def test_an_export_killed_mid_write_succeeds_after_a_restart(
    storage_root: Path, relaunch: Callable[[], NetworkExports]
) -> None:
    # Arrange
    export_id = _kill_child_mid_export(storage_root)
    assert get_export_store().get(export_id).status is ExportStatus.RUNNING

    # Act
    exports = relaunch()

    # Assert
    wait_until(lambda: exports.get(export_id).outcome is not None, "the export's outcome")
    exported = exports.get(export_id)
    assert exported.status is ExportStatus.SUCCEEDED, exported
    assert exported.outcome is not None and exported.outcome.file_key is not None
    assert get_object_store().exists(exported.outcome.file_key)
    # Two entries means the write step itself ran again, not that a record was re-read.
    assert (storage_root / ATTEMPTS).read_text().splitlines() == ["child", "recovered"]
