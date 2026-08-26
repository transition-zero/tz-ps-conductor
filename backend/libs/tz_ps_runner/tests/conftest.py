"""Exposed as fixtures rather than an importable module because every ``tests/``
directory in the workspace resolves to the bare module ``tests``, so importing
across them picks up a different package's conftest.
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    JsonNetworkWarehouse,
    NetworkWarehouse,
    RunRequest,
    RunStore,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_models import JobId, NetworkModel, Outcome, RecordResult, RunId, VersionId
from tz_ps_ports import Executor
from tz_ps_runner import HandoverSpace, Runner


class NullExecutor:
    """These suites drive ``runner.worker`` directly, so nothing needs dispatching."""

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        return None


class UnreachableRunStore(SqliteRunStore):
    def record_outcome(
        self, job_id: JobId, outcome: Outcome, *, output_version_id: VersionId | None = None
    ) -> RecordResult:
        raise RuntimeError("store unreachable")


@pytest.fixture
def unreachable_run_store(database_url: str) -> UnreachableRunStore:
    return UnreachableRunStore(database_url)


@pytest.fixture
def run_id(run_store: RunStore) -> RunId:
    """A real run: recording a success stamps the run it belongs to as finished."""
    return run_store.submit(RunRequest()).run_id


@pytest.fixture
def runner_executor() -> Executor:
    return NullExecutor()


@pytest.fixture
def networks(tmp_path: Path) -> JsonNetworkWarehouse:
    """A real adapter over a throwaway root: the worker writes a version through it, so
    a stub would have to grow the whole contract to stay honest."""
    return JsonNetworkWarehouse(tmp_path / "warehouse")


@pytest.fixture
def runner(
    run_store: RunStore,
    runner_executor: Executor,
    networks: NetworkWarehouse,
    tmp_path: Path,
) -> Runner:
    return Runner(
        run_store=run_store,
        networks=networks,
        executor=runner_executor,
        handover=HandoverSpace.under(tmp_path / "handover"),
    )
