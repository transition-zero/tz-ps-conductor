from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import DurableJobStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore


@pytest.fixture
def database_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'jobs.sqlite'}"


@pytest.fixture(params=[SqliteJobStore])
def job_store(request: pytest.FixtureRequest, database_url: str) -> DurableJobStore:
    """A new backend joins the contract suite by joining `params`."""
    store: DurableJobStore = request.param(database_url)
    return store
