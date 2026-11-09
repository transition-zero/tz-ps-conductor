"""Child process for the backfill's restart test: a backfill of three runs that finishes
the first and blocks inside the second, so the parent can kill this process there.

Run: python measures_child.py <state_dir>
"""

from __future__ import annotations

import sys
import time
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
    submit_measures_backfill,
)
from tz_ps_ports import MeasuresWritten, Published, SolveAttempt, SolveTask

RUNS = ["run-1", "run-2", "run-3"]
ATTEMPTS = "attempts.log"
SENTINEL = "blocked.sentinel"
WORKFLOWS = "dbos.sqlite"
JOBS = "jobs.sqlite"
_BLOCK_SECONDS = 600


class _NoSolves:
    def solve(self, task: SolveTask) -> SolveAttempt:
        raise AssertionError("no solve runs here")

    def publish(self, job_id: str, attempt: SolveAttempt) -> Published:
        raise AssertionError("no solve runs here")

    def record_outcome(self, job_id: str, published: Published) -> None:
        raise AssertionError("no solve runs here")


class BlockingMeasures:
    def __init__(self, state_dir: Path) -> None:
        self._state_dir = state_dir

    def list_runs_missing_measures(self) -> list[str]:
        self._note("listed")
        return list(RUNS)

    def write_missing_measures(self, run_id: str) -> MeasuresWritten:
        self._note(f"child {run_id}")
        if run_id == RUNS[1]:
            (self._state_dir / SENTINEL).write_text("blocked")
            time.sleep(_BLOCK_SECONDS)
        return MeasuresWritten(run_id, ("supply",))

    def _note(self, line: str) -> None:
        with (self._state_dir / ATTEMPTS).open("a") as log:
            log.write(f"{line}\n")


def build_workflows_url(state_dir: Path) -> str:
    return f"sqlite:///{state_dir / WORKFLOWS}"


def main(state_dir: Path) -> None:
    jobs_url = f"sqlite:///{state_dir / JOBS}"
    start_durable_runtime(
        DurableRuntime(
            system_database_url=build_workflows_url(state_dir),
            work=_NoSolves(),
            config=DurableConfig(),
            heartbeats=SqliteExecutorHeartbeatStore(jobs_url),
            workflow_run_store=SqliteWorkflowRunStore(jobs_url),
            measures=BlockingMeasures(state_dir),
        )
    )
    submit_measures_backfill()
    time.sleep(_BLOCK_SECONDS)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
