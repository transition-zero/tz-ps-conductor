"""Each test stops a real `serve` process while a real solve runs, and starts a second one
on the same root with the default take-over limit of 300 seconds. That limit is well past
the time limit of the wait, so the run can only end because the second server took it at
once."""

from __future__ import annotations

import os
import signal
from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore

from tests.acceptance.support.server import ConductorServer, build_server_client, start_server
from tests.support.mcp_calls import read_run_status, start_a_solve
from tests.support.waits import wait_until

pytestmark = pytest.mark.slow

_ENDED = frozenset({"succeeded", "failed", "cancelled"})


def _kill(server: ConductorServer) -> None:
    # SIGKILL where the platform has it; on Windows SIGTERM ends the process as abruptly.
    os.kill(server.pid, getattr(signal, "SIGKILL", signal.SIGTERM))


def _terminate(server: ConductorServer) -> None:
    os.kill(server.pid, signal.SIGTERM)


def _leave_to_the_stop_of_the_harness(server: ConductorServer) -> None:
    """``start_server`` stops the server as the desktop app does, by closing its input."""


def _stop_a_server_during_a_solve(
    storage: dict[str, str], config: dict[str, object], end: Callable[[ConductorServer], None]
) -> str:
    is_ended_by_a_signal = end is not _leave_to_the_stop_of_the_harness
    with (
        start_server(storage, config, is_ended_by_a_signal=is_ended_by_a_signal) as server,
        build_server_client(server.url) as client,
    ):
        run_id = start_a_solve(client)
        wait_until(
            lambda: read_run_status(client, run_id) == "running", "the solve to start running"
        )
        end(server)
    return run_id


def _has_no_outcome(storage: dict[str, str], run_id: str) -> bool:
    jobs_url = StorageConfig(root_path=storage["root_path"]).jobs_url
    return SqliteRunStore(jobs_url).get_latest_job(run_id).outcome is None


@pytest.mark.parametrize(
    "end",
    [
        pytest.param(_kill, id="a kill"),
        pytest.param(
            _terminate,
            id="SIGTERM",
            marks=pytest.mark.skipif(os.name == "nt", reason="Windows has no SIGTERM to handle"),
        ),
        pytest.param(_leave_to_the_stop_of_the_harness, id="the close of its input"),
    ],
)
def test_a_run_ends_at_once_after_a_restart_of_the_server_that_stopped_during_its_solve(
    tmp_path: Path, end: Callable[[ConductorServer], None]
) -> None:
    # Arrange
    storage = {"root_path": str(tmp_path / "root"), "warehouse_kind": WarehouseKind.GIT.value}
    folders = {"import_folder": str(tmp_path / "in"), "export_folder": str(tmp_path / "out")}
    config: dict[str, object] = {"mcp": {"enabled": True, **folders}}
    run_id = _stop_a_server_during_a_solve(storage, config, end)
    assert _has_no_outcome(storage, run_id), "the solve ended before the server stopped"

    # Act
    with start_server(storage, config) as server, build_server_client(server.url) as client:
        wait_until(
            lambda: read_run_status(client, run_id) in _ENDED, "the run to end after the restart"
        )

        # Assert
        assert read_run_status(client, run_id) == "succeeded"
