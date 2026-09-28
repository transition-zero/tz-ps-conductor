from __future__ import annotations

from collections.abc import Iterator

import pytest

from tz_ps_composer.dependencies import clear_dependencies


@pytest.fixture(autouse=True)
def _release_the_ambient_dependencies() -> Iterator[None]:
    """`/api/projects` opens the process warehouse under this test's home, which the next
    test must not inherit."""
    yield
    clear_dependencies()
