"""Shared pytest fixtures.

Fixtures defined here are available to every test in the suite without importing.
Add module-scoped `conftest.py` files in subdirectories for narrower fixtures.
"""

from collections.abc import Callable

import pytest


@pytest.fixture
def example_fixture() -> str:
    """A placeholder fixture demonstrating the canonical location for fixtures."""
    return "hello"


@pytest.fixture
def registry_row() -> Callable[..., dict[str, str]]:
    """Factory for raw registry attribute rows, with sensible overridable defaults."""

    def _row(**overrides: str) -> dict[str, str]:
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

    return _row
