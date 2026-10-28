from __future__ import annotations

import json
from typing import Any

import pytest
from pytest_bdd import parsers, then, when

from tests.steps.api_client import add_components
from tests.steps.api_lifecycle import LifecycleContext, _body, _client

TWO_GENERATOR_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "b"},
    {"component_type": "Generator", "name": "g", "bus": "b", "p_nom": 100.0, "marginal_cost": 1.0},
    {"component_type": "Generator", "name": "h", "bus": "b", "p_nom": 100.0, "marginal_cost": 2.0},
    {"component_type": "Load", "name": "l", "bus": "b", "p_set": 50.0},
)


@when(parsers.parse('the two-generator components are added to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    for response in add_components(
        _client(lifecycle_context), TWO_GENERATOR_COMPONENTS, project, network
    ):
        assert response.status_code == 201, response.text


@then(parsers.re(r"the results report the constraints (?P<constraints>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, constraints: str) -> None:
    reported = _body(lifecycle_context)["constraints"]
    assert _is_close(reported, json.loads(constraints)), reported


def _is_close(reported: object, expected: object) -> bool:
    """Equal, with each number within 1e-6."""
    if isinstance(expected, dict) and isinstance(reported, dict):
        return reported.keys() == expected.keys() and all(
            _is_close(reported[key], expected[key]) for key in expected
        )
    if isinstance(expected, list) and isinstance(reported, list):
        return len(reported) == len(expected) and all(
            _is_close(held, wanted) for held, wanted in zip(reported, expected, strict=True)
        )
    if isinstance(expected, float) and not isinstance(reported, bool):
        return isinstance(reported, (int, float)) and reported == pytest.approx(expected, abs=1e-6)
    return reported == expected


@then(parsers.parse('the run failed as "{reason}" naming "{named}"'))
def _(lifecycle_context: LifecycleContext, reason: str, named: str) -> None:
    run = _body(lifecycle_context)
    assert (run["status"], run["failure_reason"]) == ("failed", reason), run
    assert named in run["error"], run
