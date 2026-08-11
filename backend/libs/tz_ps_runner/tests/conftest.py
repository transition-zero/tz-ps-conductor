"""Exposed as fixtures rather than an importable module because every ``tests/``
directory in the workspace resolves to the bare module ``tests``, so importing
across them picks up a different package's conftest.
"""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse import InMemoryResultStore, JobStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_models import JobId, Outcome, RecordResult
from tz_ps_runner import Runner


class UnreachableJobStore(SqliteJobStore):
    def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        raise RuntimeError("store unreachable")


@pytest.fixture
def unreachable_job_store(database_url: str) -> UnreachableJobStore:
    return UnreachableJobStore(database_url)


@pytest.fixture
def runner(job_store: JobStore) -> Runner:
    return Runner(job_store=job_store, result_store=InMemoryResultStore())
