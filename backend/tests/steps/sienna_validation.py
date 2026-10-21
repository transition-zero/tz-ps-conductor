from __future__ import annotations

from pytest_bdd import given, parsers, then, when
from tz_ps_models.errors import Inconsistency

from tests.steps.sienna_networks import (
    SiennaContext,
    add_thermal_generator,
    build_network,
    capture,
)
from tz_ps_composer import InvalidNetworkValuesError, Network


def _add_line(network: Network, name: str, **attributes: object) -> None:
    for number, bus in enumerate(("north", "south"), start=1):
        network.add_component("ACBus", bus, number=number)
    network.add_component("Arc", "north-south", from_id="north", to_id="south")
    network.add_component(
        "Line",
        name,
        arc="north-south",
        available=True,
        r=0.01,
        x=0.1,
        base_power=100.0,
        power_units="NATURAL_UNITS",
        **attributes,
    )


def _validate(context: SiennaContext) -> None:
    capture(context, context.held.validate)


def _problems_at(context: SiennaContext, location: str) -> list[Inconsistency]:
    error = context.error
    assert isinstance(error, InvalidNetworkValuesError), repr(error)
    return [
        problem
        for problem in error.problems
        if isinstance(problem, Inconsistency) and problem.location == location
    ]


@given("a Sienna network with a generator whose active power limits are in component base")
def _(sienna_context: SiennaContext) -> None:
    network = build_network(saved=False)
    add_thermal_generator(network, "gas-1")
    network.update_component(
        "ThermalStandard",
        "gas-1",
        set={"power_units": "COMPONENT_BASE", "active_power": 1.0, "rating": 4.0},
    )
    sienna_context.network = network


@when(parsers.parse("the modeller sets the generator's base power to {base:g} and validates"))
def _(sienna_context: SiennaContext, base: float) -> None:
    sienna_context.held.update_component("ThermalStandard", "gas-1", set={"base_power": base})
    _validate(sienna_context)


@then("validate() reports the generator as needing a positive base power for its per-unit limits")
def _(sienna_context: SiennaContext) -> None:
    problems = _problems_at(sienna_context, "ThermalStandard.gas-1.base_power")
    assert [problem.message for problem in problems] == [
        "is not positive, and power_units is COMPONENT_BASE, so every power value is per unit of it"
    ], problems


@given(parsers.parse("a Sienna network with a line rated {rating:g} MW"))
def _(sienna_context: SiennaContext, rating: float) -> None:
    network = build_network(saved=False)
    _add_line(network, "north-south", rating=rating)
    sienna_context.network = network


@when(parsers.parse("the modeller sets the line's rating to {rating:g} and validates"))
def _(sienna_context: SiennaContext, rating: float) -> None:
    sienna_context.held.update_component("Line", "north-south", set={"rating": rating})
    _validate(sienna_context)


@then("validate() reports the line's rating as not positive")
def _(sienna_context: SiennaContext) -> None:
    problems = _problems_at(sienna_context, "Line.north-south.rating")
    assert [problem.message for problem in problems] == ["is not positive"], problems
