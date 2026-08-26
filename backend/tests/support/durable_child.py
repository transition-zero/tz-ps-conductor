"""Child process for the crash-recovery test: submit a solve, then block inside it
so the parent can kill this process mid-flight.

Run: python durable_child.py <state_dir>

Composed by hand rather than through build_runner() so the test solver is
registered before launch() — DBOS starts recovering as soon as it launches, and a
solver registered afterwards could lose that race.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_durable_runner import DbosExecutor, DurableConfig, DurableRuntime, launch, workflows_url
from tz_ps_models import NetworkModel, NetworkRef, RunResult
from tz_ps_ports import SolveRequest
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry

from tz_ps_composer.dependencies import get_warehouse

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

    def solve(self, request: SolveRequest) -> RunResult:
        model = request.model
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write("child\n")
        (self._state_dir / SENTINEL).write_text("solving")
        time.sleep(_BLOCK_SECONDS)
        return RunResult(framework_name=model.framework_name)


def _stored() -> NetworkRef:
    """The child solves a stored network, because a run names the version it reads."""
    from tz_ps_composer.project import Project

    warehouse = get_warehouse()
    if not warehouse.projects.exists("acme"):
        Project.using(warehouse).create("acme")
    network = NetworkModel(project_name="acme", name="crash-me", framework_name=FRAMEWORK)
    version = warehouse.projects.add_network(network, title="create network")
    return NetworkRef(project="acme", name="crash-me", version_id=version.version_id)


def main(state_dir: Path) -> None:
    solvers = SolverRegistry()
    solvers.register(BlockingSolver(state_dir))
    storage = StorageConfig(root_path=str(state_dir))
    runs = SqliteRunStore(storage.jobs_url())
    config = DurableConfig()
    runner = Runner(
        run_store=runs,
        networks=get_warehouse().networks,
        solvers=solvers,
        executor=DbosExecutor(runs, config.retry_policy(), config.storage_retry_policy()),
        handover=HandoverSpace(storage.handover_path(), storage.duckdb_limits()),
    )
    launch(
        DurableRuntime(
            system_database_url=workflows_url(storage),
            work=runner.worker,
            completion=runner,
            config=config,
        )
    )

    reference = _stored()
    run_id = runner.solve(reference, {})
    (state_dir / RUN_ID).write_text(run_id)
    time.sleep(_BLOCK_SECONDS)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
