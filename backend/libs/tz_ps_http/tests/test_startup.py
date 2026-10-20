from __future__ import annotations

import importlib
import json
import subprocess
import sys
from collections.abc import Generator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from tz_ps_http.app import build_app

from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies
from tz_ps_composer.errors import InvalidConfigError, StorageRootInUseError
from tz_ps_composer.root_lock import RootLock


@pytest.fixture(autouse=True)
def unbuilt_dependencies() -> Generator[None, None, None]:
    """These tests build the real ones, which are process-global."""
    clear_dependencies()
    yield
    clear_dependencies()


def test_startup_builds_the_run_store(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _store_state_under(monkeypatch, tmp_path / "data")

    with TestClient(build_app()):
        pass

    assert (tmp_path / "data" / "state" / "jobs.sqlite").is_file()


def test_a_storage_root_that_cannot_be_opened_stops_the_app_starting(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    blocked = tmp_path / "a-file-not-a-directory"
    blocked.write_text("", encoding="utf-8")
    _store_state_under(monkeypatch, blocked)

    with pytest.raises(OSError), TestClient(build_app()):
        pass


def test_a_bad_telemetry_config_stops_startup_before_the_warehouse_opens(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    storage_root = tmp_path / "storage"
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps(
            {
                "storage": {"root_path": str(storage_root)},
                "telemetry": {"enabled": True},
            }
        ),
    )
    clear_dependencies()

    with pytest.raises(InvalidConfigError), TestClient(build_app()):
        pass

    assert not storage_root.exists()


def _store_state_under(monkeypatch: pytest.MonkeyPatch, root: Path) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(root)}}))
    clear_dependencies()


def test_a_failed_telemetry_stop_does_not_hide_a_startup_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    blocked = tmp_path / "a-file-not-a-directory"
    blocked.write_text("", encoding="utf-8")
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps(
            {
                "storage": {"root_path": str(blocked)},
                "telemetry": {"enabled": True, "endpoint": "http://localhost:1"},
            }
        ),
    )
    clear_dependencies()

    def _refuse_to_stop() -> None:
        raise RuntimeError("telemetry refuses to stop")

    monkeypatch.setattr(
        importlib.import_module("tz_ps_http.app"), "stop_telemetry", _refuse_to_stop
    )

    with pytest.raises(OSError), TestClient(build_app()):
        pass


def test_a_storage_root_held_by_another_process_stops_the_app_starting(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _store_state_under(monkeypatch, tmp_path / "data")
    holder = subprocess.Popen(
        [
            sys.executable,
            "-c",
            "import sys; from tz_ps_composer import start_root_lock; "
            "start_root_lock(); print('held', flush=True); sys.stdin.read()",
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert holder.stdout is not None
        assert holder.stdout.readline().strip() == "held"

        # Act
        with pytest.raises(StorageRootInUseError), TestClient(build_app()):
            pass
    finally:
        holder.kill()
        holder.wait()


def test_shutdown_releases_the_storage_root_lock(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _store_state_under(monkeypatch, tmp_path / "data")
    with TestClient(build_app()):
        pass

    # Act
    second = RootLock(tmp_path / "data", tmp_path / "data" / "state")

    # Assert
    second.stop()
