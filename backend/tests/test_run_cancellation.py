"""A cancel through the Python API, on the composition root's runner, whose solves run
in processes of their own. Each solve process here is the stand-in, which runs until it
is stopped."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import os
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest
import tz_ps_datawarehouse as datawarehouse
import tz_ps_pypsa
from tz_ps_datawarehouse import StorageConfig
from tz_ps_models import NetworkRef
from tz_ps_runner import HandoverSpace, JobStatus, Runner, SolveProcessSettings, SolveRun

from tests.support.cancel_child import RUN_ID, STATUS
from tests.support.solve_process_stand_in import HEARTBEATS, beat
from tz_ps_composer import dependencies
from tz_ps_composer.dependencies import ENV_VAR, build_object_store, get_config
from tz_ps_composer.network import Network

_SUPPORT = Path(__file__).parent / "support"
_CHILD = _SUPPORT / "cancel_child.py"
_TIMEOUT_SECONDS = 60.0
_QUIET_SECONDS = 1.0


class _NoExecutor:
    """The cancelling process does not run the solve, so it has no work to stop."""

    def submit_solve(self, job_id: str, network: NetworkRef, params: object) -> None:
        raise AssertionError("this process submits nothing")

    def cancel_solve(self, job_id: str) -> None:
        return None


def _wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(0.05)
    raise AssertionError("the condition did not hold in time")


def _stops_growing(path: Path) -> bool:
    before = path.stat().st_size
    time.sleep(_QUIET_SECONDS)
    return path.stat().st_size == before


def _use_the_stand_in(monkeypatch: pytest.MonkeyPatch) -> None:
    real = dependencies.build_solve_process_settings

    def build_stand_in_settings(storage: StorageConfig) -> SolveProcessSettings:
        return dataclasses.replace(real(storage), target=beat)

    monkeypatch.setattr(dependencies, "build_solve_process_settings", build_stand_in_settings)


async def _await(run: SolveRun) -> None:
    await asyncio.wait_for(_await_run(run), _TIMEOUT_SECONDS)


async def _await_run(run: SolveRun) -> None:
    await run


def test_awaiting_a_run_returns_after_it_is_cancelled(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    _use_the_stand_in(monkeypatch)
    network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="cancel-me")
    network.add_component("Bus", "zone_1")
    run = network.solve()
    heartbeat = get_config(StorageConfig).resolved_root_path / HEARTBEATS / run.run_id
    _wait_until(heartbeat.exists)

    # Act
    run.cancel()
    asyncio.run(_await(run))

    # Assert
    assert run.get_status() is JobStatus.CANCELLED
    _wait_until(lambda: _stops_growing(heartbeat))


def _build_cancelling_runner(storage: StorageConfig) -> Runner:
    warehouse = datawarehouse.build_warehouse(storage)
    return Runner(
        run_store=datawarehouse.build_run_store(storage),
        networks=warehouse.networks,
        projects=warehouse.projects,
        executor=_NoExecutor(),
        handover=HandoverSpace(build_object_store(storage)),
    )


def test_a_cancel_from_one_process_stops_a_solve_another_process_started(
    tmp_path: Path,
) -> None:
    # Arrange
    storage = StorageConfig(root_path=str(tmp_path))
    environment = {**os.environ, ENV_VAR: json.dumps({"storage": {"root_path": str(tmp_path)}})}
    child = subprocess.Popen([sys.executable, str(_CHILD), str(tmp_path)], env=environment)
    try:
        _wait_until((tmp_path / RUN_ID).exists)
        run_id = (tmp_path / RUN_ID).read_text()
        heartbeat = tmp_path / HEARTBEATS / run_id
        _wait_until(heartbeat.exists)

        # Act
        _build_cancelling_runner(storage).cancel(run_id)

        # Assert
        _wait_until(lambda: _stops_growing(heartbeat))
        assert child.wait(timeout=_TIMEOUT_SECONDS) == 0
        assert (tmp_path / STATUS).read_text() == JobStatus.CANCELLED.value
    finally:
        child.kill()
