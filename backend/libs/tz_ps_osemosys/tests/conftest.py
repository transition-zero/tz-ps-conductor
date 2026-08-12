"""Isolation for this member's suite.

``Framework.register`` writes to a module-level registry shared by the whole
process, so a test that registers OSeMOSYS leaks it into every test that runs
afterwards, making the suite's result depend on collection order.
"""

from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def isolate_framework_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
