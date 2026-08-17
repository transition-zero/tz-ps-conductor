"""Exposed as fixtures rather than an importable module because every ``tests/``
directory in the workspace resolves to the bare module ``tests``, so importing
across them picks up a different package's conftest.
"""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from tz_ps_datawarehouse import InMemoryResultWarehouse, JobStore, RunRequest, RunStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_models import JobId, NetworkModel, Outcome, RecordResult, RunId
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
def unreachable_job_store(database_url: str) -> UnreachableJobStore:
    return UnreachableJobStore(database_url)


@pytest.fixture
def run_id(run_store: RunStore) -> RunId:
    """A real run: recording a success stamps the run it belongs to as finished."""
    return run_store.create(RunRequest()).run_id


@pytest.fixture
def runner_executor() -> Executor:
    return NullExecutor()


@pytest.fixture
def runner(run_store: RunStore, job_store: JobStore, runner_executor: Executor) -> Runner:
    return Runner(
        run_store=run_store,
        job_store=job_store,
        result_warehouse=InMemoryResultWarehouse(),
        executor=runner_executor,
    )
