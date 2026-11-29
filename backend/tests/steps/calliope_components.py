from __future__ import annotations

import importlib.metadata
import json
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote

import pytest
import tz_ps_calliope  # noqa: F401  (registers the framework, as discovery would)
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_models.framework import Framework

from tests.steps.api_client import (
    PROJECT,
    build_client,
    components_url,
    create_network,
    create_project,
    delete,
    get,
    network_url,
    post,
    put,
)
from tests.steps.api_lifecycle import LifecycleContext
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import (
    FRAMEWORK_ENTRY_POINT_GROUP,
    get_evaluation_lock,
    get_series_staging_space,
    get_warehouse,
)

FRAMEWORK = "calliope"

URL_TOKENS = {"Global": "globals", "Node": "nodes", "Tech": "techs", "TechNode": "tech_nodes"}

TIMESTEPS = tuple(f"2005-01-01 {hour:02d}:00" for hour in range(24)) + tuple(
    f"2005-01-02 {hour:02d}:00" for hour in range(24)
)

# The notebook's two-region model: a gas plant in region1 serving demand in region2 over
# one transmission line, so ac has no TechNode.
NOTEBOOK_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Global", "name": "global", "objective": "min_cost_optimisation"},
    {"component_type": "Node", "name": "region1", "latitude": 40.0, "longitude": -2.0},
    {"component_type": "Node", "name": "region2", "latitude": 40.0, "longitude": 1.0},
    {
        "component_type": "Tech",
        "name": "ccgt",
        "base_tech": "supply",
        "carrier_out[carriers=power]": True,
        "flow_out_eff": 0.5,
        "cost_flow_cap[costs=monetary]": 750.0,
        "cost_flow_out[costs=monetary]": 0.02,
    },
    {
        "component_type": "Tech",
        "name": "demand_power",
        "base_tech": "demand",
        "carrier_in[carriers=power]": True,
    },
    {
        "component_type": "Tech",
        "name": "ac",
        "base_tech": "transmission",
        "carrier_in[carriers=power]": True,
        "carrier_out[carriers=power]": True,
        "link_from": "region1",
        "link_to": "region2",
        "flow_cap_max": 10000.0,
    },
    {
        "component_type": "TechNode",
        "name": "ccgt@region1",
        "tech": "ccgt",
        "node": "region1",
        "flow_cap_max": 30000.0,
    },
    {
        "component_type": "TechNode",
        "name": "demand_power@region2",
        "tech": "demand_power",
        "node": "region2",
        "sink_use_equals": 1000.0,
    },
)

# What each type needs before the attribute under test is checked, so a refusal names
# that attribute and nothing else.
_REQUIRED_BY_TYPE: dict[str, dict[str, Any]] = {
    "Tech": {"base_tech": "supply"},
    "TechNode": {"tech": "ccgt", "node": "region1"},
}


@dataclass
class CalliopeContext:
    responses: list[Response] = field(default_factory=list)
    version_before: str | None = None


@pytest.fixture
def calliope_context() -> CalliopeContext:
    return CalliopeContext()


def _client(context: LifecycleContext) -> Any:
    assert context.client is not None, "no API has been started"
    return context.client


def _start_api(context: LifecycleContext) -> None:
    if context.client is None:
        context.client = build_client(context.stack)


def _start_network(context: LifecycleContext, timesteps: tuple[str, ...] = ()) -> None:
    _start_api(context)
    assert create_project(_client(context)).status_code == 201
    created = create_network(_client(context), framework=FRAMEWORK, timesteps=timesteps)
    assert created.status_code == 201, created.json()


def _write(context: LifecycleContext, body: dict[str, Any]) -> Response:
    url = components_url(URL_TOKENS[body["component_type"]])
    response = post(_client(context), url, body)
    context.response = response
    return response


def _write_all(context: LifecycleContext, bodies: tuple[dict[str, Any], ...]) -> None:
    for body in bodies:
        written = _write(context, body)
        assert written.status_code == 201, written.json()


def _series_url(token: str, attribute: str, component: str) -> str:
    return f"{network_url()}/series/{token}/{attribute}/{component}"


def _read_version(context: LifecycleContext) -> str:
    version: str = get(_client(context), network_url()).json()["version_id"]
    return version


def _get_listed(context: LifecycleContext, token: str, name: str) -> dict[str, Any]:
    listed = get(_client(context), f"{components_url(token)}?name_prefix={quote(name)}").json()
    (held,) = [item for item in listed["items"] if item["name"] == name]
    found: dict[str, Any] = held
    return found


def _send_batch(context: LifecycleContext, operations: list[dict[str, Any]]) -> None:
    context.response = post(
        _client(context), f"{network_url()}/components:batch", {"operations": operations}
    )


def _list_held_names(context: LifecycleContext) -> set[str]:
    return {
        item["name"]
        for token in URL_TOKENS.values()
        for item in get(_client(context), components_url(token)).json()["items"]
    }


def _find_error(context: LifecycleContext, location: str) -> dict[str, Any]:
    errors: list[dict[str, Any]] = _problem(context)["errors"]
    matching = [error for error in errors if error["location"] == location]
    assert matching, errors
    return matching[0]


def _problem(context: LifecycleContext) -> dict[str, Any]:
    assert context.response is not None, "no request has been sent"
    body: dict[str, Any] = context.response.json()
    return body


@given("a deployment with the calliope extra installed")
def _(lifecycle_context: LifecycleContext) -> None:
    installed = {
        entry_point.value: entry_point
        for entry_point in importlib.metadata.entry_points(group=FRAMEWORK_ENTRY_POINT_GROUP)
    }
    assert "tz_ps_calliope:CalliopeFramework" in installed, sorted(installed)
    Framework.register(installed["tz_ps_calliope:CalliopeFramework"].load()())
    _start_api(lifecycle_context)


@given("a project")
def _(lifecycle_context: LifecycleContext) -> None:
    _start_api(lifecycle_context)
    assert create_project(_client(lifecycle_context)).status_code == 201


@given("a Calliope network")
def _(lifecycle_context: LifecycleContext) -> None:
    _start_network(lifecycle_context)


@given("an empty Calliope network with 48 hourly timesteps")
def _(lifecycle_context: LifecycleContext) -> None:
    _start_network(lifecycle_context, TIMESTEPS)


@given(parsers.parse('a Calliope network with Node "{node}" and 48 timesteps'))
def _(lifecycle_context: LifecycleContext, node: str) -> None:
    _start_network(lifecycle_context, TIMESTEPS)
    _write_all(lifecycle_context, ({"component_type": "Node", "name": node},))


@given(parsers.parse('a Calliope network with 48 timesteps and TechNode "{tech}@{node}"'))
def _(lifecycle_context: LifecycleContext, tech: str, node: str) -> None:
    _start_network(lifecycle_context, TIMESTEPS)
    _write_all(
        lifecycle_context,
        (
            {"component_type": "Node", "name": node},
            {"component_type": "Tech", "name": tech, "base_tech": "supply"},
            {"component_type": "TechNode", "name": f"{tech}@{node}", "tech": tech, "node": node},
        ),
    )


@given(parsers.re(r'a Calliope network holding (?P<globals>no Global|Global "global")$'))
def _(lifecycle_context: LifecycleContext, globals: str) -> None:
    _start_network(lifecycle_context)
    if globals != "no Global":
        _write_all(lifecycle_context, ({"component_type": "Global", "name": "global"},))


@given(
    parsers.parse(
        'a Calliope network with Nodes "{first}" and "{second}", supply Tech "{supply}" and '
        'transmission Tech "{link}" from "{link_from}" to "{link_to}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    first: str,
    second: str,
    supply: str,
    link: str,
    link_from: str,
    link_to: str,
) -> None:
    _start_network(lifecycle_context)
    transmission = {"base_tech": "transmission", "link_from": link_from, "link_to": link_to}
    _write_all(
        lifecycle_context,
        (
            {"component_type": "Node", "name": first},
            {"component_type": "Node", "name": second},
            {"component_type": "Tech", "name": supply, "base_tech": "supply"},
            {"component_type": "Tech", "name": link, **transmission},
        ),
    )


@given(parsers.parse('a Calliope network with Node "{node}" and no Tech'))
def _(lifecycle_context: LifecycleContext, node: str) -> None:
    _start_network(lifecycle_context)
    _write_all(lifecycle_context, ({"component_type": "Node", "name": node},))


@given(parsers.parse('a Calliope network with Global "{name}" holding ensure_feasibility {held}'))
def _(lifecycle_context: LifecycleContext, name: str, held: str) -> None:
    _start_network(lifecycle_context)
    body = {"component_type": "Global", "name": name, "ensure_feasibility": json.loads(held)}
    _write_all(lifecycle_context, (body,))


@given("the notebook network")
def _(lifecycle_context: LifecycleContext) -> None:
    _start_network(lifecycle_context, TIMESTEPS)
    _write_all(lifecycle_context, NOTEBOOK_COMPONENTS)


@when("a client lists the frameworks")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), "/api/frameworks")


@when("a client gets /frameworks/calliope/component-types")
def _(lifecycle_context: LifecycleContext) -> None:
    _start_api(lifecycle_context)
    url = "/api/frameworks/calliope/component-types"
    lifecycle_context.response = get(_client(lifecycle_context), url)


@when(parsers.parse('a client creates a network with framework "{framework}" and no components'))
def _(lifecycle_context: LifecycleContext, framework: str) -> None:
    lifecycle_context.response = create_network(_client(lifecycle_context), framework=framework)


@when(
    "a client writes Global, region1, region2, ccgt, demand_power, ac, ccgt@region1 and "
    "demand_power@region2 in that order, one request each"
)
def _(lifecycle_context: LifecycleContext, calliope_context: CalliopeContext) -> None:
    calliope_context.responses = [_write(lifecycle_context, body) for body in NOTEBOOK_COMPONENTS]


@when(
    parsers.parse(
        'a client writes Tech "{name}" with base_tech "{base_tech}" and "{attribute}" {value:g}'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    calliope_context: CalliopeContext,
    name: str,
    base_tech: str,
    attribute: str,
    value: float,
) -> None:
    body = {"component_type": "Tech", "name": name, "base_tech": base_tech, attribute: value}
    calliope_context.responses.append(_write(lifecycle_context, body))


@when(
    parsers.parse(
        'a client writes TechNode "{tech}@{node}" with a {length:d}-value series on "{attribute}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    calliope_context: CalliopeContext,
    tech: str,
    node: str,
    length: int,
    attribute: str,
) -> None:
    name = f"{tech}@{node}"
    body = {"component_type": "TechNode", "name": name, "tech": tech, "node": node}
    calliope_context.responses.append(_write(lifecycle_context, body))
    values = [float(index) for index in range(length)]
    url = _series_url("tech_nodes", attribute, name)
    calliope_context.responses.append(put(_client(lifecycle_context), url, {"values": values}))


@when(
    parsers.parse(
        'a client writes Tech "{name}" with base_tech "{base_tech}" and {attribute} = {value}'
    )
)
def _(
    lifecycle_context: LifecycleContext, name: str, base_tech: str, attribute: str, value: str
) -> None:
    body = {"component_type": "Tech", "name": name, "base_tech": base_tech}
    _write(lifecycle_context, {**body, attribute: json.loads(value)})


@when(
    parsers.parse(
        'a client PUTs a {length:d}-value series on the series item "{token}"/"{attribute}"/'
        '"{component}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, length: int, token: str, attribute: str, component: str
) -> None:
    values = [float(index) for index in range(length)]
    url = _series_url(token, attribute, component)
    lifecycle_context.response = put(_client(lifecycle_context), url, {"values": values})


@when(parsers.parse('a client writes {component_type} "{name}" with "{attribute}" = 1.0'))
def _(lifecycle_context: LifecycleContext, component_type: str, name: str, attribute: str) -> None:
    required = _REQUIRED_BY_TYPE.get(component_type, {})
    body = {"component_type": component_type, "name": name, **required, attribute: 1.0}
    _write(lifecycle_context, body)


@when(parsers.parse('a client writes Global "{name}"'))
def _(lifecycle_context: LifecycleContext, calliope_context: CalliopeContext, name: str) -> None:
    calliope_context.version_before = _read_version(lifecycle_context)
    _write(lifecycle_context, {"component_type": "Global", "name": name})


@when(parsers.parse('a client writes TechNode "{name}" with tech "{tech}" and node "{node}"'))
def _(lifecycle_context: LifecycleContext, name: str, tech: str, node: str) -> None:
    _write(
        lifecycle_context, {"component_type": "TechNode", "name": name, "tech": tech, "node": node}
    )


@when(parsers.parse("a client updates {token}/{name} with ensure_feasibility {value}"))
def _(
    lifecycle_context: LifecycleContext,
    calliope_context: CalliopeContext,
    token: str,
    name: str,
    value: str,
) -> None:
    calliope_context.version_before = _read_version(lifecycle_context)
    body = {"ensure_feasibility": json.loads(value)}
    _send_batch(lifecycle_context, [{"op": "update", "type": token, "name": name, "body": body}])


@when(parsers.parse("a client deletes {token}/{name} with cascade=true"))
def _(lifecycle_context: LifecycleContext, token: str, name: str) -> None:
    url = f"{components_url(token)}/{name}?cascade=true"
    lifecycle_context.response = delete(_client(lifecycle_context), url)
    assert lifecycle_context.response.status_code == 200, lifecycle_context.response.json()


@when(parsers.parse('a client renames Tech "{old}" to "{new}" on its own'))
def _(lifecycle_context: LifecycleContext, old: str, new: str) -> None:
    _send_batch(
        lifecycle_context, [{"op": "update", "type": "techs", "name": old, "body": {"name": new}}]
    )


@when(
    parsers.parse(
        'a client renames Tech "{old}" to "{new}" with "{old_node}" renamed to "{new_node}" '
        "in one components:batch"
    )
)
def _(
    lifecycle_context: LifecycleContext, old: str, new: str, old_node: str, new_node: str
) -> None:
    _send_batch(
        lifecycle_context,
        [
            {"op": "update", "type": "techs", "name": old, "body": {"name": new}},
            {"op": "update", "type": "tech_nodes", "name": old_node, "body": {"name": new_node}},
        ],
    )


@then(parsers.parse("the response is {status:d}"))
def _(lifecycle_context: LifecycleContext, status: int) -> None:
    assert lifecycle_context.response is not None, "no request has been sent"
    assert lifecycle_context.response.status_code == status, lifecycle_context.response.json()


@then("validate() on the stored network reports no problem")
def _() -> None:
    project = Project.build_factory(
        get_warehouse(), get_series_staging_space(), get_evaluation_lock()
    ).get(PROJECT)
    project.get_network("baseline").validate()


@then(
    "the response lists Global, Node, TechNode and Tech, in url token order "
    "(globals, nodes, tech_nodes, techs)"
)
def _(lifecycle_context: LifecycleContext) -> None:
    items = _problem(lifecycle_context)["items"]
    assert [(item["component_type"], item["url_token"]) for item in items] == [
        ("Global", "globals"),
        ("Node", "nodes"),
        ("TechNode", "tech_nodes"),
        ("Tech", "techs"),
    ]


@then(parsers.parse("every request succeeds"))
def _(calliope_context: CalliopeContext) -> None:
    refused = [response.json() for response in calliope_context.responses if response.is_error]
    assert refused == []
    assert len(calliope_context.responses) == len(NOTEBOOK_COMPONENTS)


@then(
    parsers.parse(
        'the network holds a Tech "{tech}" with base_tech "{base_tech}" and no TechNode whose '
        'tech is "{same}"'
    )
)
def _(lifecycle_context: LifecycleContext, tech: str, base_tech: str, same: str) -> None:
    client = _client(lifecycle_context)
    held = _get_listed(lifecycle_context, "techs", tech)
    tech_nodes = get(client, components_url("tech_nodes")).json()["items"]
    assert held["base_tech"] == base_tech
    assert [node["name"] for node in tech_nodes if node["tech"] == same] == []
    assert len(tech_nodes) == 2


@then("both requests succeed")
def _(calliope_context: CalliopeContext) -> None:
    refused = [response.json() for response in calliope_context.responses if response.is_error]
    assert refused == []
    assert len(calliope_context.responses) == 3


@then(parsers.parse('reading "{name}" answers "{attribute}" {value:g}'))
def _(lifecycle_context: LifecycleContext, name: str, attribute: str, value: float) -> None:
    held = _get_listed(lifecycle_context, "techs", name)
    assert held[attribute] == value, held


@then(parsers.parse('the response is {status:d} with problem type "{slug}" naming {attribute}'))
def _(lifecycle_context: LifecycleContext, status: int, slug: str, attribute: str) -> None:
    named = attribute.strip('"')
    problem = _problem(lifecycle_context)
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == status, problem
    assert problem["type"] == f"/problems/{slug}", problem
    located = [error["location"] for error in problem["errors"]]
    assert any(named in location for location in located), problem


# A reason wrapped whole in quotes is network_timesteps' step; step wordings share one
# namespace, so this one must not match it.
@then(parsers.re(r'the problem detail says (?P<reason>(?!".*"$).+)$'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    problem = _problem(lifecycle_context)
    assert reason in problem["detail"], problem


@then(
    parsers.parse('the response is {status:d} with problem type "{slug}" located at "{location}"')
)
def _(lifecycle_context: LifecycleContext, status: int, slug: str, location: str) -> None:
    problem = _problem(lifecycle_context)
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == status, problem
    assert problem["type"] == f"/problems/{slug}", problem
    _find_error(lifecycle_context, location)


@then(parsers.re(r'the response is 422 "(?P<slug>[^"]+)" located at "(?P<location>[^"]+)"$'))
def _(lifecycle_context: LifecycleContext, slug: str, location: str) -> None:
    problem = _problem(lifecycle_context)
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == 422, problem
    assert problem["type"] == f"/problems/{slug}", problem
    _find_error(lifecycle_context, location)


@then(
    parsers.re(
        r'the response is 200, and the new version holds "(?P<name>[^"]+)" '
        r'with tech "(?P<tech>[^"]+)"$'
    )
)
def _(lifecycle_context: LifecycleContext, name: str, tech: str) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == 200, lifecycle_context.response.json()
    held = _get_listed(lifecycle_context, "tech_nodes", name)
    assert held["tech"] == tech, held


@then("no version is written")
def _(lifecycle_context: LifecycleContext, calliope_context: CalliopeContext) -> None:
    assert calliope_context.version_before is not None
    assert _read_version(lifecycle_context) == calliope_context.version_before


@then(parsers.parse('that problem\'s message names "{fragment}"'))
def _(lifecycle_context: LifecycleContext, fragment: str) -> None:
    (error,) = _problem(lifecycle_context)["errors"]
    assert fragment in error["message"], error


@then(parsers.parse("the new version's {component_type} holds ensure_feasibility {value}"))
def _(
    lifecycle_context: LifecycleContext,
    calliope_context: CalliopeContext,
    component_type: str,
    value: str,
) -> None:
    assert _read_version(lifecycle_context) != calliope_context.version_before
    url = components_url(URL_TOKENS[component_type])
    (held,) = get(_client(lifecycle_context), url).json()["items"]
    assert held["ensure_feasibility"] is json.loads(value), held


@then(parsers.parse('the new version holds no "{tech_node}" and no Tech "{tech}"'))
def _(lifecycle_context: LifecycleContext, tech_node: str, tech: str) -> None:
    held = _list_held_names(lifecycle_context)
    assert tech_node not in held, held
    assert tech not in held, held


@then(parsers.parse('it holds "{first}", "{second}" and "{third}"'))
def _(lifecycle_context: LifecycleContext, first: str, second: str, third: str) -> None:
    assert {first, second, third} <= _list_held_names(lifecycle_context)


@then("validate() reports no problem")
def _() -> None:
    project = Project.build_factory(
        get_warehouse(), get_series_staging_space(), get_evaluation_lock()
    ).get(PROJECT)
    project.get_network("baseline").validate()
