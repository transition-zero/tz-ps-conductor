from __future__ import annotations

from typing import Any

from pytest_bdd import given, parsers, then

from tests.steps.api_client import (
    add_components,
    create_network,
    create_project,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.series_patch import _send_raw_body
from tests.steps.series_reads import _find_values

_DEMAND = b'{"loads": {"p_set": {"demand": [0.0, 100.0, 0.0]}}}'


def _build_commitment_components(start_up_cost: float | None) -> tuple[dict[str, Any], ...]:
    committable: dict[str, Any] = {
        "component_type": "Generator",
        "name": "gas",
        "bus": "zone_1",
        "p_nom": 100.0,
        "p_min_pu": 1.0,
        "committable": True,
        "marginal_cost": 0.0,
        "up_time_before": 0,
    }
    if start_up_cost is not None:
        committable["start_up_cost"] = start_up_cost
    return (
        {"component_type": "Bus", "name": "zone_1"},
        committable,
        {"component_type": "Load", "name": "demand", "bus": "zone_1"},
    )


@given(
    parsers.re(
        r'project "(?P<project>[^"]+)" holds the commitment network over timesteps '
        r'"(?P<labels>[^"]+)"'
        r'(?:, with a start_up_cost of (?P<cost>[0-9.]+) on generator "gas")?$'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, labels: str, cost: str | None) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    timesteps = [label.strip() for label in labels.split(",")]
    create_network(client, project, "baseline", timesteps=timesteps)
    components = _build_commitment_components(None if cost is None else float(cost))
    responses = add_components(client, components, project, "baseline")
    assert [response.status_code for response in responses] == [201] * len(responses), [
        response.json() for response in responses
    ]
    _send_raw_body(lifecycle_context, _DEMAND)
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == 200, _body(lifecycle_context)


@given(parsers.parse("the series change {body} was sent"))
def _(lifecycle_context: LifecycleContext, body: str) -> None:
    _send_raw_body(lifecycle_context, body.encode("utf-8"))
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == 200, _body(lifecycle_context)


@then(
    parsers.parse(
        'the read gives {kind} "{name}" a {attribute} of {first:g}, {second:g} then {third:g}'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    kind: str,
    name: str,
    attribute: str,
    first: float,
    second: float,
    third: float,
) -> None:
    assert _find_values(lifecycle_context, kind, name, attribute) == [first, second, third]
