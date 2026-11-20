from __future__ import annotations

import tempfile
from collections.abc import Iterator
from contextlib import ExitStack
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.support.api_client import (
    NETWORK,
    PROJECT,
    build_client,
    components_url,
    create_network,
    create_project,
    get,
    network_url,
    poll_until_terminal,
    post,
    put,
)
from tests.support.file_transfers import (
    CALLIOPE_NETCDF,
    NETCDF_MEDIA_TYPE,
    download_export,
    submit_export,
    upload_file,
    wait_for_export_end,
    wait_for_import_end,
)

_TIMESTEPS = tuple(f"2005-01-0{day} {hour:02d}:00" for day in (1, 2) for hour in range(24))
_DEMAND = "demand_power@region2"
_URL_TOKENS = {"Global": "globals", "Node": "nodes", "Tech": "techs", "TechNode": "tech_nodes"}
# The two-region notebook model: a gas plant in region1 serving demand in region2 over one
# transmission line, so ac has no TechNode. Calliope builds no model without an input that
# varies over time, so the demand is written as a series after the components. The demand
# needs 48000 over ac, so a cap of 47000 leaves demand unmet, at the high cost that
# ensure_feasibility gives it.
_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Global", "name": "global", "objective": "min_cost_optimisation"},
    {"component_type": "Node", "name": "region1", "latitude": 40.0, "longitude": -2.0},
    {"component_type": "Node", "name": "region2", "latitude": 40.0, "longitude": 1.0},
    {
        "component_type": "Tech",
        "name": "ccgt",
        "base_tech": "supply",
        "carrier_out[carriers=power]": True,
        "flow_out_eff": 0.5,
        "cost_flow_cap[costs=monetary]": 750.0,
        "cost_flow_out[costs=monetary]": 0.02,
    },
    {
        "component_type": "Tech",
        "name": "demand_power",
        "base_tech": "demand",
        "carrier_in[carriers=power]": True,
    },
    {
        "component_type": "Tech",
        "name": "ac",
        "base_tech": "transmission",
        "carrier_in[carriers=power]": True,
        "carrier_out[carriers=power]": True,
        "link_from": "region1",
        "link_to": "region2",
        "flow_cap_max": 10000.0,
    },
    {
        "component_type": "TechNode",
        "name": "ccgt@region1",
        "tech": "ccgt",
        "node": "region1",
        "flow_cap_max": 30000.0,
    },
    {"component_type": "TechNode", "name": _DEMAND, "tech": "demand_power", "node": "region2"},
)


@pytest.fixture
def client() -> Iterator[TestClient]:
    with ExitStack() as stack:
        held = build_client(stack)
        assert create_project(held).status_code == 201
        created = create_network(held, framework="calliope", timesteps=list(_TIMESTEPS))
        assert created.status_code == 201, created.text
        for body in _COMPONENTS:
            written = post(held, components_url(_URL_TOKENS[body["component_type"]]), body)
            assert written.status_code == 201, written.text
        url = f"{network_url()}/series/tech_nodes/sink_use_equals/{_DEMAND}"
        demand = put(held, url, {"values": [1000.0] * len(_TIMESTEPS)})
        assert demand.status_code == 200, demand.text
        yield held


def _replace_constraints(client: TestClient, constraints: list[dict[str, str]]) -> None:
    response = put(client, f"{network_url()}/constraints", {"constraints": constraints})
    assert response.status_code == 200, response.text


def _set_ensure_feasibility(client: TestClient) -> None:
    operation = {
        "op": "update",
        "type": "globals",
        "name": "global",
        "body": {"ensure_feasibility": True},
    }
    response = post(client, f"{network_url()}/components:batch", {"operations": [operation]})
    assert response.status_code == 200, response.text


def _solve_downloaded(downloaded: bytes) -> float:
    import calliope.model

    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "downloaded.nc"
        path.write_bytes(downloaded)
        model = calliope.model.read_netcdf(path)
    model.build(backend="highs")
    model.solve()
    return float(model.results[model.config.build.objective])


def test_a_calliope_export_solves_to_conductor_s_answer_and_keeps_the_constraints(
    client: TestClient,
) -> None:
    # Arrange
    _set_ensure_feasibility(client)
    expression = 'sum(Tech[techs="ac", nodes="region2"].flow_out) <= 47000'
    description = "At most 47000 over ac"
    _replace_constraints(
        client, [{"name": "delivered", "expression": expression, "description": description}]
    )
    submitted = post(client, f"{network_url()}/runs")
    assert submitted.status_code == 202, submitted.text
    run = poll_until_terminal(client, submitted.json()["id"]).json()
    assert run["status"] == "succeeded", run

    # Act
    ended = wait_for_export_end(client, submit_export(client, NETWORK, CALLIOPE_NETCDF))
    downloaded = download_export(client, ended["id"])
    uploaded = upload_file(
        client, "copy", "baseline.nc", file_format=CALLIOPE_NETCDF, body=downloaded.content
    )
    imported = wait_for_import_end(client, uploaded.json()["id"])

    # Assert
    assert (ended["status"], ended["framework"], ended["file_name"]) == (
        "succeeded",
        "Calliope",
        "baseline.nc",
    ), ended
    assert downloaded.status_code == 200, downloaded.text
    assert downloaded.headers["content-type"] == NETCDF_MEDIA_TYPE
    assert downloaded.headers["content-disposition"] == 'attachment; filename="baseline.nc"'
    assert _solve_downloaded(downloaded.content) == pytest.approx(run["objective"], rel=1e-6)
    assert (imported["status"], imported["name"], imported["format"]) == (
        "succeeded",
        "copy",
        CALLIOPE_NETCDF,
    ), imported
    held = get(client, network_url(PROJECT, "copy")).json()["constraints"]
    assert [(entry["name"], entry["expression"], entry["description"]) for entry in held] == [
        ("delivered", expression, description)
    ], held


def test_a_calliope_export_fails_when_a_constraint_does_not_resolve_on_calliope(
    client: TestClient,
) -> None:
    # Arrange
    _replace_constraints(
        client, [{"name": "ghost", "expression": 'sum(TechNode[techs="ghost"].flow_cap) <= 5'}]
    )

    # Act
    ended = wait_for_export_end(client, submit_export(client, NETWORK, CALLIOPE_NETCDF))

    # Assert
    assert (ended["status"], ended["failure_reason"]) == ("failed", "network-file-unwritable")
    assert "Custom constraint `ghost` holds no decision variable" in ended["error"], ended
