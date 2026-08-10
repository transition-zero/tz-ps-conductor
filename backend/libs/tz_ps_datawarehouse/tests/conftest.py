from __future__ import annotations

import pytest
from tz_ps_datawarehouse import DurableJobStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore


@pytest.fixture(params=[SqliteJobStore])
def job_store(request: pytest.FixtureRequest, database_url: str) -> DurableJobStore:
    """A new backend joins the contract suite by joining `params`."""
    store: DurableJobStore = request.param(database_url)
    return store
