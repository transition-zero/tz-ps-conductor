from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field

import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentModel
from tz_ps_pypsa.models import Bus

from tz_ps_composer.errors import UnknownComponentError
from tz_ps_composer.network import Network


class _ForeignComponent(ComponentModel):
    """A component from a framework that is not PyPSA."""

    component_type: str = "Technology"


@dataclass
class TypedAccessContext:
    network: Network | None = None
    found: ComponentModel | None = None
    errors: list[Exception] = field(default_factory=list)


@pytest.fixture
def typed_access_context() -> TypedAccessContext:
    return TypedAccessContext()


_LOOKUPS: dict[str, Callable[[Network, str], ComponentModel | None]] = {
    "its class": lambda network, name: network.get(Bus, name),
    "its type name": lambda network, name: network.get("Bus", name),
}

_IS_EXPECTED_TO_FIND = {"does not find": False, "finds": True}


def _network_of(context: TypedAccessContext) -> Network:
    assert context.network is not None
    return context.network


@given('a PyPSA network whose bus "zone_1" is stored as a plain component model')
def given_a_bus_stored_as_a_plain_model(typed_access_context: TypedAccessContext) -> None:
    network = Network(name="typed-access", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    # The components setter is the only route that skips framework parsing, which is
    # how the PyPSA importer leaves a row it could not build as a plain ComponentModel.
    network.components = [ComponentModel(name="zone_1", component_type="Bus")]
    typed_access_context.network = network


@given("a PyPSA network holding the two-zone example")
def given_the_two_zone_example(typed_access_context: TypedAccessContext) -> None:
    network = Network(name="typed-access", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component(Bus(name="zone_1"))
    network.add_component(Bus(name="zone_2"))
    typed_access_context.network = network


@when(parsers.parse('bus "{name}" is looked up by {form}'))
def when_the_bus_is_looked_up(
    typed_access_context: TypedAccessContext, name: str, form: str
) -> None:
    typed_access_context.found = _LOOKUPS[form](_network_of(typed_access_context), name)


@when(parsers.parse('bus "{name}" is removed by its class'))
def when_the_bus_is_removed_by_its_class(
    typed_access_context: TypedAccessContext, name: str
) -> None:
    with pytest.raises(UnknownComponentError) as raised:
        _network_of(typed_access_context).remove_component(Bus(name=name))
    typed_access_context.errors.append(raised.value)


@when("a component class of another framework is looked up")
def when_a_foreign_class_is_looked_up(typed_access_context: TypedAccessContext) -> None:
    network = _network_of(typed_access_context)
    for lookup in (
        lambda: network.get(_ForeignComponent, "t1"),
        lambda: network.of_type(_ForeignComponent),
    ):
        with pytest.raises(ValueError) as raised:
            lookup()
        typed_access_context.errors.append(raised.value)


@then(parsers.parse("the lookup {visibility} it"))
def then_the_lookup_reports(typed_access_context: TypedAccessContext, visibility: str) -> None:
    assert (typed_access_context.found is not None) is _IS_EXPECTED_TO_FIND[visibility]


@then("the removal reports no such component")
def then_the_removal_reports_no_such_component(
    typed_access_context: TypedAccessContext,
) -> None:
    assert [str(error) for error in typed_access_context.errors] == [
        "no component 'zone_1' of type 'Bus'"
    ]


@then('bus "zone_1" is still attached')
def then_the_bus_is_still_attached(typed_access_context: TypedAccessContext) -> None:
    assert _network_of(typed_access_context).get("Bus", "zone_1") is not None


@then("both forms of the lookup are refused as an invalid component type")
def then_both_forms_are_refused(typed_access_context: TypedAccessContext) -> None:
    assert len(typed_access_context.errors) == 2
    assert all(
        "Invalid component type Technology" in str(error) for error in typed_access_context.errors
    )
