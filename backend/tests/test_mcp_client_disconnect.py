from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx2
import pytest
from tz_ps_datawarehouse import WarehouseKind

from tests.acceptance.support.server import build_server_client, start_server
from tests.support.waits import wait_until

pytestmark = pytest.mark.slow

_ACCEPT = "application/json, text/event-stream"
_ENDED = frozenset({"succeeded", "failed", "cancelled"})
# Shorter than the wait the call asks for, so the client goes while the server still waits.
_DISCONNECT_SECONDS = 0.5


def _build_call(tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": tool, "arguments": arguments},
    }


def _call(client: httpx2.Client, tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
    response = client.post(
        "/api/mcp", json=_build_call(tool, arguments), headers={"accept": _ACCEPT}
    )
    assert response.status_code == 200, response.text
    [answer] = [
        json.loads(line.removeprefix("data:"))
        for line in response.text.splitlines()
        if line.startswith("data:") and '"result"' in line
    ]
    result = answer["result"]
    assert not result.get("isError"), result
    content: dict[str, Any] = result["structuredContent"]
    return content


def _start_a_solve(client: httpx2.Client) -> str:
    network = {"project": "aus", "network": "grid"}
    _call(client, "create_project", {"name": "aus"})
    created = _call(
        client,
        "create_network",
        {"project": "aus", "name": "grid", "framework": "PyPSA", "timesteps": ["t0", "t1"]},
    )
    added = _call(
        client,
        "add_components",
        {
            **network,
            "expected_version_id": created["version_id"],
            "components": [
                {"type": "Bus", "name": "north", "attributes": {}},
                {"type": "Load", "name": "demand", "attributes": {"bus": "north", "p_set": 10.0}},
                {
                    "type": "Generator",
                    "name": "gas",
                    "attributes": {"bus": "north", "p_nom": 50.0, "marginal_cost": 60.0},
                },
            ],
        },
    )
    started = _call(client, "solve_network", {**network, "version_id": added["version_id"]})
    run_id: str = started["run_id"]
    return run_id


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
        run_id = _start_a_solve(client)

        # Act
        with pytest.raises(httpx2.ReadTimeout):
            client.post(
                "/api/mcp",
                json=_build_call("get_run", {"run_id": run_id, "wait_seconds": 50}),
                headers={"accept": _ACCEPT},
                timeout=_DISCONNECT_SECONDS,
            )

        # Assert
        def read_status() -> str:
            status: str = _call(client, "get_run", {"run_id": run_id})["status"]
            return status

        wait_until(lambda: read_status() in _ENDED, "the run to end")
        assert read_status() == "succeeded"
