"""Child process for the crash-recovery test: submit a solve, then block inside it
so the parent can kill this process mid-flight.

Run: python durable_child.py <state_dir>

Composed by hand rather than through build_runner() so the test solver is
registered before start_durable_runtime() — DBOS starts recovering as soon as it launches, and a
solver registered afterwards could lose that race.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

from tz_ps_datawarehouse import (
    RunRequest,
    StorageConfig,
    build_heartbeat_store,
    build_solved_network_writer,
    build_workflow_run_store,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_durable_runner import (
    DbosExecutor,
    DurableConfig,
    DurableRuntime,
    build_workflows_url,
    start_durable_runtime,
)
from tz_ps_models import NetworkModel, NetworkRef, NewVersionTarget, StoredVersionInput
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry
from tz_ps_testing.solved_handover import write_solved_handover

from tz_ps_conductor.dependencies import (
    build_object_store,
    get_evaluation_lock,
    get_series_staging_space,
    get_warehouse,
)

FRAMEWORK = "crash-test"
SENTINEL = "solving.sentinel"
RUN_ID = "run_id.txt"
ATTEMPTS = "attempts.log"
_BLOCK_SECONDS = 600


class BlockingSolver:
    framework = FRAMEWORK

    def __init__(self, state_dir: Path) -> None:
        self._state_dir = state_dir

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write("child\n")
        (self._state_dir / SENTINEL).write_text("solving")
        time.sleep(_BLOCK_SECONDS)
        return write_solved_handover(request.output_handover)


def _stored() -> NetworkRef:
    from tz_ps_conductor.project import Project

    warehouse = get_warehouse()
    if not warehouse.projects.exists("acme"):
        Project.build_factory(warehouse, get_series_staging_space(), get_evaluation_lock()).create(
            "acme"
        )
    network = NetworkModel(project_name="acme", name="crash-me", framework_name=FRAMEWORK)
    version = warehouse.networks.add(network, "create network")
    return NetworkRef(project="acme", name="crash-me", version_id=version.version_id)


def main(state_dir: Path) -> None:
    storage = StorageConfig(root_path=str(state_dir))
    store = build_object_store(storage)
    solvers = SolverRegistry(SolverDependencies(store))
    solvers.add_solver(BlockingSolver(state_dir))
    runs = SqliteRunStore(storage.jobs_url)
    config = DurableConfig()
    runner = Runner(
        run_store=runs,
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        solvers=solvers,
        executor=DbosExecutor(runs, config.retry_policy, config.storage_retry_policy),
        handover=HandoverSpace(store, build_solved_network_writer(storage)),
    )
    start_durable_runtime(
        DurableRuntime(
            system_database_url=build_workflows_url(storage),
            heartbeats=build_heartbeat_store(storage),
            workflow_run_store=build_workflow_run_store(storage),
            work=runner.worker,
            config=config,
        )
    )

    reference = _stored()
    run_id = runner.solve(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(network=reference),
            target=NewVersionTarget(),
        )
    )
    (state_dir / RUN_ID).write_text(run_id)
    time.sleep(_BLOCK_SECONDS)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
