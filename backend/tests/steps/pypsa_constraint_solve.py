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
    expected = json.loads(constraints)
    assert [(each["name"], each["binding"]) for each in reported] == [
        (each["name"], each["binding"]) for each in expected
    ], reported
    assert [each["dual"] for each in reported] == pytest.approx(
        [each["dual"] for each in expected], abs=1e-6
    ), reported


@then(parsers.parse('the run failed as "{reason}" naming "{named}"'))
def _(lifecycle_context: LifecycleContext, reason: str, named: str) -> None:
    run = _body(lifecycle_context)
    assert (run["status"], run["failure_reason"]) == ("failed", reason), run
    assert named in run["error"], run
