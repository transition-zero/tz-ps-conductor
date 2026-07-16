"""Shared pytest fixtures.

Fixtures defined here are available to every test in the suite without importing.
Add module-scoped `conftest.py` files in subdirectories for narrower fixtures.
"""

from collections.abc import Callable

import pytest
from tz_ps_runner import (
    InMemoryJobStore,
    InMemoryResultStore,
    configure,
    reset_registry,
)


@pytest.fixture(autouse=True)
def reset_runner() -> None:
    """Fresh ambient stores and an empty solver registry per test.

    The runner's stores and registry are module globals; resetting keeps solve()
    jobs and discovered solvers from one test leaking into the next.
    """
    configure(job_store=InMemoryJobStore(), result_store=InMemoryResultStore())
    reset_registry()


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
