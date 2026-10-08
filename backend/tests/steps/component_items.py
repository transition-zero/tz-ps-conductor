"""The steps here share ``lifecycle_context`` with api_lifecycle.py and record version ids
in network_versions.py's ``versions_context``."""

from __future__ import annotations

from typing import Any

from pytest_bdd import parsers, then, when

from tests.steps.api_client import components_url, get, network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext


@when(parsers.parse('"{path}" of "{project}"/"{network}" is read'))
def _(lifecycle_context: LifecycleContext, path: str, project: str, network: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), components_url(path, project, network)
    )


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


@then(parsers.parse('the component read is bus "{name}"'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    component: Any = _body(lifecycle_context)["component"]
    assert (component["component_type"], component["name"]) == ("Bus", name), component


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
