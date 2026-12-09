"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``."""

from __future__ import annotations

import json
import re
from typing import Any

from httpx2 import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_client import components_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext


def _send_delete(
    context: LifecycleContext,
    path: str,
    project: str,
    network: str,
    if_match: str | None = None,
    *,
    cascade: bool = False,
) -> None:
    headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
    params = {"cascade": "true"} if cascade else {}
    response: Response = _client(context).delete(
        components_url(path, project, network), headers=headers, params=params
    )
    context.response = response


@when(parsers.parse('{body} is posted to "{segment}" of "{project}"/"{network}"'))
def _(
    lifecycle_context: LifecycleContext, body: str, segment: str, project: str, network: str
) -> None:
    response = post(
        _client(lifecycle_context), components_url(segment, project, network), json.loads(body)
    )
    assert response.status_code == 201, response.text


@when(parsers.parse('"{path}" of "{project}"/"{network}" is deleted'))
def _(lifecycle_context: LifecycleContext, path: str, project: str, network: str) -> None:
    _send_delete(lifecycle_context, path, project, network)


@when(
    parsers.parse(
        '"{path}" of "{project}"/"{network}" is deleted, if it is still at version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    path: str,
    project: str,
    network: str,
    label: str,
) -> None:
    _send_delete(
        lifecycle_context, path, project, network, if_match=versions_context.by_label[label]
    )


@when(parsers.parse('"{path}" of "{project}"/"{network}" is deleted with cascade'))
def _(lifecycle_context: LifecycleContext, path: str, project: str, network: str) -> None:
    _send_delete(lifecycle_context, path, project, network, cascade=True)


@when(
    parsers.parse(
        '"{path}" of "{project}"/"{network}" is deleted with cascade, '
        'if it is still at version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    path: str,
    project: str,
    network: str,
    label: str,
) -> None:
    _send_delete(
        lifecycle_context,
        path,
        project,
        network,
        if_match=versions_context.by_label[label],
        cascade=True,
    )


@then("the delete answers no component and no warnings")
def _(lifecycle_context: LifecycleContext) -> None:
    body: Any = _body(lifecycle_context)
    assert set(body) == {"version_id", "component", "warnings", "removed"}, body
    assert body["component"] is None, body
    assert body["warnings"] == [], body


@then(parsers.parse('the delete warns "{slug}" at "{location}"'))
def _(lifecycle_context: LifecycleContext, slug: str, location: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["component"] is None, body
    assert [(warning["type"], warning["location"]) for warning in body["warnings"]] == [
        (slug, location)
    ], body


@then(parsers.re(r'the refusal lists the referrers (?P<referrers>"[^"]+"(?:, "[^"]+")*)$'))
def _(lifecycle_context: LifecycleContext, referrers: str) -> None:
    errors = _body(lifecycle_context)["errors"]
    assert [error["location"] for error in errors] == re.findall(r'"([^"]+)"', referrers), errors


@then(parsers.re(r'the delete removed (?P<paths>"[^"]+"(?:, "[^"]+")*)$'))
def _(lifecycle_context: LifecycleContext, paths: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["component"] is None, body
    assert [f"{removed['type']}/{removed['name']}" for removed in body["removed"]] == re.findall(
        r'"([^"]+)"', paths
    ), body
