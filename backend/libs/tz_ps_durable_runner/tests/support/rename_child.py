"""Child process for the rename lock's contention test: a start the parent can kill if it
never gets the lock, so a hang cannot reach the parent's teardown.

Run: python rename_child.py <system_database_url> <state_dir>
"""

from __future__ import annotations

import logging
import sys
from pathlib import Path

from tz_ps_datawarehouse.adapters.outbound.sqlite.heartbeat_store import (
    SqliteExecutorHeartbeatStore,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
    SqliteWorkflowRunStore,
)
from tz_ps_durable_runner import (
    DurableConfig,
    DurableRuntime,
    start_durable_runtime,
    stop_durable_runtime,
)
from tz_ps_ports import Published, SolveAttempt, SolveTask

LOG = "runtime.log"
JOBS = "jobs.sqlite"


class _NoSolves:
    def solve(self, task: SolveTask) -> SolveAttempt:
        raise AssertionError("no solve runs here")

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        raise AssertionError("no solve runs here")

    def record_outcome(self, job_id: str, published: Published) -> None:
        raise AssertionError("no solve runs here")


def main(system_database_url: str, state_dir: Path) -> None:
    runtime_logger = logging.getLogger("tz_ps_durable_runner.runtime")
    runtime_logger.setLevel(logging.INFO)
    runtime_logger.addHandler(logging.FileHandler(state_dir / LOG))
    jobs_url = f"sqlite:///{state_dir / JOBS}"
    start_durable_runtime(
        DurableRuntime(
            system_database_url=system_database_url,
            work=_NoSolves(),
            config=DurableConfig(),
            heartbeats=SqliteExecutorHeartbeatStore(jobs_url),
            workflow_run_store=SqliteWorkflowRunStore(jobs_url),
        )
    )
    stop_durable_runtime()


if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]))
