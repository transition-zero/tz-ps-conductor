from __future__ import annotations

import json
from typing import Any

import httpx2

ACCEPT = "application/json, text/event-stream"


def build_tool_call(tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": tool, "arguments": arguments},
    }


def call_tool(client: httpx2.Client, tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
    response = client.post(
        "/api/mcp", json=build_tool_call(tool, arguments), headers={"accept": ACCEPT}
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


def start_a_solve(client: httpx2.Client) -> str:
    network = {"project": "aus", "network": "grid"}
    call_tool(client, "create_project", {"name": "aus"})
    created = call_tool(
        client,
        "create_network",
        {"project": "aus", "name": "grid", "framework": "PyPSA", "timesteps": ["t0", "t1"]},
    )
    added = call_tool(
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
    started = call_tool(client, "solve_network", {**network, "version_id": added["version_id"]})
    run_id: str = started["run_id"]
    return run_id


def read_run_status(client: httpx2.Client, run_id: str) -> str:
    status: str = call_tool(client, "get_run", {"run_id": run_id})["status"]
    return status
