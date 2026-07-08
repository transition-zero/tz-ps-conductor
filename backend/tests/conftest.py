"""Shared pytest fixtures.

Fixtures defined here are available to every test in the suite without importing.
Add module-scoped `conftest.py` files in subdirectories for narrower fixtures.
"""

import pytest


@pytest.fixture
def example_fixture() -> str:
    """A placeholder fixture demonstrating the canonical location for fixtures."""
    return "hello"
