from __future__ import annotations

import re
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentKey
from tz_ps_models.errors import Inconsistency

from tests.steps.sienna_networks import (
    NETWORK,
    PROJECT,
    SiennaContext,
    add_thermal_generator,
    build_document,
    build_network,
    build_thermal_record,
    capture,
    import_document,
)
from tz_ps_composer import InvalidNetworkValuesError, Network, Project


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


_HOLDER = re.compile(r'the (?P<carried>carried )?(?P<type>\w+) "(?P<name>[^"]+)"')


def _add_holder(components: dict[str, list[dict[str, Any]]], text: str, sienna_id: int) -> None:
    matched = _HOLDER.fullmatch(text)
    assert matched is not None, text
    record = build_thermal_record(sienna_id, matched["name"], bus=1)
    components.setdefault(matched["type"], []).append(record)


@given(
    parsers.re(
        r"a Sienna network in which (?P<first>.+) and (?P<second>.+) both have Sienna id "
        r"(?P<sienna_id>\d+)"
    )
)
def _(sienna_context: SiennaContext, first: str, second: str, sienna_id: str) -> None:
    components: dict[str, list[dict[str, Any]]] = {
        "ACBus": [{"id": 1, "name": "north", "number": 1, "available": True}]
    }
    for holder in (first, second):
        _add_holder(components, holder, int(sienna_id))
    sienna_context.network = import_document(build_document(components), saved=False)


@when("the modeller validates")
def _(sienna_context: SiennaContext) -> None:
    _validate(sienna_context)


@then(parsers.parse("validate() reports Sienna id {sienna_id:d} as shared, naming both components"))
def _(sienna_context: SiennaContext, sienna_id: int) -> None:
    error = sienna_context.error
    assert isinstance(error, InvalidNetworkValuesError), repr(error)
    shared = [problem for problem in error.problems if f"Sienna id {sienna_id}" in problem.message]
    assert shared, error.problems
    assert all('"gas-1"' in problem.message for problem in shared), shared
    assert all(('"gas-2"' in p.message) or ('"ms-1"' in p.message) for p in shared), shared


@given("a Sienna network with a line between two buses")
def _(sienna_context: SiennaContext) -> None:
    network = build_network(saved=True)
    _add_line(network, "north-south", rating=100.0)
    network.save(title="a line")
    sienna_context.network = network


@when("the modeller deletes one of the buses and validates")
def _(sienna_context: SiennaContext) -> None:
    sienna_context.held.remove_component("ACBus", "south")
    _validate(sienna_context)


@then("validate() reports the line's arc as referencing a missing bus")
def _(sienna_context: SiennaContext) -> None:
    error = sienna_context.error
    assert isinstance(error, InvalidNetworkValuesError), repr(error)
    assert [problem.location for problem in error.problems] == ["Arc.north-south.to_id"]


@then("the save is refused until the line is fixed or removed")
def _(sienna_context: SiennaContext) -> None:
    network = sienna_context.held
    with pytest.raises(InvalidNetworkValuesError):
        network.save(title="without south")
    network.remove_component("Line", "north-south")
    network.remove_component("Arc", "north-south")
    network.save(title="without the line")


def _import_plant(sienna_context: SiennaContext) -> None:
    document = build_document(
        {
            "ACBus": [{"id": 1, "name": "north", "number": 1, "available": True}],
            "ThermalStandard": [build_thermal_record(5, "gas-1", bus=1)],
        },
        supplemental_attributes=[{"id": 9, "name": "plant-1"}],
        plant_associations=[{"plant_id": 9, "entity_id": 5, "group_index": 0}],
    )
    sienna_context.network = import_document(document, saved=True)


def _delete_generator(sienna_context: SiennaContext) -> None:
    sienna_context.removed = sienna_context.held.remove_component("ThermalStandard", "gas-1")


@given("a Sienna network with a generator that a carried plant association references")
def _(sienna_context: SiennaContext) -> None:
    _import_plant(sienna_context)


@when("the modeller deletes the generator and validates")
def _(sienna_context: SiennaContext) -> None:
    _delete_generator(sienna_context)
    _validate(sienna_context)


@then("validate() reports the carried plant association as referencing a missing component")
def _(sienna_context: SiennaContext) -> None:
    problems = _problems_at(sienna_context, "PlantAssociation.plant_associations[0].entity_id")
    assert [problem.message for problem in problems] == [
        "names Sienna id 5, which the network does not hold"
    ], problems


@then("the save is refused until the generator is restored")
def _(sienna_context: SiennaContext) -> None:
    network = sienna_context.held
    with pytest.raises(InvalidNetworkValuesError):
        network.save(title="without gas-1")
    assert sienna_context.removed is not None
    network.add_component(sienna_context.removed)
    network.save(title="gas-1 restored")


@given(
    parsers.parse(
        'a Sienna network in which deleting the generator "{name}" is refused because carried '
        "data references it"
    )
)
def _(sienna_context: SiennaContext, name: str) -> None:
    _import_plant(sienna_context)
    _delete_generator(sienna_context)
    with pytest.raises(InvalidNetworkValuesError):
        sienna_context.held.save(title=f"without {name}")


@when("the modeller lists the carried data of the saved network")
def _(sienna_context: SiennaContext) -> None:
    sienna_context.carried = Project.get(PROJECT).get_network(NETWORK).list_carried()


@then(
    parsers.parse(
        'the list shows the plant association, with no Sienna id, and that it references "{name}"'
    )
)
def _(sienna_context: SiennaContext, name: str) -> None:
    associations = [i for i in sienna_context.carried if i.item_type == "PlantAssociation"]
    assert [(i.source_id, i.references) for i in associations] == [
        (None, (ComponentKey(name=name, component_type="ThermalStandard"),))
    ], sienna_context.carried


@when(parsers.parse('the modeller restores "{name}" and saves'))
def _(sienna_context: SiennaContext, name: str) -> None:
    assert sienna_context.removed is not None and sienna_context.removed.name == name
    sienna_context.held.add_component(sienna_context.removed)
    capture(sienna_context, lambda: sienna_context.held.save(title=f"restore {name}"))


@then("the restored network saves without error")
def _(sienna_context: SiennaContext) -> None:
    assert sienna_context.error is None, repr(sienna_context.error)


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
