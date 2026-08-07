"""Exposed as fixtures rather than an importable module because every ``tests/``
directory in the workspace resolves to the bare module ``tests``, so importing
across them picks up a different package's conftest.
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path

import pytest
from tz_ps_datawarehouse import InMemoryResultStore, JobStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_models import JobId, NetworkModel, Outcome, RecordResult
from tz_ps_ports import Executor
from tz_ps_runner import Runner


class NullExecutor:
    """These suites drive ``runner.worker`` directly, so nothing needs dispatching."""

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        return None


class UnreachableJobStore(SqliteJobStore):
    def record_outcome(self, job_id: JobId, outcome: Outcome) -> RecordResult:
        raise RuntimeError("store unreachable")


@pytest.fixture
def job_store(tmp_path: Path) -> JobStore:
    return SqliteJobStore(_database_url(tmp_path))


@pytest.fixture
def unreachable_job_store(tmp_path: Path) -> UnreachableJobStore:
    return UnreachableJobStore(_database_url(tmp_path))


@pytest.fixture
def runner_executor() -> Executor:
    return NullExecutor()


@pytest.fixture
def runner(job_store: JobStore, runner_executor: Executor) -> Runner:
    return Runner(job_store=job_store, result_store=InMemoryResultStore(), executor=runner_executor)


def _database_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'jobs.sqlite'}"
