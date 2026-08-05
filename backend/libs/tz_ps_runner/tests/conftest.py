from __future__ import annotations

import pytest
from tz_ps_datawarehouse import InMemoryJobStore, InMemoryResultStore
from tz_ps_runner import Runner


@pytest.fixture
def runner() -> Runner:
    return Runner(job_store=InMemoryJobStore(), result_store=InMemoryResultStore())
