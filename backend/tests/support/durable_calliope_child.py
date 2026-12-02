"""Child process for the Calliope crash-recovery test: submit a solve of a Calliope
network, then block inside the solver so the parent can kill this process while the solve runs.

Run: python durable_calliope_child.py <state_dir>

The blocking solver writes the output handover's keys before it blocks, so the parent can
check the recovered attempt writes to the same place.
"""

from __future__ import annotations

import json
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
from tz_ps_models import NetworkRef, NewVersionTarget, StoredVersionInput
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry

from tz_ps_conductor.dependencies import (
    build_object_store,
    get_evaluation_lock,
    get_series_staging_space,
    get_warehouse,
)

FRAMEWORK = "Calliope"
FIXTURE = (
    Path(__file__).resolve().parents[1] / "fixtures" / "calliope" / "transmission_only_outputs.nc"
)
SENTINEL = "solving.sentinel"
RUN_ID = "run_id.txt"
HANDOVERS = "handovers.log"
_BLOCK_SECONDS = 600


def record_output_handover(state_dir: Path, handover: NetworkHandover) -> None:
    record = handover.as_record()
    with (state_dir / HANDOVERS).open("a") as log:
        log.write(json.dumps([str(record.topology), str(record.series)]) + "\n")


class BlockingSolver:
    framework = FRAMEWORK

    def __init__(self, state_dir: Path) -> None:
        self._state_dir = state_dir

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        record_output_handover(self._state_dir, request.output_handover)
        (self._state_dir / SENTINEL).write_text("solving")
        time.sleep(_BLOCK_SECONDS)
        raise AssertionError("the parent kills this process before the sleep ends")


def _stored() -> NetworkRef:
    from tz_ps_conductor.network import Network
    from tz_ps_conductor.project import Project

    project = Project.build_factory(
        get_warehouse(), get_series_staging_space(), get_evaluation_lock()
    ).create("acme")
    network = Network.load_network_file("calliope", FIXTURE)
    network.name = "crash-me"
    version = project.save_network(network, title="import")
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
            method="plan", input=StoredVersionInput(network=reference), target=NewVersionTarget()
        )
    )
    (state_dir / RUN_ID).write_text(run_id)
    time.sleep(_BLOCK_SECONDS)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
