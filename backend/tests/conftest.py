"""Shared pytest fixtures.

Fixtures defined here are available to every test in the suite without importing.
Add module-scoped `conftest.py` files in subdirectories for narrower fixtures.
"""

from collections.abc import Callable, Generator

import pytest
from tz_ps_runner import runner

from tz_ps_composer import logging_config


@pytest.fixture(autouse=True)
def reset_runner() -> None:
    """Fresh stores, executor, and solver registry per test."""
    runner.reset()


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
