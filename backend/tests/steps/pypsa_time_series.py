from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import pandas as pd
import pypsa
import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_pypsa import FRAMEWORK_NAME

from tz_ps_composer.network import Network


@dataclass
class SeriesContext:
    pypsa_network: pypsa.Network | None = None
    network: Network | None = None
    dumped: dict[str, Any] | None = None
    restored: Network | None = None
    # What a Given attached, keyed by (component name, attribute), so a Then can
    # assert the series that was set rather than a literal repeated per attribute.
    attached: dict[tuple[str, str], list[float]] = field(default_factory=dict)
    # The component type each Given added, by name, so a Then can look a component
    # up without the wording naming its type.
    component_types: dict[str, str] = field(default_factory=dict)


@pytest.fixture
def series_context() -> SeriesContext:
    return SeriesContext()


def _series(network: Network, name: str, component_type: str, attribute: str) -> Any:
    """The per-timestep series attached to a component's attribute, or None."""
    component = network.find_component(component_type, name)
    assert component is not None
    parameter = component.find_parameter(attribute)
    return parameter.values if parameter is not None else None


def _series_for(network: Network, name: str, component_type: str) -> list[str]:
    """The attributes of a component that currently carry a series."""
    component = network.find_component(component_type, name)
    assert component is not None
    return [parameter.attribute for parameter in component.parameters]


def _series_base(name: str = "PyPSA Series") -> pypsa.Network:
    n = pypsa.Network(name=name)
    n.set_snapshots(pd.date_range("2024-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
    n.add("Bus", "zone_1")
    return n


# The series a Given attaches, per attribute. Distinct per attribute so a Then
# asserting the wrong one fails rather than coincidentally matching.
_SERIES_BY_ATTRIBUTE = {
    "p_max_pu": [0.1, 0.5, 0.9],
    "marginal_cost": [10.0, 20.0, 30.0],
    "phase_shift": [1.0, 2.0, 3.0],
}


def _add_series(
    ctx: SeriesContext,
    name: str = "solar",
    attribute: str = "p_max_pu",
    values: list[float] | None = None,
) -> None:
    # Never build the network here: a scenario must declare it in its own Given,
    # or the .feature file would not state the setup its assertions depend on.
    assert ctx.pypsa_network is not None
    series = _SERIES_BY_ATTRIBUTE[attribute] if values is None else values
    # The attribute is chosen by the scenario, so it cannot be a named argument.
    # `add` is typed with one parameter per attribute, and a str-keyed mapping
    # cannot be splatted into that, so the call is made through an untyped alias.
    add: Any = ctx.pypsa_network.add
    add("Generator", name, bus="zone_1", p_nom=100, **{attribute: series})
    ctx.attached[(name, attribute)] = series
    ctx.component_types[name] = "Generator"


@given("a pypsa.Network with 3 hourly timesteps")
def given_three_hourly_timesteps(series_context: SeriesContext) -> None:
    series_context.pypsa_network = _series_base()


@given(parsers.parse('generator "{name}" has a populated {attribute} series'))
@given(parsers.parse('generator "{name}" has a populated input series {attribute}'))
def given_a_series(series_context: SeriesContext, name: str, attribute: str) -> None:
    _add_series(series_context, name=name, attribute=attribute)


@given(parsers.parse('generator "{name}" has only a static {attribute} scalar of {value:g}'))
def given_a_static_scalar(
    series_context: SeriesContext, name: str, attribute: str, value: float
) -> None:
    assert series_context.pypsa_network is not None
    # The attribute is chosen by the scenario, so it cannot be a named argument.
    add: Any = series_context.pypsa_network.add
    add("Generator", name, bus="zone_1", p_nom=50, **{attribute: value})
    series_context.component_types[name] = "Generator"


@given(parsers.parse('transformer "{name}" has a populated {attribute} series'))
def given_a_transformer_series(series_context: SeriesContext, name: str, attribute: str) -> None:
    network = series_context.pypsa_network
    assert network is not None
    network.add("Bus", "zone_2")
    series = _SERIES_BY_ATTRIBUTE[attribute]
    # A transformer needs an impedance or a standard type before PyPSA will take it.
    add: Any = network.add
    add("Transformer", name, bus0="zone_1", bus1="zone_2", x=0.1, **{attribute: series})
    series_context.attached[(name, attribute)] = series
    series_context.component_types[name] = "Transformer"


@given("a populated output series p")
def given_output_series_p(series_context: SeriesContext) -> None:
    network = series_context.pypsa_network
    assert network is not None
    network.generators_t["p"] = pd.DataFrame({"solar": [10.0, 50.0, 90.0]}, index=network.snapshots)


@given('a default pypsa.Network with the single timestep "now" and no generators')
def given_default_static_network(series_context: SeriesContext) -> None:
    series_context.pypsa_network = pypsa.Network(name="static")


@given("an imported network whose p_max_pu series contains NaN, +inf and -inf")
def given_imported_non_finite(series_context: SeriesContext) -> None:
    series_context.pypsa_network = _series_base(name="PyPSA Non-finite Series")
    _add_series(series_context, values=[float("nan"), float("inf"), float("-inf")])
    series_context.network = Network.import_network(FRAMEWORK_NAME, series_context.pypsa_network)


@when("the network is imported")
def when_the_network_is_imported(series_context: SeriesContext) -> None:
    assert series_context.pypsa_network is not None
    series_context.network = Network.import_network(FRAMEWORK_NAME, series_context.pypsa_network)


@when("it is dumped and re-validated")
def when_dumped_and_revalidated(series_context: SeriesContext) -> None:
    assert series_context.network is not None
    series_context.dumped = series_context.network.model_dump()
    series_context.restored = Network.parse_model(series_context.dumped)


@then("network.timesteps has 3 entries")
def then_timesteps_has_3_entries(series_context: SeriesContext) -> None:
    assert series_context.network is not None
    assert len(series_context.network.timesteps) == 3


@then('"solar" carries a series for no other attribute')
def then_solar_has_no_other_series(series_context: SeriesContext) -> None:
    assert series_context.network is not None
    assert _series_for(series_context.network, "solar", "Generator") == ["p_max_pu"]


@then('network.timesteps is ("now",)')
def then_timesteps_is_now(series_context: SeriesContext) -> None:
    assert series_context.network is not None
    assert series_context.network.timesteps == ("now",)


@then("the network has no Generator components")
def then_no_generator_components(series_context: SeriesContext) -> None:
    assert series_context.network is not None
    assert series_context.network.list_components_of_type("Generator") == []


@then(parsers.parse('"{name}" carries the {attribute} series'))
def then_carries_the_series(series_context: SeriesContext, name: str, attribute: str) -> None:
    assert series_context.network is not None
    component_type = series_context.component_types[name]
    expected = tuple(series_context.attached[(name, attribute)])
    assert _series(series_context.network, name, component_type, attribute) == expected


@then(parsers.parse('"{name}" carries no series and keeps its static {attribute} of {value:g}'))
def then_keeps_its_scalar(
    series_context: SeriesContext, name: str, attribute: str, value: float
) -> None:
    network = series_context.network
    assert network is not None
    component_type = series_context.component_types[name]
    assert _series(network, name, component_type, attribute) is None
    assert _series_for(network, name, component_type) == []
    component = network.find_component(component_type, name)
    assert component is not None
    assert component.metadata[attribute] == value


@then("a series exists for p_max_pu and none exists for p")
def then_input_series_only(series_context: SeriesContext) -> None:
    network = series_context.network
    assert network is not None
    assert _series(network, "solar", "Generator", "p") is None
    assert _series_for(network, "solar", "Generator") == ["p_max_pu"]


@then("the result compares equal to the original")
def then_round_trip_equal(series_context: SeriesContext) -> None:
    # restored stays None until the dump/re-validate When runs, and network is None
    # in a scenario that never imported one, so without this guard the assertion
    # would pass by comparing None to None.
    assert series_context.restored is not None
    assert series_context.restored == series_context.network


@then('the non-finite values round-trip as "NaN", "Infinity", "-Infinity"')
def then_non_finite_round_trip(series_context: SeriesContext) -> None:
    sentinels = ("NaN", "Infinity", "-Infinity")
    assert series_context.network is not None
    assert _series(series_context.network, "solar", "Generator", "p_max_pu") == sentinels
    assert series_context.restored is not None
    assert _series(series_context.restored, "solar", "Generator", "p_max_pu") == sentinels


@then("model_dump() stays valid JSON (allow_nan=False rejects a bare NaN/inf)")
def then_dump_is_valid_json(series_context: SeriesContext) -> None:
    assert series_context.dumped is not None
    json.dumps(series_context.dumped, allow_nan=False)
