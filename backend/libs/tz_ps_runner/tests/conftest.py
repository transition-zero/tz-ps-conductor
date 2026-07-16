"""Shared fixtures for the runner suite."""

from __future__ import annotations

import pytest
from tz_ps_runner import (
    InMemoryJobStore,
    InMemoryResultStore,
    configure,
    reset_registry,
)


@pytest.fixture(autouse=True)
def reset_runner() -> None:
    """Give each test fresh ambient stores and an empty solver registry.

    Both are module globals; without this, jobs and registered/discovered
    solvers from one test leak into the next. Late binding means solvers
    registered at import time pick up the fresh stores automatically.
    """
    configure(job_store=InMemoryJobStore(), result_store=InMemoryResultStore())
    reset_registry()
