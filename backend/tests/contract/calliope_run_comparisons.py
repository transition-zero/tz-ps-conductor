from __future__ import annotations

from typing import Any

import httpx

from tests.acceptance.support.alias import Aliases
from tests.support.http_networks import (
    build_template_components,
    create_network,
    create_project,
    solve,
)

_TIMESTEPS = [f"2005-01-0{day} {hour:02d}:00" for day in (1, 2) for hour in range(24)]
_DEMAND = "demand_power@region2"

# The notebook's two-region model: a gas plant in region1 serving demand in region2 over
# one transmission line. Calliope builds no model without a time-varying input, so the
# demand is written as a series after the components.
_NOTEBOOK_COMPONENTS: tuple[dict[str, Any], ...] = (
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


def _compare_pypsa_with_calliope(client: httpx.Client, aliases: Aliases) -> dict[str, Any]:
    pypsa_path = create_network(
        client,
        create_project(client, aliases, "pypsa"),
        "two-bus",
        ["t0", "t1"],
        build_template_components("two-bus"),
    )
    pypsa = solve(client, pypsa_path)
    calliope_path = create_network(
        client,
        create_project(client, aliases, "calliope"),
        "notebook",
        _TIMESTEPS,
        _NOTEBOOK_COMPONENTS,
        framework="Calliope",
    )
    demand = client.put(
        f"{calliope_path}/series/tech_nodes/sink_use_equals/{_DEMAND}",
        json={"values": [1000.0] * len(_TIMESTEPS)},
    )
    assert demand.status_code == httpx.codes.OK, demand.text
    calliope = solve(client, calliope_path, {})
    response = client.post("/runs:compare", json={"runs": [pypsa, calliope], "group_by": []})
    assert response.status_code == httpx.codes.OK, response.text
    comparison: dict[str, Any] = response.json()
    assert [held["run"]["id"] for held in comparison["runs"]] == [pypsa, calliope]
    return comparison


def _find_measure(comparison: dict[str, Any], name: str) -> dict[str, Any]:
    found: list[dict[str, Any]] = [held for held in comparison["measures"] if held["name"] == name]
    (held,) = found
    return held


def test_a_measure_a_runs_framework_does_not_provide_is_a_gap_for_that_run_alone(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Act
    comparison = _compare_pypsa_with_calliope(client, aliases)

    # Assert
    pypsa, calliope = (held["run"]["id"] for held in comparison["runs"])
    revenue = _find_measure(comparison, "revenue")
    assert revenue["absent_from"] == [calliope]
    (row,) = revenue["rows"]
    held, gap = row["cells"]
    assert (held is not None, gap) == (True, None), row


def test_each_runs_measure_is_in_its_own_frameworks_unit(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Act
    comparison = _compare_pypsa_with_calliope(client, aliases)

    # Assert
    assert _find_measure(comparison, "optimal_capacity")["units"] == ["MW", "power"]
