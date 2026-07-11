"""Local pytest fixtures for the tz_ps_pypsa member suite.

Kept here (not in the composer app's `tests/conftest.py`) so the member runs in
isolation via `uv run --directory libs/tz_ps_pypsa pytest`. The `registry_row`
factory itself is shared — `tz_ps_pypsa.registry.testing.make_registry_row` is
the single definition, imported by both this suite and the backend suite.
"""

from collections.abc import Callable

import pytest
from tz_ps_pypsa.registry.testing import make_registry_row


@pytest.fixture
def registry_row() -> Callable[..., dict[str, str]]:
    """Factory for raw registry attribute rows (shared: tz_ps_pypsa.registry.testing)."""
    return make_registry_row
