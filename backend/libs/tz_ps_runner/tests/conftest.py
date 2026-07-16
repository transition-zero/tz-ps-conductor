"""Shared fixtures for the runner suite."""

from __future__ import annotations

import pytest
from tz_ps_runner import (
    InMemoryJobStore,
    InMemoryResultStore,
    InProcessExecutor,
    configure,
    solver_registry,
)


@pytest.fixture(autouse=True)
def reset_runner() -> None:
    """Give each test fresh ambient stores/executor and an empty solver registry."""
    configure(
        job_store=InMemoryJobStore(),
        result_store=InMemoryResultStore(),
        executor=InProcessExecutor(),
    )
    solver_registry.reset()
