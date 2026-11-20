"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from httpx2 import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_client import get, network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext


def _restore(
    context: LifecycleContext,
    project: str,
    network: str,
    version_id: str,
    *,
    body: Mapping[str, Any] | None = None,
    if_match: str | None = None,
) -> None:
    headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
    response: Response = _client(context).post(
        f"{network_url(project, network)}/versions/{version_id}:restore",
        json=body,
        headers=headers,
    )
    context.response = response


@when(parsers.parse('version "{label}" of network "{network}" of "{project}" is restored'))
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    label: str,
    network: str,
    project: str,
) -> None:
    _restore(lifecycle_context, project, network, versions_context.by_label[label])


@when(
    parsers.parse(
        'version "{label}" of network "{network}" of "{project}" is restored '
        'if it is still at version "{read}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    label: str,
    network: str,
    project: str,
    read: str,
) -> None:
    by_label = versions_context.by_label
    _restore(lifecycle_context, project, network, by_label[label], if_match=by_label[read])


@when(
    parsers.re(
        r'version "(?P<label>[^"]+)" of network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" '
        r"is restored with (?P<body>\{.*\})$"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    label: str,
    network: str,
    project: str,
    body: str,
) -> None:
    _restore(
        lifecycle_context,
        project,
        network,
        versions_context.by_label[label],
        body=json.loads(body),
    )


@when(parsers.parse('version id "{version_id}" of network "{network}" of "{project}" is restored'))
def _(lifecycle_context: LifecycleContext, version_id: str, network: str, project: str) -> None:
    _restore(lifecycle_context, project, network, version_id)


@when(
    parsers.parse(
        'the results of version "{label}" of network "{network}" of "{project}" are fetched'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    label: str,
    network: str,
    project: str,
) -> None:
    version_id = versions_context.by_label[label]
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{network_url(project, network)}/results?version={version_id}"
    )


@then(parsers.parse('the version body derives from version "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["parent_version_id"] == versions_context.by_label[label], body


@then(parsers.parse('the version body was restored from version "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["restored_from"] == versions_context.by_label[label], body


@then(
    parsers.parse('the current version of network "{network}" of "{project}" is version "{label}"')
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    network: str,
    project: str,
    label: str,
) -> None:
    current = get(_client(lifecycle_context), network_url(project, network)).json()
    assert current["version_id"] == versions_context.by_label[label], current


@then(parsers.parse('the results are those of version "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["version_id"] == versions_context.by_label[label], body
