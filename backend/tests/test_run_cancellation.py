"""Each solve process here is the stand-in, which runs until it is stopped."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import tz_ps_datawarehouse as datawarehouse
from tz_ps_datawarehouse import StorageConfig, build_solved_network_writer
from tz_ps_models import (
    RunInput,
    RunTarget,
)
from tz_ps_runner import HandoverSpace, JobStatus, Runner
from tz_ps_testing.warehouses import build_warehouse_dependencies

from tests.support.cancel_child import RUN_ID, STATUS
from tests.support.solve_process_stand_in import HEARTBEATS
from tests.support.waits import TIMEOUT_SECONDS, stops_growing, wait_until
from tz_ps_conductor.dependencies import ENV_VAR, build_object_store

_BACKEND = Path(__file__).parent.parent
_CHILD = "tests.support.cancel_child"


class _NoExecutor:
    def submit_solve(self, job_id: str, input: RunInput, target: RunTarget, params: object) -> None:
        raise AssertionError("this process submits nothing")

    def discard_solve(self, job_id: str) -> None:
        pass

    def cancel_solve(self, job_id: str) -> None:
        return None


def _build_cancelling_runner(storage: StorageConfig) -> Runner:
    warehouse = datawarehouse.build_warehouse(build_warehouse_dependencies(storage))
    return Runner(
        run_store=datawarehouse.build_run_store(storage),
        networks=warehouse.networks,
        projects=warehouse.projects,
        executor=_NoExecutor(),
        handover=HandoverSpace(build_object_store(storage), build_solved_network_writer(storage)),
    )


def test_a_cancel_from_one_process_stops_a_solve_another_process_started(
    tmp_path: Path,
) -> None:
    # Arrange
    storage = StorageConfig(root_path=str(tmp_path))
    environment = {**os.environ, ENV_VAR: json.dumps({"storage": {"root_path": str(tmp_path)}})}
    child = subprocess.Popen(
        [sys.executable, "-m", _CHILD, str(tmp_path)], cwd=_BACKEND, env=environment
    )
    try:
        wait_until(lambda: (tmp_path / RUN_ID).exists() or child.poll() is not None)
        assert child.poll() is None, f"the child exited with {child.returncode} before solving"
        run_id = (tmp_path / RUN_ID).read_text()
        heartbeat = tmp_path / HEARTBEATS / run_id
        wait_until(lambda: heartbeat.exists() or child.poll() is not None)
        assert child.poll() is None, f"the child exited with {child.returncode} mid-solve"

        # Act
        _build_cancelling_runner(storage).cancel(run_id)

        # Assert
        wait_until(lambda: stops_growing(heartbeat))
        assert child.wait(timeout=TIMEOUT_SECONDS) == 0
        assert (tmp_path / STATUS).read_text() == JobStatus.CANCELLED.value
    finally:
        child.kill()
