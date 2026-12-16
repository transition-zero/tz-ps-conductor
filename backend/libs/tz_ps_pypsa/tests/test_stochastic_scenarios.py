from __future__ import annotations

import pytest
from tz_ps_pypsa import PyPSAFramework
from tz_ps_pypsa.run_warnings import STOCHASTIC_SHADOW_PRICES_NOT_REPORTED
from tz_ps_pypsa.stochastic_scenarios import ScenarioMember, find_scenario_member


@pytest.mark.parametrize(
    ("attribute", "expected"),
    [
        ("marginal_cost[scenario=high]", ScenarioMember("marginal_cost", "high")),
        ("efficiency2[scenario=low]", ScenarioMember("efficiency2", "low")),
        ("marginal_cost", None),
        ("marginal_cost[period=2030]", None),
    ],
)
def test_only_a_name_with_a_scenario_coordinate_is_a_scenario_member(
    attribute: str, expected: ScenarioMember | None
) -> None:
    assert find_scenario_member(attribute) == expected


def test_a_run_that_left_shadow_prices_out_warns_with_the_reason_it_stored() -> None:
    reason = "This network holds stochastic scenarios and a global constraint."

    warnings = PyPSAFramework().list_run_warnings({STOCHASTIC_SHADOW_PRICES_NOT_REPORTED: reason})

    assert [(held.type, held.detail) for held in warnings] == [
        ("stochastic-shadow-prices-not-reported", reason)
    ]


def test_a_run_that_reported_every_shadow_price_carries_no_warning() -> None:
    assert PyPSAFramework().list_run_warnings({"objective": 1.0}) == ()


_WEIGHTED = (
    "On a network with stochastic scenarios, the shadow price of each stochastic scenario "
    "is multiplied by the weight of that stochastic scenario."
)


def test_each_shadow_price_a_stochastic_solve_stores_says_it_is_weighted() -> None:
    noted = {
        (component_type.name, declared.name)
        for component_type in PyPSAFramework().component_types
        for declared in component_type.parameter_types
        if declared.description.endswith(_WEIGHTED)
    }

    shadow_prices = {
        (component_type.name, declared.name)
        for component_type in PyPSAFramework().component_types
        for declared in component_type.parameter_types
        if declared.is_output_field
        and (declared.name == "marginal_price" or declared.name.startswith("mu_"))
    }
    assert noted == shadow_prices
    assert len(noted) == 27
    assert ("GlobalConstraint", "mu") not in noted
