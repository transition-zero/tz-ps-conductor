from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from tz_ps_datawarehouse import InMemoryJobStore, InMemoryResultStore
from tz_ps_runner import Runner


@pytest.fixture
def make_runner() -> Callable[..., Runner]:
    def _make(**overrides: Any) -> Runner:
        stores: dict[str, Any] = {
            "job_store": InMemoryJobStore(),
            "result_store": InMemoryResultStore(),
        }
        return Runner(**{**stores, **overrides})

    return _make
