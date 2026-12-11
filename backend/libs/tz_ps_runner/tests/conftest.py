"""Exposed as fixtures rather than an importable module because every ``tests/``
directory in the workspace resolves to the bare module ``tests``, so importing
across them picks up a different package's conftest.
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    DuckdbLimits,
    NetworkWarehouse,
    ProjectWarehouse,
    RunRequest,
    RunStore,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter
from tz_ps_models import (
    NetworkModel,
    NetworkRef,
    NewVersionTarget,
    Outcome,
    ProjectModel,
    RecordResult,
    RunInput,
    RunMeasurements,
    RunTarget,
    StoredVersionInput,
    VersionId,
)
from tz_ps_ports import Executor, ObjectStore
from tz_ps_runner import HandoverSpace, Runner, start_solves_in_this_process
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore


@pytest.fixture(autouse=True)
def _start_solves_for_each_test() -> None:
    """These tests call the worker or solver directly, even after another test stops the runtime."""
    start_solves_in_this_process()


class NullExecutor:
    """These suites drive ``runner.worker`` directly, so nothing needs dispatching."""

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        return None


class UnreachableRunStore(SqliteRunStore):
    def record_outcome(
        self,
        job_id: str,
        outcome: Outcome,
        *,
        output_version_id: VersionId | None = None,
        measurements: RunMeasurements | None = None,
    ) -> RecordResult:
        raise RuntimeError("store unreachable")


@pytest.fixture
def unreachable_run_store(database_url: str) -> UnreachableRunStore:
    return UnreachableRunStore(database_url)


@pytest.fixture
def stored_network(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkRef:
    projects.create(ProjectModel(name="acme"))
    version = networks.add(
        NetworkModel(project_name="acme", name="baseline", framework_name="faux"),
        "create network",
    )
    return NetworkRef(project="acme", name="baseline", version_id=version.version_id)


@pytest.fixture
def run_id(run_store: RunStore, stored_network: NetworkRef) -> str:
    """A real run: recording a success stamps the run it belongs to as finished."""
    request = RunRequest(
        method="optimize",
        input=StoredVersionInput(network=stored_network),
        target=NewVersionTarget(),
    )
    return run_store.submit(request).run_id


@pytest.fixture
def runner_executor() -> Executor:
    return NullExecutor()


@pytest.fixture
def handover_store() -> ObjectStore:
    return InMemoryObjectStore()


@pytest.fixture
def handover_writer(tmp_path: Path) -> SolvedNetworkWriter:
    return SolvedNetworkWriter(DuckdbLimits.build_default(tmp_path))


@pytest.fixture
def runner(
    run_store: RunStore,
    runner_executor: Executor,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    handover_store: ObjectStore,
    handover_writer: SolvedNetworkWriter,
) -> Runner:
    return Runner(
        run_store=run_store,
        networks=networks,
        projects=projects,
        executor=runner_executor,
        handover=HandoverSpace(handover_store, handover_writer),
    )
