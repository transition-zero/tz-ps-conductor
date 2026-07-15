"""Shared fixtures for the runner suite."""

from __future__ import annotations

import pytest
from tz_ps_runner import InMemoryJobStore, InMemoryResultStore, configure


@pytest.fixture(autouse=True)
def reset_ambient_stores() -> None:
    """Give each test a fresh ambient job/result store.

    The ambient stores are module globals; without this, jobs from one test
    leak into the next. Late binding means backends registered at import time
    pick up the fresh stores automatically.
    """
    configure(job_store=InMemoryJobStore(), result_store=InMemoryResultStore())
