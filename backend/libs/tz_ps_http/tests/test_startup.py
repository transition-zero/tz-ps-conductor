from __future__ import annotations

import importlib
import json
import logging
import subprocess
import sys
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git import (
    GARBAGE_COLLECTION_MARKER,
)
from tz_ps_http.app import build_app

from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies
from tz_ps_conductor.errors import InvalidConfigError, StorageRootInUseError
from tz_ps_conductor.root_lock import RootLock
from tz_ps_conductor.seed import SEED_ENV_VAR


@pytest.fixture(autouse=True)
def unbuilt_dependencies() -> Generator[None]:
    """These tests build the real ones, which are process-global."""
    clear_dependencies()
    yield
    clear_dependencies()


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
            "import sys; from tz_ps_conductor import start_root_lock; "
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


def test_startup_writes_the_demo_project_into_an_empty_storage_root(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The project is named by whichever package announces the demo data, which this one
    may not import, so the check is that one project arrived with networks under it."""
    # Arrange
    _store_state_under(monkeypatch, tmp_path / "data")
    monkeypatch.setenv(SEED_ENV_VAR, "1")

    # Act
    with TestClient(build_app()) as client:
        listed = client.get("/api/projects").json()
        name = listed["items"][0]["name"] if listed["items"] else ""
        networks = client.get(f"/api/projects/{name}/networks").json() if name else {}

    # Assert
    assert listed["total"] == 1, listed
    assert len(networks.get("items", [])) == 2, networks


def test_a_failed_seed_is_logged_and_the_server_still_serves(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    _store_state_under(monkeypatch, tmp_path / "data")
    monkeypatch.setenv(SEED_ENV_VAR, "1")

    def _refuse() -> bool:
        raise OSError("storage is unwritable")

    app_module = sys.modules["tz_ps_http.app"]
    monkeypatch.setattr(app_module, "write_demo_project_at_first_start", _refuse)

    # Act
    with _recording(app_module.logger, caplog), TestClient(build_app()) as client:
        listed = client.get("/api/projects").json()

    # Assert
    assert listed["total"] == 0
    assert "the demo project was not written" in caplog.text


def test_startup_runs_git_gc_on_a_git_storage_root(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "data"
    monkeypatch.setenv(
        ENV_VAR, json.dumps({"storage": {"root_path": str(root), "warehouse_kind": "GIT"}})
    )
    clear_dependencies()
    marker = root / "state" / GARBAGE_COLLECTION_MARKER

    # Act
    with TestClient(build_app()) as client:
        client.get("/api/projects")

    # Assert
    assert marker.exists()


def test_startup_housekeeping_runs_under_the_root_lock_and_before_the_first_writes(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _store_state_under(monkeypatch, tmp_path / "data")
    ran: list[str] = []
    app_module = sys.modules["tz_ps_http.app"]

    def _lock() -> None:
        ran.append("lock")

    def _warehouse() -> None:
        ran.append("warehouse")

    def _housekeep() -> None:
        ran.append("gc")

    def _seed() -> bool:
        ran.append("seed")
        return False

    def _runner() -> None:
        ran.append("runner")

    monkeypatch.setattr(app_module, "start_root_lock", _lock)
    monkeypatch.setattr(app_module, "get_warehouse", _warehouse)
    monkeypatch.setattr(app_module, "run_start_up_housekeeping", _housekeep)
    monkeypatch.setattr(app_module, "write_demo_project_at_first_start", _seed)
    monkeypatch.setattr(app_module, "get_runner", _runner)

    # Act
    with TestClient(build_app()):
        pass

    # Assert
    assert ran == ["lock", "warehouse", "gc", "seed", "runner"]


def test_a_failed_housekeeping_is_logged_and_the_server_still_serves(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    _store_state_under(monkeypatch, tmp_path / "data")

    def _refuse() -> None:
        raise OSError("git gc failed")

    app_module = sys.modules["tz_ps_http.app"]
    monkeypatch.setattr(app_module, "run_start_up_housekeeping", _refuse)

    # Act
    with _recording(app_module.logger, caplog), TestClient(build_app()) as client:
        status = client.get("/api/projects").status_code

    # Assert
    assert status == 200
    assert "start-up housekeeping failed" in caplog.text


@contextmanager
def _recording(logger: logging.Logger, caplog: pytest.LogCaptureFixture) -> Iterator[None]:
    """The warehouse configures logging as it opens, after which the package loggers do not
    propagate, so caplog's own root handler sees nothing."""
    caplog.set_level(logging.ERROR, logger=logger.name)
    logger.addHandler(caplog.handler)
    try:
        yield
    finally:
        logger.removeHandler(caplog.handler)
