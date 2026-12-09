"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``.

Quoted values are matched by ``[^"]*`` rather than parse's ``{}``, so an empty description
matches and a wording that extends another cannot be swallowed by it."""

from __future__ import annotations

import json
from typing import Any

from httpx2 import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_client import FRAMEWORK, network_url, networks_url, patch, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext


@when(
    parsers.re(
        r'network "(?P<network>[^"]+)" is created in "(?P<project>[^"]+)" '
        r'described as "(?P<description>[^"]*)"'
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, description: str) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context),
        networks_url(project),
        {"name": network, "framework": FRAMEWORK, "description": description},
    )


@when(
    parsers.re(
        r'network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" '
        r'is described as "(?P<description>[^"]*)"$'
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, description: str) -> None:
    lifecycle_context.response = patch(
        _client(lifecycle_context), network_url(project, network), {"description": description}
    )


@when(
    parsers.re(
        r'network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" '
        r'is described as "(?P<description>[^"]*)" '
        r'if it is still at version "(?P<label>[^"]+)"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    network: str,
    project: str,
    description: str,
    label: str,
) -> None:
    response: Response = _client(lifecycle_context).patch(
        network_url(project, network),
        json={"description": description},
        headers={"If-Match": f'"{versions_context.by_label[label]}"'},
    )
    lifecycle_context.response = response


@when(
    parsers.re(
        r'network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" is changed with the body '
        r"(?P<body>.+)"
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, body: str) -> None:
    lifecycle_context.response = patch(
        _client(lifecycle_context), network_url(project, network), json.loads(body)
    )


@then(parsers.re(r'the network reports description "(?P<description>[^"]*)"'))
def _(lifecycle_context: LifecycleContext, description: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["description"] == description, body


@then(parsers.re(r'every listed network reports description "(?P<description>[^"]*)"'))
def _(lifecycle_context: LifecycleContext, description: str) -> None:
    items: Any = _body(lifecycle_context)["items"]
    assert items, "the listing names no network"
    assert all(item["description"] == description for item in items), items


@then(parsers.parse('the network body is at version "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["version_id"] == versions_context.by_label[label], body


@then(parsers.parse('the network body is not at version "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["version_id"] != versions_context.by_label[label], body
