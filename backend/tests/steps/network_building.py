from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

import pandas as pd
import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentModel
from tz_ps_pypsa.models import Bus

from tz_ps_conductor.errors import (
    ComponentNotFoundError,
    DuplicateComponentError,
    InvalidComponentAttributesError,
)
from tz_ps_conductor.network import Network

_ERRORS: dict[str, type[Exception]] = {
    "TypeError": TypeError,
    "ComponentNotFoundError": ComponentNotFoundError,
    "DuplicateComponentError": DuplicateComponentError,
    "InvalidComponentAttributesError": InvalidComponentAttributesError,
}


@dataclass
class BuildingContext:
    network: Network | None = None
    result: object = None
    errors: list[Exception] = field(default_factory=list)
    held: ComponentModel | None = None


@pytest.fixture
def building_context() -> BuildingContext:
    return BuildingContext()


def _network_of(context: BuildingContext) -> Network:
    assert context.network is not None
    return context.network


def _empty_network(name: str) -> Network:
    return Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)


def _quoted(text: str) -> list[str]:
    return re.findall(r'"([^"]*)"', text)


@given(parsers.parse('an empty PyPSA network "{name}"'))
def building_given_an_empty_network(building_context: BuildingContext, name: str) -> None:
    building_context.network = _empty_network(name)


@given(parsers.parse('a PyPSA network "{name}" holding bus "{bus}"'))
def building_given_a_network_holding_a_bus(
    building_context: BuildingContext, name: str, bus: str
) -> None:
    network = _empty_network(name)
    network.components = [Bus(name=bus)]
    building_context.network = network
    building_context.held = network.find_component("Bus", bus)


@given(
    parsers.re(
        r'a PyPSA network "(?P<name>[^"]+)" holding bus "(?P<bus>[^"]+)"'
        r" with a v_nom of (?P<v_nom>[\d.]+)"
    )
)
def building_given_a_network_holding_a_bus_with_v_nom(
    building_context: BuildingContext, name: str, bus: str, v_nom: str
) -> None:
    network = _empty_network(name)
    network.components = [Bus(name=bus, v_nom=float(v_nom))]
    building_context.network = network


@when(parsers.re(r"(?P<call>(?:net\.)?\w+\(.*\)|net\.timesteps = .+) runs$"))
def building_when_the_call_runs(building_context: BuildingContext, call: str) -> None:
    network = _network_of(building_context)
    source = call if call.startswith("net.") else f"net.{call}"
    source = source.replace('the held bus "a"', "held")
    namespace: dict[str, Any] = {
        "net": network,
        "Bus": Bus,
        "pd": pd,
        "held": building_context.held,
    }
    try:
        try:
            code = compile(source, "<step>", "eval")
        except SyntaxError:
            exec(compile(source, "<step>", "exec"), namespace)  # noqa: S102 - text from the feature file
        else:
            building_context.result = eval(code, namespace)  # noqa: S307 - text from the feature file
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        building_context.errors.append(error)


@then(parsers.parse('the chain\'s result is network "{name}" itself'))
@then(parsers.parse('the call returns network "{name}"'))
def building_then_the_call_returned_the_network(
    building_context: BuildingContext, name: str
) -> None:
    assert building_context.errors == []
    assert building_context.result is _network_of(building_context)
    assert _network_of(building_context).name == name


@then(parsers.parse('the call hands back bus "{name}"'))
def building_then_the_call_handed_back_the_bus(
    building_context: BuildingContext, name: str
) -> None:
    assert isinstance(building_context.result, Bus)
    assert building_context.result.name == name
    assert building_context.result is building_context.held


@then("the call answers nothing")
@then("the call answers None")
def building_then_the_call_answers_none(building_context: BuildingContext) -> None:
    assert building_context.errors == []
    assert building_context.result is None


@then(
    parsers.re(
        r"the call raises (?P<error_name>\w+)(?: naming \"(?P<subject>[^\"]+)\")?(?:, not \w+)?$"
    )
)
def building_then_the_call_raises(
    building_context: BuildingContext, error_name: str, subject: str | None
) -> None:
    assert len(building_context.errors) == 1
    error = building_context.errors[0]
    assert type(error) is _ERRORS[error_name]
    if subject is not None:
        assert subject in str(error)


@then(parsers.re(r'network "(?P<name>[^"]+)" has the timesteps (?P<labels>.+)'))
def building_then_the_network_has_the_timesteps(
    building_context: BuildingContext, name: str, labels: str
) -> None:
    assert _network_of(building_context).timesteps == tuple(_quoted(labels))


@then(
    parsers.re(
        r'network "(?P<name>[^"]+)" holds bus "(?P<bus>[^"]+)" and generator "(?P<gen>[^"]+)"'
        r' on bus "(?P=bus)" with a p_nom of (?P<p_nom>[\d.]+)'
    )
)
def building_then_the_network_holds_a_bus_and_a_generator(
    building_context: BuildingContext, name: str, bus: str, gen: str, p_nom: str
) -> None:
    network = _network_of(building_context)
    generator = network.find_component("Generator", gen)
    assert network.find_component("Bus", bus) is not None
    assert generator is not None
    assert generator.model_dump()["bus"] == bus
    assert generator.model_dump()["p_nom"] == float(p_nom)


@then(
    parsers.re(
        r'network "(?P<name>[^"]+)" holds (?:one )?bus,? "(?P<bus>[^"]+)",?'
        r" with a v_nom of (?P<v_nom>[\d.]+)"
    )
)
def building_then_the_network_holds_the_bus(
    building_context: BuildingContext, name: str, bus: str, v_nom: str
) -> None:
    network = _network_of(building_context)
    assert [b.name for b in network.list_components("Bus")] == [bus]
    held = network.find_component(Bus, bus)
    assert held is not None
    assert held.v_nom == float(v_nom)


@then(parsers.parse('bus "{bus}" still has a v_nom of {v_nom:g}'))
def building_then_the_bus_still_has_its_v_nom(
    building_context: BuildingContext, bus: str, v_nom: float
) -> None:
    held = _network_of(building_context).find_component(Bus, bus)
    assert held is not None
    assert held.v_nom == v_nom


@then(parsers.parse('network "{name}" holds no {component_type} "{component}"'))
def building_then_the_network_holds_no_named_component(
    building_context: BuildingContext, name: str, component_type: str, component: str
) -> None:
    assert (
        _network_of(building_context).find_component(component_type.capitalize(), component) is None
    )


@then(parsers.parse('network "{name}" no longer holds bus "{bus}"'))
def building_then_the_network_no_longer_holds_the_bus(
    building_context: BuildingContext, name: str, bus: str
) -> None:
    assert _network_of(building_context).find_component("Bus", bus) is None


@then(parsers.parse('network "{name}" holds no bus'))
def building_then_the_network_holds_no_bus(building_context: BuildingContext, name: str) -> None:
    assert _network_of(building_context).list_components("Bus") == []


@then(parsers.parse('network "{name}" still holds no components'))
def building_then_the_network_holds_no_components(
    building_context: BuildingContext, name: str
) -> None:
    assert _network_of(building_context).components == ()


@then(
    parsers.parse(
        'network "{name}" holds transformer "{transformer}" with bus0 "{bus0}" and bus1 "{bus1}"'
    )
)
def building_then_the_network_holds_the_transformer(
    building_context: BuildingContext, name: str, transformer: str, bus0: str, bus1: str
) -> None:
    held = _network_of(building_context).find_component("Transformer", transformer)
    assert held is not None
    assert held.model_dump()["bus0"] == bus0
    assert held.model_dump()["bus1"] == bus1
