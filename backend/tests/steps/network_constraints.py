from __future__ import annotations

import json
from typing import Any

import pytest
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentModel, ComponentType, Framework

from tests.steps.api_client import (
    create_network,
    create_project,
    get,
    network_url,
    networks_url,
    post,
    put,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext
from tests.support.stub_frameworks import DeclaringFramework


def _constraints_url(project: str = "acme", network: str = "baseline") -> str:
    return f"{network_url(project, network)}/constraints"


class _PlainFramework(DeclaringFramework):
    def __init__(self, name: str) -> None:
        super().__init__(name, (ComponentType(name="Bus", url_token="buses", framework_name=name),))

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel.model_validate(data)


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" on a stub framework "{framework}" '
        "that takes no constraints"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    project: str,
    network: str,
    framework: str,
) -> None:
    stub = _PlainFramework(framework)
    installed = {item.normalised_name: item for item in Framework.list_frameworks()}
    monkeypatch.setattr(
        "tz_ps_models.framework._frameworks", {**installed, stub.normalised_name: stub}
    )
    client = _client(lifecycle_context)
    create_project(client, project)
    created = create_network(client, project, network, framework)
    assert created.status_code == 201, created.text


@when(
    parsers.re(
        r'network "(?P<network>[^"]+)" is created in "(?P<project>[^"]+)" on the '
        r'"(?P<framework>[^"]+)" framework with the constraints (?P<constraints>\[.*\])$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    network: str,
    project: str,
    framework: str,
    constraints: str,
) -> None:
    body = {"name": network, "framework": framework, "constraints": json.loads(constraints)}
    lifecycle_context.response = post(_client(lifecycle_context), networks_url(project), body)


@when(
    parsers.re(
        r"the constraints of the network are replaced with (?P<constraints>\[.*\])"
        r'(?: titled "(?P<title>[^"]+)")?'
        r'(?: if it is still at version "(?P<label>[^"]+)")?$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    constraints: str,
    title: str | None,
    label: str | None,
) -> None:
    headers = {} if label is None else {"If-Match": f'"{versions_context.by_label[label]}"'}
    body = {"constraints": json.loads(constraints)} | ({} if title is None else {"title": title})
    response: Response = _client(lifecycle_context).put(
        _constraints_url(), json=body, headers=headers
    )
    lifecycle_context.response = response


@when(
    parsers.re(
        r'the constraints of network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" are replaced '
        r"with (?P<constraints>\[.*\])$"
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, constraints: str) -> None:
    lifecycle_context.response = put(
        _client(lifecycle_context),
        _constraints_url(project, network),
        {"constraints": json.loads(constraints)},
    )


@when(parsers.parse("the constraints of the network are sent the body {body}"))
def _(lifecycle_context: LifecycleContext, body: str) -> None:
    lifecycle_context.response = put(
        _client(lifecycle_context), _constraints_url(), json.loads(body)
    )


@when(parsers.parse('network "{network}" of "{project}" is fetched at version "{label}"'))
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    network: str,
    project: str,
    label: str,
) -> None:
    version = versions_context.by_label[label]
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{network_url(project, network)}?version={version}"
    )


@then(parsers.re(r"the network reports the constraints (?P<constraints>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, constraints: str) -> None:
    body = _body(lifecycle_context)
    assert body["constraints"] == json.loads(constraints), body


@then(parsers.parse('the refusal locates "{location}" from {position:d} to {end:d}'))
def _(lifecycle_context: LifecycleContext, location: str, position: int, end: int) -> None:
    errors = _body(lifecycle_context)["errors"]
    assert [(error["location"], error.get("position"), error.get("end")) for error in errors] == [
        (location, position, end)
    ], errors
