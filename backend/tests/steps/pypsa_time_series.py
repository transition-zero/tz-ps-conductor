"""Step definitions for pypsa_time_series.feature.

Step functions are star-imported by tests/test_features.py, so they must NOT
start with an underscore (that would hide them from `import *`). The `_series*`
helpers keep their underscore precisely so they are not re-exported as steps.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import pandas as pd
import pypsa
import pytest
from pytest_bdd import given, then, when
from tz_ps_pypsa import FRAMEWORK_NAME

from tz_ps_composer.network import Network


@dataclass
class Context:
    pypsa_network: pypsa.Network | None = None
    network: Network | None = None
    dumped: dict[str, Any] | None = None
    restored: Network | None = None


@pytest.fixture
def context() -> Context:
    return Context()


def _series(network: Network, name: str, component_type: str, attribute: str) -> Any:
    """The per-timestep series attached to a component's attribute, or None."""
    component = network.get(component_type, name)
    assert component is not None
    parameter = component.get_parameter(attribute)
    return parameter.values if parameter is not None else None


def _series_for(network: Network, name: str, component_type: str) -> list[str]:
    """The attributes of a component that currently carry a series."""
    component = network.get(component_type, name)
    assert component is not None
    return [parameter.attribute for parameter in component.parameters]


def _series_base(name: str = "PyPSA Series") -> pypsa.Network:
    n = pypsa.Network(name=name)
    n.set_snapshots(pd.date_range("2024-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
    n.add("Bus", "zone_1")
    return n


def _add_solar_series(context: Context, p_max_pu: list[float] | None = None) -> None:
    if context.pypsa_network is None:
        context.pypsa_network = _series_base()
    context.pypsa_network.add(
        "Generator",
        "solar",
        bus="zone_1",
        p_nom=100,
        p_max_pu=[0.1, 0.5, 0.9] if p_max_pu is None else p_max_pu,
    )


@given("a pypsa.Network with 3 hourly timesteps")
def given_three_hourly_timesteps(context: Context) -> None:
    context.pypsa_network = _series_base()


@given('generator "solar" has a populated p_max_pu series')
@given('generator "solar" has a populated input series p_max_pu')
def given_solar_series(context: Context) -> None:
    _add_solar_series(context)


@given('generator "wind" has only a static p_max_pu scalar of 0.8')
def given_wind_static_scalar(context: Context) -> None:
    assert context.pypsa_network is not None
    context.pypsa_network.add("Generator", "wind", bus="zone_1", p_nom=50, p_max_pu=0.8)


@given("a populated output series p")
def given_output_series_p(context: Context) -> None:
    network = context.pypsa_network
    assert network is not None
    network.generators_t["p"] = pd.DataFrame({"solar": [10.0, 50.0, 90.0]}, index=network.snapshots)


@given('a default pypsa.Network with the single timestep "now" and no generators')
def given_default_static_network(context: Context) -> None:
    context.pypsa_network = pypsa.Network(name="static")


@given("an imported network whose p_max_pu series contains NaN, +inf and -inf")
def given_imported_non_finite(context: Context) -> None:
    context.pypsa_network = _series_base(name="PyPSA Non-finite Series")
    _add_solar_series(context, p_max_pu=[float("nan"), float("inf"), float("-inf")])
    context.network = Network.import_network(FRAMEWORK_NAME, context.pypsa_network)


@when("the network is imported")
def when_the_network_is_imported(context: Context) -> None:
    assert context.pypsa_network is not None
    context.network = Network.import_network(FRAMEWORK_NAME, context.pypsa_network)


@when("it is dumped and re-validated")
def when_dumped_and_revalidated(context: Context) -> None:
    assert context.network is not None
    context.dumped = context.network.model_dump()
    context.restored = Network.load_model(context.dumped)


@then("network.timesteps has 3 entries")
def then_timesteps_has_3_entries(context: Context) -> None:
    assert context.network is not None
    assert len(context.network.timesteps) == 3


@then('get_series for ("solar", Generator, "p_max_pu") returns the series values')
def then_get_series_returns_values(context: Context) -> None:
    assert context.network is not None
    assert _series(context.network, "solar", "Generator", "p_max_pu") == (0.1, 0.5, 0.9)


@then('series_for ("solar", Generator) is ["p_max_pu"]')
def then_series_for_is_p_max_pu(context: Context) -> None:
    assert context.network is not None
    assert _series_for(context.network, "solar", "Generator") == ["p_max_pu"]


@then('network.timesteps is ("now",)')
def then_timesteps_is_now(context: Context) -> None:
    assert context.network is not None
    assert context.network.timesteps == ("now",)


@then("the network has no Generator components")
def then_no_generator_components(context: Context) -> None:
    assert context.network is not None
    assert context.network.of_type("Generator") == []


@then('"solar" carries the p_max_pu series')
def then_solar_carries_series(context: Context) -> None:
    assert context.network is not None
    assert _series(context.network, "solar", "Generator", "p_max_pu") == (0.1, 0.5, 0.9)


@then('"wind" carries no series and keeps its static p_max_pu of 0.8')
def then_wind_keeps_scalar(context: Context) -> None:
    network = context.network
    assert network is not None
    assert _series(network, "wind", "Generator", "p_max_pu") is None
    assert _series_for(network, "wind", "Generator") == []
    wind = network.get("Generator", "wind")
    assert wind is not None
    assert wind.metadata["p_max_pu"] == 0.8


@then("a series exists for p_max_pu and none exists for p")
def then_input_series_only(context: Context) -> None:
    network = context.network
    assert network is not None
    assert _series(network, "solar", "Generator", "p") is None
    assert _series_for(network, "solar", "Generator") == ["p_max_pu"]


@then("the result compares equal to the original")
def then_round_trip_equal(context: Context) -> None:
    assert context.restored == context.network


@then('the non-finite values round-trip as "NaN", "Infinity", "-Infinity"')
def then_non_finite_round_trip(context: Context) -> None:
    sentinels = ("NaN", "Infinity", "-Infinity")
    assert context.network is not None
    assert _series(context.network, "solar", "Generator", "p_max_pu") == sentinels
    assert context.restored is not None
    assert _series(context.restored, "solar", "Generator", "p_max_pu") == sentinels


@then("model_dump() stays valid JSON (allow_nan=False rejects a bare NaN/inf)")
def then_dump_is_valid_json(context: Context) -> None:
    assert context.dumped is not None
    json.dumps(context.dumped, allow_nan=False)
