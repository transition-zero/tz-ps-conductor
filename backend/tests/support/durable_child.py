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
from collections.abc import Mapping
from pathlib import Path

from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.adapters.outbound.duckdb_result_warehouse import (
    DuckDbResultWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_durable_runner import DbosExecutor, DurableConfig, DurableRuntime, launch, workflows_url
from tz_ps_models import NetworkModel, RunResult
from tz_ps_runner import Runner, SolverRegistry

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

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> RunResult:
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write("child\n")
        (self._state_dir / SENTINEL).write_text("solving")
        time.sleep(_BLOCK_SECONDS)
        return RunResult(framework_name=model.framework_name)


def main(state_dir: Path) -> None:
    solvers = SolverRegistry()
    solvers.register(BlockingSolver(state_dir))
    storage = StorageConfig(root_path=str(state_dir))
    jobs = SqliteJobStore(storage.jobs_url())
    config = DurableConfig()
    runner = Runner(
        run_store=SqliteRunStore(storage.jobs_url()),
        job_store=jobs,
        result_warehouse=DuckDbResultWarehouse(storage.results_path()),
        solvers=solvers,
        executor=DbosExecutor(jobs, config.retry_policy()),
    )
    launch(
        DurableRuntime(
            system_database_url=workflows_url(storage),
            work=runner.worker,
            completion=runner,
            config=config,
        )
    )

    run_id = runner.solve(NetworkModel(name="crash-me", framework_name=FRAMEWORK), {})
    (state_dir / RUN_ID).write_text(run_id)
    time.sleep(_BLOCK_SECONDS)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
