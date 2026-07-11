"""Shared pytest fixtures.

Fixtures defined here are available to every test in the suite without importing.
Add module-scoped `conftest.py` files in subdirectories for narrower fixtures.
"""

from collections.abc import Callable

import pytest
from tz_ps_pypsa.registry.testing import make_registry_row


@pytest.fixture
def example_fixture() -> str:
    """A placeholder fixture demonstrating the canonical location for fixtures."""
    return "hello"


@pytest.fixture
def registry_row() -> Callable[..., dict[str, str]]:
    """Factory for raw registry attribute rows (shared: tz_ps_pypsa.registry.testing)."""
    return make_registry_row
