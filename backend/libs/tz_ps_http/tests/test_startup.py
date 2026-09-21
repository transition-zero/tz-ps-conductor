from __future__ import annotations

import json
from collections.abc import Generator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from tz_ps_http.app import create_app

from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies


@pytest.fixture(autouse=True)
def unbuilt_dependencies() -> Generator[None, None, None]:
    """These tests build the real ones, which are process-global."""
    clear_dependencies()
    yield
    clear_dependencies()


def test_startup_builds_the_run_store(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _store_state_under(monkeypatch, tmp_path / "data")

    with TestClient(create_app()):
        pass

    assert (tmp_path / "data" / "state" / "jobs.sqlite").is_file()


def test_a_storage_root_that_cannot_be_opened_stops_the_app_starting(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    blocked = tmp_path / "a-file-not-a-directory"
    blocked.write_text("", encoding="utf-8")
    _store_state_under(monkeypatch, blocked)

    with pytest.raises(OSError), TestClient(create_app()):
        pass


def _store_state_under(monkeypatch: pytest.MonkeyPatch, root: Path) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(root)}}))
    clear_dependencies()
