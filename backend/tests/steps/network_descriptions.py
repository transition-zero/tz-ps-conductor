"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``.

Quoted values are matched by ``[^"]*`` rather than parse's ``{}``, so an empty description
matches and a wording that extends another cannot be swallowed by it."""

from __future__ import annotations

from typing import Any

from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext
from tests.support.api_client import network_url, patch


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


@then(parsers.parse('the network body is at version "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["version_id"] == versions_context.by_label[label], body


@then(parsers.parse('the network body is not at version "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["version_id"] != versions_context.by_label[label], body
