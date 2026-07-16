"""Shared fixtures for the tz_ps_executor_remote suite."""

from __future__ import annotations

import pytest
from tz_ps_runner import (
    InMemoryJobStore,
    InMemoryResultStore,
    configure,
    solver_registry,
)


@pytest.fixture(autouse=True)
def reset_runner() -> None:
    """Fresh ambient stores and an empty solver registry per test."""
    configure(job_store=InMemoryJobStore(), result_store=InMemoryResultStore())
    solver_registry.reset()
