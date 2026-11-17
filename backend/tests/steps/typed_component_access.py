from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field

import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_pypsa.models import Bus

from tz_ps_conductor.errors import ComponentNotFoundError, DuplicateComponentError
from tz_ps_conductor.network import Network

_BUS = "zone_1"
_REPLACEMENT_V_NOM = 400.0


class _ForeignComponent(ComponentModel):
    component_type: str = "Technology"


@dataclass
class TypedAccessContext:
    network: Network | None = None
    handed_back: ComponentModel | None = None
    returned: Network | None = None
    stored_before: ComponentModel | None = None
    by_class: list[ComponentModel] = field(default_factory=list)
    by_type_name: list[ComponentModel] = field(default_factory=list)
    answers: list[object] = field(default_factory=list)
    errors: list[Exception] = field(default_factory=list)


@pytest.fixture
def typed_access_context() -> TypedAccessContext:
    return TypedAccessContext()


def _network_of(context: TypedAccessContext) -> Network:
    assert context.network is not None
    return context.network


def _empty_network(name: str = "typed-access") -> Network:
    return Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)


def _with_a_plain_bus(network: Network) -> Network:
    # A plain ComponentModel under a typed key is what the PyPSA importer leaves behind
    # when it cannot build a row, so this is a state the code really reaches.
    network.components = [ComponentModel(name=_BUS, component_type="Bus")]
    return network


_LOOKUPS: dict[str, Callable[[Network, str], ComponentModel | None]] = {
    "its class": lambda network, name: network.find_component(Bus, name),
    "its type name": lambda network, name: network.find_component("Bus", name),
}

_IS_EXPECTED_TO_FIND = {"does not find": False, "finds": True}

_STATES: dict[str, Callable[[], Network]] = {
    "absent": _empty_network,
    "stored as a plain model": lambda: _with_a_plain_bus(_empty_network()),
}


@given("an empty PyPSA network")
def given_an_empty_network(typed_access_context: TypedAccessContext) -> None:
    typed_access_context.network = _empty_network()


@given("a PyPSA network holding the two-zone example")
def given_the_two_zone_example(typed_access_context: TypedAccessContext) -> None:
    network = _empty_network()
    network.add_component(Bus(name=_BUS, v_nom=380))
    network.add_component(Bus(name="zone_2"))
    typed_access_context.network = network


@given('a PyPSA network whose bus "zone_1" is stored as a plain component model')
def given_a_bus_stored_as_a_plain_model(typed_access_context: TypedAccessContext) -> None:
    typed_access_context.network = _with_a_plain_bus(_empty_network())


@given(parsers.parse('a PyPSA network where bus "zone_1" is {state}'))
def given_a_network_in_that_state(typed_access_context: TypedAccessContext, state: str) -> None:
    typed_access_context.network = _STATES[state]()


@given('a PyPSA network holding a parsed bus "zone_1" and a plain bus "zone_2"')
def given_a_parsed_and_a_plain_bus(typed_access_context: TypedAccessContext) -> None:
    network = _empty_network()
    network.components = [
        Bus(name=_BUS, v_nom=380),
        ComponentModel(name="zone_2", component_type="Bus"),
    ]
    typed_access_context.network = network


@given(parsers.parse('a network on the unregistered framework "{framework_name}"'))
def given_an_unregistered_framework(
    typed_access_context: TypedAccessContext, framework_name: str
) -> None:
    typed_access_context.network = Network.parse_model(
        NetworkModel(name="typed-access", framework_name=framework_name)
    )


@when(parsers.parse('bus "{name}" is looked up by {form}'))
def when_the_bus_is_looked_up(
    typed_access_context: TypedAccessContext, name: str, form: str
) -> None:
    typed_access_context.handed_back = _LOOKUPS[form](_network_of(typed_access_context), name)


@when("the buses are listed by both forms")
def when_the_buses_are_listed(typed_access_context: TypedAccessContext) -> None:
    network = _network_of(typed_access_context)
    typed_access_context.by_class = list(network.list_components(Bus))
    typed_access_context.by_type_name = list(network.list_components("Bus"))


@when(parsers.parse('bus "{name}" is attached'))
def when_the_bus_is_attached(typed_access_context: TypedAccessContext, name: str) -> None:
    network = _network_of(typed_access_context)
    bus = Bus(name=name, v_nom=380)
    typed_access_context.stored_before = bus
    try:
        typed_access_context.returned = network.add_component(bus)
    except DuplicateComponentError as error:
        typed_access_context.errors.append(error)


@when(parsers.parse('bus "{name}" is removed by its class'))
def when_the_bus_is_removed_by_its_class(
    typed_access_context: TypedAccessContext, name: str
) -> None:
    with pytest.raises(ComponentNotFoundError) as raised:
        _network_of(typed_access_context).remove_component(Bus(name=name))
    typed_access_context.errors.append(raised.value)


@when(parsers.parse('bus "{name}" is detached by its class'))
def when_the_bus_is_detached(typed_access_context: TypedAccessContext, name: str) -> None:
    network = _network_of(typed_access_context)
    typed_access_context.stored_before = network.find_component(Bus, name)
    typed_access_context.handed_back = network.remove_component(Bus(name=name))


@when(parsers.parse('bus "{name}" is detached if present'))
def when_the_bus_is_detached_if_present(
    typed_access_context: TypedAccessContext, name: str
) -> None:
    network = _network_of(typed_access_context)
    typed_access_context.handed_back = network.remove_component_if_present(Bus(name=name))


@when('bus "zone_1" is replaced by one with a v_nom of 400')
def when_the_bus_is_replaced(typed_access_context: TypedAccessContext) -> None:
    network = _network_of(typed_access_context)
    typed_access_context.stored_before = network.find_component("Bus", _BUS)
    typed_access_context.returned = network.add_or_replace_component(
        Bus(name=_BUS, v_nom=_REPLACEMENT_V_NOM)
    )


@when("a component class of another framework is looked up")
def when_a_foreign_class_is_looked_up(typed_access_context: TypedAccessContext) -> None:
    network = _network_of(typed_access_context)
    for lookup in (
        lambda: network.find_component(_ForeignComponent, "t1"),
        lambda: network.list_components(_ForeignComponent),
    ):
        try:
            typed_access_context.answers.append(lookup())
        except ValueError as error:
            typed_access_context.errors.append(error)


@then(parsers.parse("the lookup {visibility} it"))
def then_the_lookup_reports(typed_access_context: TypedAccessContext, visibility: str) -> None:
    assert (typed_access_context.handed_back is not None) is _IS_EXPECTED_TO_FIND[visibility]


@then("the found component carries the class's own attributes")
def then_the_found_component_is_typed(typed_access_context: TypedAccessContext) -> None:
    found = typed_access_context.handed_back
    assert isinstance(found, Bus)
    assert found.v_nom == 380


@then('the class form lists only "zone_1" and the type-name form lists both')
def then_only_the_parsed_bus_is_listed(typed_access_context: TypedAccessContext) -> None:
    assert [bus.name for bus in typed_access_context.by_class] == [_BUS]
    assert [bus.name for bus in typed_access_context.by_type_name] == [_BUS, "zone_2"]


@then("the removal reports no such component")
def then_the_removal_reports_no_such_component(
    typed_access_context: TypedAccessContext,
) -> None:
    assert [str(error) for error in typed_access_context.errors] == [
        "no component 'zone_1' of type 'Bus'"
    ]


@then('bus "zone_1" is still attached')
def then_the_bus_is_still_attached(typed_access_context: TypedAccessContext) -> None:
    assert _network_of(typed_access_context).find_component("Bus", _BUS) is not None


@then('bus "zone_1" is no longer attached')
def then_the_bus_is_no_longer_attached(typed_access_context: TypedAccessContext) -> None:
    assert _network_of(typed_access_context).find_component("Bus", _BUS) is None


@then("both forms of the lookup are refused as an invalid component type")
def then_both_forms_are_refused(typed_access_context: TypedAccessContext) -> None:
    assert len(typed_access_context.errors) == 2
    assert all(
        "Invalid component type Technology" in str(error) for error in typed_access_context.errors
    )


@then("both forms answer empty")
def then_both_forms_answer_empty(typed_access_context: TypedAccessContext) -> None:
    assert typed_access_context.errors == []
    assert typed_access_context.answers == [None, []]


@then("the call returns the network")
def then_the_call_returns_the_network(typed_access_context: TypedAccessContext) -> None:
    assert typed_access_context.returned is _network_of(typed_access_context)


@then("the call hands back the stored component")
def then_the_call_hands_back_the_stored_component(
    typed_access_context: TypedAccessContext,
) -> None:
    assert typed_access_context.stored_before is not None
    assert typed_access_context.handed_back is typed_access_context.stored_before


@then('bus "zone_1" is found by its class')
def then_the_bus_is_found_by_its_class(typed_access_context: TypedAccessContext) -> None:
    assert isinstance(_network_of(typed_access_context).find_component(Bus, _BUS), Bus)


@then('bus "zone_1" is found by its class with a v_nom of 400')
def then_the_bus_has_the_replacement_v_nom(typed_access_context: TypedAccessContext) -> None:
    found = _network_of(typed_access_context).find_component(Bus, _BUS)
    assert found is not None and found.v_nom == _REPLACEMENT_V_NOM


@then("the attach is refused as a duplicate")
def then_the_attach_is_refused(typed_access_context: TypedAccessContext) -> None:
    assert [type(error) for error in typed_access_context.errors] == [DuplicateComponentError]


@then("the detach answers nothing")
def then_the_detach_answers_nothing(typed_access_context: TypedAccessContext) -> None:
    assert typed_access_context.handed_back is None


@then("the displaced component is a plain model")
def then_the_displaced_component_is_plain(typed_access_context: TypedAccessContext) -> None:
    displaced = typed_access_context.stored_before
    assert displaced is not None and not isinstance(displaced, Bus)
