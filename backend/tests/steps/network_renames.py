"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``."""

from __future__ import annotations

from typing import Any

from httpx2 import Response
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import network_url, patch
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext

_RENAMED = parsers.re(
    r'network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" is renamed to "(?P<new>[^"]*)"$'
)


@given(_RENAMED)
@when(_RENAMED)
def _(lifecycle_context: LifecycleContext, network: str, project: str, new: str) -> None:
    lifecycle_context.response = patch(
        _client(lifecycle_context), network_url(project, network), {"name": new}
    )


@when(
    parsers.re(
        r'network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" '
        r'is renamed to "(?P<new>[^"]+)" and described as "(?P<description>[^"]*)"'
    )
)
def _(
    lifecycle_context: LifecycleContext, network: str, project: str, new: str, description: str
) -> None:
    lifecycle_context.response = patch(
        _client(lifecycle_context),
        network_url(project, network),
        {"name": new, "description": description},
    )


@when(
    parsers.re(
        r'network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" '
        r'is renamed to "(?P<new>[^"]+)" if it is still at version "(?P<label>[^"]+)"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    network: str,
    project: str,
    new: str,
    label: str,
) -> None:
    response: Response = _client(lifecycle_context).patch(
        network_url(project, network),
        json={"name": new},
        headers={"If-Match": f'"{versions_context.by_label[label]}"'},
    )
    lifecycle_context.response = response


@then(parsers.parse('the network body is named "{name}"'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["name"] == name, body
