"""The steps here share ``lifecycle_context`` with api_lifecycle.py and record version ids
in network_versions.py's ``versions_context``."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any
from urllib.parse import unquote

import pytest
from httpx2 import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_client import components_url, get, network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext


def _as_comparable(value: Any) -> Any:
    """A curve's breakpoints are JSON keys, so ``"100"`` and ``"100.0"`` name one."""
    if isinstance(value, dict):
        return {float(key): held for key, held in value.items()}
    return value


@then(parsers.parse('the component carries "{attribute}" as {value}'))
def _(lifecycle_context: LifecycleContext, attribute: str, value: str) -> None:
    component: Any = _body(lifecycle_context)["component"]
    assert attribute in component, component
    assert _as_comparable(component[attribute]) == _as_comparable(json.loads(value)), component


@then(parsers.parse('the component carries no "{attribute}"'))
def _(lifecycle_context: LifecycleContext, attribute: str) -> None:
    component: Any = _body(lifecycle_context)["component"]
    assert attribute not in component, component


@dataclass
class ComponentLookupContext:
    found: dict[str, Any] | None = None


@pytest.fixture
def component_lookup_context() -> ComponentLookupContext:
    return ComponentLookupContext()


@when(parsers.parse('"{path}" of "{project}"/"{network}" is looked up in its type\'s list'))
def _(
    lifecycle_context: LifecycleContext,
    component_lookup_context: ComponentLookupContext,
    path: str,
    project: str,
    network: str,
) -> None:
    url_token, name = path.split("/", 1)
    name = unquote(name)
    response: Response = _client(lifecycle_context).get(
        components_url(url_token, project, network), params={"name_prefix": name}
    )
    assert response.status_code == 200, response.text
    lifecycle_context.response = response
    matching = [item for item in response.json()["items"] if item["name"] == name]
    component_lookup_context.found = matching[0] if matching else None


def _get_found(context: ComponentLookupContext) -> dict[str, Any]:
    assert context.found is not None, "the type's list holds no such component"
    return context.found


@then("the type's list holds it")
def _(component_lookup_context: ComponentLookupContext) -> None:
    _get_found(component_lookup_context)


@then("the type's list holds no such component")
def _(component_lookup_context: ComponentLookupContext) -> None:
    assert component_lookup_context.found is None, component_lookup_context.found


@then(parsers.parse('the listed component carries "{attribute}" as {value}'))
def _(component_lookup_context: ComponentLookupContext, attribute: str, value: str) -> None:
    component = _get_found(component_lookup_context)
    assert attribute in component, component
    assert _as_comparable(component[attribute]) == _as_comparable(json.loads(value)), component


@then(parsers.parse('the listed component carries no "{attribute}"'))
def _(component_lookup_context: ComponentLookupContext, attribute: str) -> None:
    component = _get_found(component_lookup_context)
    assert attribute not in component, component


@when(
    parsers.parse(
        '"{path}" of "{project}"/"{network}" is sent a {method} without following a redirect'
    )
)
def _(
    lifecycle_context: LifecycleContext, path: str, project: str, network: str, method: str
) -> None:
    lifecycle_context.response = _client(lifecycle_context).request(
        method, components_url(path, project, network), follow_redirects=False
    )


@then(parsers.parse('the Location header ends "{suffix}"'))
def _(lifecycle_context: LifecycleContext, suffix: str) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.headers["Location"].endswith(suffix)


@when(
    parsers.parse(
        'generator "{name}" on "{bus}" is posted with a p_max_pu of {first:g} then {second:g}'
    )
)
def _(
    lifecycle_context: LifecycleContext, name: str, bus: str, first: float, second: float
) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context),
        components_url("generators"),
        {"component_type": "Generator", "name": name, "bus": bus, "p_max_pu": [first, second]},
    )


@when(parsers.parse('the version the body reports is remembered as "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    versions_context.by_label[label] = _body(lifecycle_context)["version_id"]


@then(parsers.parse('the create answers bus "{name}" with no warnings'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    body: Any = _body(lifecycle_context)
    assert set(body) == {"version_id", "component", "warnings", "removed"}, body
    assert (body["component"]["component_type"], body["component"]["name"]) == ("Bus", name)
    assert body["warnings"] == []
    assert body["removed"] == []


@then(
    parsers.parse(
        'the version the body reports is the current version of network "{network}" of "{project}"'
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    reported = _body(lifecycle_context)["version_id"]
    current = get(_client(lifecycle_context), network_url(project, network)).json()["version_id"]
    assert reported == current


@then(parsers.parse('the refusal locates "{location}"'))
def _(lifecycle_context: LifecycleContext, location: str) -> None:
    errors = _body(lifecycle_context)["errors"]
    assert [error["location"] for error in errors] == [location], errors


@then(parsers.parse("the refusal locates {locations} in that order"))
def _(lifecycle_context: LifecycleContext, locations: str) -> None:
    expected = [location.strip().strip('"') for location in locations.split(",")]
    errors = _body(lifecycle_context)["errors"]
    assert [error["location"] for error in errors] == expected, errors


@then("the listing is empty")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["items"] == []
