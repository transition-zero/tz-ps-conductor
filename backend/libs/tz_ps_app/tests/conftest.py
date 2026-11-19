from __future__ import annotations

from collections.abc import Iterator

import pytest

from tz_ps_conductor.dependencies import clear_dependencies
from tz_ps_conductor.logging_config import clear_logging_handlers


@pytest.fixture(autouse=True)
def _release_the_ambient_dependencies() -> Iterator[None]:
    """`/api/projects` opens the process warehouse under this test's home, and configures
    logging as it does, neither of which the next test must inherit."""
    yield
    clear_dependencies()
    clear_logging_handlers()
