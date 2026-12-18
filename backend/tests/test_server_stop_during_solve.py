"""Each test stops a `serve` process while its solve process holds the solve, and starts a
second one on the same root with the default take-over limit of 300 seconds. That limit is
well past the time limit of the wait, so the run can only end because the second server
took it at once."""

from __future__ import annotations

import os
import signal
from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore

from tests.acceptance.support.server import ConductorServer, build_server_client, start_server
from tests.support.gated_solve_server import is_a_solve_held, start_a_server_that_holds_one_solve
from tests.support.mcp_calls import read_run_status, start_a_solve
from tests.support.waits import wait_until

pytestmark = pytest.mark.slow

_ENDED = frozenset({"succeeded", "failed", "cancelled"})
# SIGKILL where the platform has it; on Windows SIGTERM ends the process as abruptly.
_KILL = getattr(signal, "SIGKILL", signal.SIGTERM)


def _stop_a_server_during_a_solve(
    storage: dict[str, str], config: dict[str, object], gate: Path, ending_signal: int | None
) -> tuple[str, ConductorServer]:
    """With no signal, ``start_server`` stops the server as the desktop app does, by
    closing its input."""
    with (
        start_a_server_that_holds_one_solve(
            storage, gate, 1, config, is_held_until_released=True, ending_signal=ending_signal
        ) as server,
        build_server_client(server.url) as client,
    ):
        run_id = start_a_solve(client)
        wait_until(lambda: is_a_solve_held(gate), "the solve process to hold the solve")
        if ending_signal is not None:
            os.kill(server.pid, ending_signal)
    return run_id, server


def _has_no_outcome(storage: dict[str, str], run_id: str) -> bool:
    jobs_url = StorageConfig(root_path=storage["root_path"]).jobs_url
    return SqliteRunStore(jobs_url).get_latest_job(run_id).outcome is None


@pytest.mark.parametrize(
    "ending_signal",
    [
        pytest.param(_KILL, id="a kill"),
        pytest.param(
            signal.SIGTERM,
            id="SIGTERM",
            marks=pytest.mark.skipif(os.name == "nt", reason="Windows has no SIGTERM to handle"),
        ),
        pytest.param(None, id="the close of its input"),
    ],
)
def test_a_run_ends_at_once_after_a_restart_of_the_server_that_stopped_during_its_solve(
    tmp_path: Path, ending_signal: int | None
) -> None:
    # Arrange
    storage = {"root_path": str(tmp_path / "root"), "warehouse_kind": WarehouseKind.GIT.value}
    folders = {"import_folder": str(tmp_path / "in"), "export_folder": str(tmp_path / "out")}
    config: dict[str, object] = {"mcp": {"enabled": True, **folders}}
    run_id, stopped = _stop_a_server_during_a_solve(
        storage, config, tmp_path / "gate", ending_signal
    )
    assert _has_no_outcome(storage, run_id), "the solve ended before the server stopped"

    # Act
    with start_server(storage, config) as server, build_server_client(server.url) as client:
        try:
            wait_until(
                lambda: read_run_status(client, run_id) in _ENDED,
                "the run to end after the restart",
            )
        except AssertionError as error:
            # The stopped server logs why it kept its beat, and the restarted one whether
            # it found the run to take over.
            error.add_note(f"the stopped server: {stopped.build_output_note()}")
            error.add_note(f"the restarted server: {server.build_output_note()}")
            raise

        # Assert
        assert read_run_status(client, run_id) == "succeeded"
