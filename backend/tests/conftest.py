"""Shared pytest fixtures.

Fixtures defined here are available to every test in the suite without importing.
Add module-scoped `conftest.py` files in subdirectories for narrower fixtures.
"""

import json
from collections.abc import Callable, Generator
from pathlib import Path

import pytest

from tz_ps_composer import logging_config
from tz_ps_composer.dependencies import ENV_VAR, reset_dependencies


@pytest.fixture
def write_config() -> Callable[[Path, dict[str, object]], Path]:
    def _write(directory: Path, sections: dict[str, object]) -> Path:
        config_file = directory / "config.json"
        config_file.write_text(json.dumps(sections), encoding="utf-8")
        return config_file

    return _write


@pytest.fixture(autouse=True)
def isolated_dependencies(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """One fixture, not two: the config is read once, so the reset must follow the env
    var rather than race it across two autouse fixtures."""
    root = tmp_path / "warehouse"
    config_file = tmp_path / "config.json"
    config_file.write_text(json.dumps({"warehouse": {"root_path": str(root)}}), encoding="utf-8")
    monkeypatch.setenv(ENV_VAR, str(config_file))
    reset_dependencies()
    return root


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
