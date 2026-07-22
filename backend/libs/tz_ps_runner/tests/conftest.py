"""Shared fixtures."""

from __future__ import annotations

import pytest
from tz_ps_runner import runner


@pytest.fixture(autouse=True)
def reset_runner() -> None:
    """Fresh stores, executor, and solver registry per test."""
    runner.reset()
