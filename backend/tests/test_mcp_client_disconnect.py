from __future__ import annotations

from pathlib import Path

import httpx2
import pytest
from tz_ps_datawarehouse import WarehouseKind

from tests.acceptance.support.server import build_server_client, start_server
from tests.support.mcp_calls import ACCEPT, build_tool_call, read_run_status, start_a_solve
from tests.support.waits import wait_until

pytestmark = pytest.mark.slow

_ENDED = frozenset({"succeeded", "failed", "cancelled"})
# Shorter than the wait the call asks for, so the client goes while the server still waits.
_DISCONNECT_SECONDS = 0.5


def test_a_solve_continues_after_the_mcp_client_that_waits_on_it_disconnects(
    tmp_path: Path,
) -> None:
    # Arrange
    storage = {"root_path": str(tmp_path / "root"), "warehouse_kind": WarehouseKind.GIT.value}
    folders = {"import_folder": str(tmp_path / "in"), "export_folder": str(tmp_path / "out")}
    with (
        start_server(storage, {"mcp": {"enabled": True, **folders}}) as server,
        build_server_client(server.url) as client,
    ):
        run_id = start_a_solve(client)

        # Act
        with pytest.raises(httpx2.ReadTimeout):
            client.post(
                "/api/mcp",
                json=build_tool_call("get_run", {"run_id": run_id, "wait_seconds": 50}),
                headers={"accept": ACCEPT},
                timeout=_DISCONNECT_SECONDS,
            )

        # Assert
        wait_until(lambda: read_run_status(client, run_id) in _ENDED, "the run to end")
        assert read_run_status(client, run_id) == "succeeded"
