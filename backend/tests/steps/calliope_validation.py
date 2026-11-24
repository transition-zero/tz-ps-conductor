from __future__ import annotations

import json
import re
from typing import Any, cast

from pytest_bdd import given, parsers, then, when
from tz_ps_models import InvalidNetworkValuesError
from tz_ps_runner import Runner

from tests.steps.network_validation import ValidationContext
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_FRAMEWORK = "calliope"
_PROJECT = "calliope"
_NETWORK = "baseline"

_PIECE = re.compile(r'(?P<names>.+?) (?P<value>"[^"]*"|[\d.]+)')
_PLACEMENT = re.compile(r'(?P<value>[\d.]+) on (?P<type>\w+)(?: "(?P<name>[^"]+)")?')


def _network_of(context: ValidationContext) -> Network:
    assert context.network is not None
    return context.network


def _build_network(*, saved: bool = False) -> Network:
    network = Network(name=_NETWORK, framework=_FRAMEWORK)
    if saved:
        Project.create(_PROJECT)
        network.project_name = _PROJECT
    return network


def _parse_attributes(text: str) -> dict[str, Any]:
    """Reads 'base_tech "supply", link_from and link_to "region1", "x[a=b]" 1.0'."""
    attributes: dict[str, Any] = {}
    for piece in text.split(", "):
        matched = _PIECE.fullmatch(piece)
        assert matched is not None, piece
        value = json.loads(matched.group("value"))
        for name in matched.group("names").split(" and "):
            attributes[name.strip('"')] = value
    return attributes


def _place(network: Network, component_type: str, name: str, attribute: str, value: Any) -> None:
    held = network.find_component(component_type, name)
    if held is None:
        tech, _, node = name.partition("@")
        extra = {"tech": tech, "node": node} if component_type == "TechNode" else {}
        network.add_component(component_type, name, **extra, **{attribute: value})
    else:
        network.update_component(component_type, name, set={attribute: value})


def _problems(context: ValidationContext) -> tuple[Any, ...]:
    assert isinstance(context.error, InvalidNetworkValuesError), repr(context.error)
    return context.error.problems


def _names(problem: Any, component: str) -> bool:
    return problem.name == component or f'"{component}"' in problem.message


@given(
    parsers.re(
        r'a Calliope Network in Python holding TechNode "(?P<name>[^"]+)" '
        r'whose tech "(?P<tech>[^"]+)" does not exist$'
    )
)
def _(validation_context: ValidationContext, name: str, tech: str) -> None:
    network = _build_network(saved=True)
    node = name.split("@")[1]
    network.add_component("Node", node)
    network.save(title="first")
    network.add_component("TechNode", name, tech=tech, node=node)
    validation_context.network = network


@given(parsers.re(r'a Calliope network with Nodes "(?P<first>[^"]+)" and "(?P<second>[^"]+)"$'))
def _(validation_context: ValidationContext, first: str, second: str) -> None:
    network = _build_network()
    network.add_component("Node", first)
    network.add_component("Node", second)
    validation_context.network = network


@given(parsers.re(r'a Calliope network whose Global has math "(?P<math>[^"]+)"$'))
def _(validation_context: ValidationContext, math: str) -> None:
    network = _build_network()
    network.add_component("Global", "global", math=math)
    validation_context.network = network


@given(
    parsers.re(r'a Tech "(?P<name>[^"]+)" holding (?P<attribute>"[^"]+"|\w+) (?P<value>[\d.]+)$')
)
def _(validation_context: ValidationContext, name: str, attribute: str, value: str) -> None:
    held = {attribute.strip('"'): float(value)}
    _network_of(validation_context).add_component("Tech", name, base_tech="supply", **held)


@given(
    parsers.re(
        r'Tech "(?P<tech>[^"]+)" with (?P<tech_attribute>"[^"]+"|\w+) (?P<tech_value>[\d.]+) '
        r'and TechNode "(?P<tech_node>[^"]+)" with (?P<node_attribute>"[^"]+"|\w+) '
        r"(?P<node_value>[\d.]+)$"
    )
)
def _(
    validation_context: ValidationContext,
    tech: str,
    tech_attribute: str,
    tech_value: str,
    tech_node: str,
    node_attribute: str,
    node_value: str,
) -> None:
    network = _build_network()
    network.add_component("Node", tech_node.split("@")[1])
    network.add_component("Tech", tech, base_tech="supply")
    _place(network, "Tech", tech, tech_attribute.strip('"'), float(tech_value))
    _place(network, "TechNode", tech_node, node_attribute.strip('"'), float(node_value))
    validation_context.network = network


@given(
    parsers.re(
        r"(?P<family>[a-z_]+) is "
        r'(?P<first>[\d.]+ on (?:Global|Node|Tech|TechNode)(?: "[^"]+")?) and '
        r'(?P<second>[\d.]+ on (?:Global|Node|Tech|TechNode)(?: "[^"]+")?)$'
    )
)
def _(validation_context: ValidationContext, family: str, first: str, second: str) -> None:
    network = _build_network()
    network.add_component("Node", "region1")
    network.add_component("Tech", "ccgt", base_tech="supply")
    for placement in (first, second):
        matched = _PLACEMENT.fullmatch(placement)
        assert matched is not None, placement
        name = matched.group("name") or "global"
        _place(network, matched.group("type"), name, family, float(matched.group("value")))
    validation_context.network = network


@given("a Calliope network that breaks five whole-network checks once each")
def _(validation_context: ValidationContext) -> None:
    network = _build_network()
    network.add_component("Global", "settings")
    network.add_component("Node", "region1", flow_out_eff=0.9)
    network.add_component("Tech", "ccgt", base_tech="supply", flow_cap_max=100.0, flow_out_eff=0.5)
    network.add_component(
        "TechNode",
        "ccgt-region1",
        tech="ccgt",
        node="region1",
        **{"flow_cap_max[carriers=power]": 50.0},
    )
    network.add_component("Tech", "demand", base_tech="demand", link_from="region1")
    validation_context.network = network


@when(parsers.re(r"(?P<operation>validate|save|solve)\(\) is called$"))
def _(validation_context: ValidationContext, operation: str) -> None:
    network = _network_of(validation_context)
    try:
        if operation == "validate":
            network.validate()
        elif operation == "save":
            network.save(title="x")
        else:
            network.solve(runner=cast(Runner, validation_context.runner))
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        validation_context.error = error


@when(parsers.re(r'validate\(\) runs with Tech "(?P<name>[^"]+)" holding (?P<attributes>.+)$'))
def _(validation_context: ValidationContext, name: str, attributes: str) -> None:
    network = _network_of(validation_context)
    network.add_component("Tech", name, **_parse_attributes(attributes))
    try:
        network.validate()
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        validation_context.error = error


@then(
    parsers.re(
        r'InvalidNetworkValuesError names "(?P<name>[^"]+)", "(?P<attribute>[^"]+)" '
        r'and "(?P<fragment>[^"]+)"$'
    )
)
def _(validation_context: ValidationContext, name: str, attribute: str, fragment: str) -> None:
    (problem,) = _problems(validation_context)
    assert (problem.name, problem.attribute) == (name, attribute), problem
    assert fragment in problem.message, problem


@then("no version is written and no run is submitted")
def _(validation_context: ValidationContext) -> None:
    assert len(Project.get(_PROJECT).list_versions(_NETWORK)) == 1
    assert validation_context.runner.submitted == []


@then(parsers.re(r'the error names Tech "(?P<name>[^"]+)" and (?P<attribute>[^"]+)$'))
def _(validation_context: ValidationContext, name: str, attribute: str) -> None:
    located = [(p.component_type, p.name, p.attribute) for p in _problems(validation_context)]
    assert located == [("Tech", name, attribute)], _problems(validation_context)


@then(
    parsers.re(
        r'the error names (?P<name>[\w@]+) "(?P<attribute>[^"]+)"'
        r'(?: and "(?P<fragment>[^"]+)")?$'
    )
)
def _(
    validation_context: ValidationContext, name: str, attribute: str, fragment: str | None
) -> None:
    (problem,) = _problems(validation_context)
    assert (problem.name, problem.attribute) == (name, attribute), problem
    assert fragment is None or f'"{fragment}"' in problem.message, problem


@then(
    parsers.re(
        r'the error names "(?P<first>[^"]+)" "(?P<first_attribute>[^"]+)" and '
        r'"(?P<second>[^"]+)" "(?P<second_attribute>[^"]+)"$'
    )
)
def _(
    validation_context: ValidationContext,
    first: str,
    first_attribute: str,
    second: str,
    second_attribute: str,
) -> None:
    (problem,) = _problems(validation_context)
    pairs = {(first, first_attribute), (second, second_attribute)}
    assert (problem.name, problem.attribute) in pairs, problem
    ((other, other_attribute),) = pairs - {(problem.name, problem.attribute)}
    assert f'"{other}"' in problem.message, problem
    assert f'"{other_attribute}"' in problem.message, problem


@then("no problem is reported")
def _(validation_context: ValidationContext) -> None:
    assert validation_context.error is None, repr(validation_context.error)


@then(
    parsers.re(
        r'the error names family "(?P<family>[^"]+)", (?P<first>[\w@]+) and (?P<second>[\w@]+)$'
    )
)
def _(validation_context: ValidationContext, family: str, first: str, second: str) -> None:
    (problem,) = _problems(validation_context)
    assert f'"{family}"' in problem.message, problem
    assert _names(problem, first), problem
    assert _names(problem, second), problem


@then("one InvalidNetworkValuesError holds exactly five problems, one per rule")
def _(validation_context: ValidationContext) -> None:
    assert [problem.location for problem in _problems(validation_context)] == [
        "Global.settings.name",
        "Tech.ccgt.flow_out_eff",
        "Tech.demand.link_from",
        "TechNode.ccgt-region1.flow_cap_max[carriers=power]",
        "TechNode.ccgt-region1.name",
    ]
