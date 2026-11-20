from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from urllib.parse import unquote

import pytest
from httpx import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext
from tests.support.api_client import components_url, get, network_url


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


@then("the type's list holds it")
def _(component_lookup_context: ComponentLookupContext) -> None:
    assert component_lookup_context.found is not None, "the type's list holds no such component"


@when(parsers.parse('the version the body reports is remembered as "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    versions_context.by_label[label] = _body(lifecycle_context)["version_id"]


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
