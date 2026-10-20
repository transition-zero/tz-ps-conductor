from __future__ import annotations

from typing import Any

from pytest_bdd import parsers, then, when

from tests.steps.api_client import add_components
from tests.steps.api_lifecycle import LifecycleContext, _body, _client

COMMITTABLE_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "zone_1"},
    {
        "component_type": "Generator",
        "name": "gas",
        "bus": "zone_1",
        "p_nom": 100.0,
        "p_min_pu": 0.1,
        "marginal_cost": 50.0,
        "committable": True,
        "up_time_before": 0,
    },
    {"component_type": "Load", "name": "demand", "bus": "zone_1", "p_set": 0.0},
)


@when(parsers.parse('the committable components are added to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    lifecycle_context.component_responses = add_components(
        _client(lifecycle_context), COMMITTABLE_COMPONENTS, project, network
    )


@then(parsers.parse('generator "{name}" reports a p of {a:f} then {b:f} then {c:f}'))
def _(lifecycle_context: LifecycleContext, name: str, a: float, b: float, c: float) -> None:
    assert _body(lifecycle_context)["outputs"]["generators"]["p"][name] == [a, b, c]
