"""Shared pytest fixtures.

Fixtures defined here are available to every test in the suite without importing.
Add module-scoped `conftest.py` files in subdirectories for narrower fixtures.
"""

import json
from collections.abc import Callable, Generator
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore

from tz_ps_composer import logging_config
from tz_ps_composer.dependencies import ENV_VAR, reset_dependencies


@pytest.fixture
def job_store(tmp_path: Path) -> SqliteJobStore:
    return SqliteJobStore(f"sqlite:///{tmp_path / 'jobs.sqlite'}")


@pytest.fixture
def write_config() -> Callable[[Path, dict[str, object]], Path]:
    def _write(directory: Path, sections: dict[str, object]) -> Path:
        config_file = directory / "config.json"
        config_file.write_text(json.dumps(sections), encoding="utf-8")
        return config_file

    return _write


@pytest.fixture(autouse=True)
def isolated_home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Point `~` at a scratch directory for every test.

    Config defaults resolve through expanduser, so a test that writes its own
    config without a `storage` section would otherwise read and write the
    developer's real ~/tz_ps_composer.
    """
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))  # the Windows leg of the CI matrix
    return home


@pytest.fixture(autouse=True)
def isolated_dependencies(isolated_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The env var must be cleared, not just left to a test's own value: a developer
    running the suite locally may have it set for a real deployment."""
    monkeypatch.delenv(ENV_VAR, raising=False)
    reset_dependencies()


@pytest.fixture(autouse=True)
def reset_warehouse_logging() -> Generator[None, None, None]:
    """Fresh logging_config state and "tz_ps_datawarehouse" handlers per test."""
    logging_config.reset_for_tests()
    yield
    logging_config.reset_for_tests()


def _make_registry_row(**overrides: str) -> dict[str, str]:
    """A raw registry attribute row with sensible, overridable defaults."""
    row = {
        "attribute": "p_nom",
        "type": "float",
        "unit": "MW",
        "default": "0",
        "description": "Nominal power.",
        "status": "Input (optional)",
    }
    row.update(overrides)
    return row


@pytest.fixture
def registry_row() -> Callable[..., dict[str, str]]:
    """Factory for raw registry attribute rows, defined locally in this conftest."""
    return _make_registry_row
