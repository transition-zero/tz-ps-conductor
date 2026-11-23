from __future__ import annotations

from collections.abc import Iterator

import pytest

from tz_ps_conductor.dependencies import clear_dependencies
from tz_ps_conductor.logging_config import clear_logging_handlers
from tz_ps_conductor.seed import SEED_ENV_VAR


@pytest.fixture(autouse=True)
def _release_the_ambient_dependencies() -> Iterator[None]:
    """`/api/projects` opens the process warehouse under this test's home, and configures
    logging as it does, neither of which the next test must inherit."""
    yield
    clear_dependencies()
    clear_logging_handlers()


@pytest.fixture(autouse=True)
def no_demo_data_is_seeded(monkeypatch: pytest.MonkeyPatch) -> None:
    """A test that starts the app would otherwise get the demo project. The seed tests
    call the seed themselves, which the variable does not stop."""
    monkeypatch.setenv(SEED_ENV_VAR, "0")
