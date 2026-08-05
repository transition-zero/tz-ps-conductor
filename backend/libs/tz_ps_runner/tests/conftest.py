"""The runner names the JobStore port and ships no adapter, so its tests borrow the
datawarehouse's — a dev-only dependency on the ``sqlite`` extra, not a runtime one.

Exposed as fixtures rather than an importable module because every ``tests/``
directory in the workspace resolves to the bare module ``tests``, so importing
across them picks up a different package's conftest.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import InMemoryResultStore, JobStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_models import JobId, Outcome, RecordResult
from tz_ps_runner import Runner


class UnreachableJobStore(SqliteJobStore):
    """A store whose completion write always fails, for the worker's escape path."""

    def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        raise RuntimeError("store unreachable")


@pytest.fixture
def job_store(tmp_path: Path) -> JobStore:
    return SqliteJobStore(_database_url(tmp_path))


@pytest.fixture
def unreachable_job_store(tmp_path: Path) -> UnreachableJobStore:
    return UnreachableJobStore(_database_url(tmp_path))


@pytest.fixture
def runner(job_store: JobStore) -> Runner:
    return Runner(job_store=job_store, result_store=InMemoryResultStore())


def _database_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'jobs.sqlite'}"
