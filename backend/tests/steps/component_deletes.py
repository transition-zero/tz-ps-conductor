from __future__ import annotations

import json
from typing import Any

from httpx import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.support.api_client import components_url, post


def _send_delete(
    context: LifecycleContext, path: str, project: str, network: str, *, cascade: bool = False
) -> None:
    params = {"cascade": "true"} if cascade else {}
    response: Response = _client(context).delete(
        components_url(path, project, network), params=params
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


@when(parsers.parse('"{path}" of "{project}"/"{network}" is deleted with cascade'))
def _(lifecycle_context: LifecycleContext, path: str, project: str, network: str) -> None:
    _send_delete(lifecycle_context, path, project, network, cascade=True)


@then("the delete answers no component and no warnings")
def _(lifecycle_context: LifecycleContext) -> None:
    body: Any = _body(lifecycle_context)
    assert set(body) == {"version_id", "component", "warnings", "removed"}, body
    assert body["component"] is None, body
    assert body["warnings"] == [], body
